#!/usr/bin/env python3
"""智能数据更新器。

一次调用完成：抓开奖号 → 判断是否需要抓预测（按期号/完整度/时间窗/限流冷却）
→ 同步发布目录 → 输出决策 JSON（自动化任务据此决定是否发布到公网）。

设计目标：
  1. 随时打开页面都是「当前能拿到的最新数据」，不是每天只更新一次；
  2. 不做无意义的重复抓取——同一期已齐、非发布高峰就跳过，保护第三方站点；
  3. 被反爬限流（HTTP 468）后自动冷却，不会越挫越勇把对方打到封站；
  4. 每次决策都留痕（data/.auto-update-state.json + 控制台），出问题可复盘。

用法：
    python3 scripts/auto_update.py              # 日常（自动判断）
    python3 scripts/auto_update.py --force      # 强制全量重抓
    python3 scripts/auto_update.py --pages 4    # 指定列表页扫描深度
    python3 scripts/auto_update.py --dry-run    # 只判断不抓取
    python3 scripts/auto_update.py --no-sync    # 不同步发布目录
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = ROOT / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import draw_source  # noqa: E402  多源开奖号：源站注册表 / 双源计时 / 快源采用
import draw_latency  # noqa: E402  开奖时延账本：首次落地就记一笔，后续重写不覆盖
DOCUMENTS_PATH = ROOT / "data" / "documents.json"
DAILY_PATH = ROOT / "data" / "daily" / "latest.json"
DAILY_INDEX_PATH = ROOT / "data" / "daily" / "index.json"  # 3D 判定脚本统一读它；快源落号必须同步
SSQ_DAILY_PATH = ROOT / "data" / "daily" / "ssq-latest.json"
SSQ_HISTORY_PATH = ROOT / "data" / "daily" / "ssq-history.json"   # upsert/闸门统一走它，测试可重定向
# 开奖号码链接统一指中国福利彩票官网公告页（2026-11-12 用户定案）；快源记录也用它，
# 否则快源落号会把 sourceUrl 丢掉，页面上的「开奖号码」链接变空（11-19 被测出）。
CWL_PAGE_URL = "https://www.cwl.gov.cn/ygkj/kjgg/"
PREDICTION_PATH = ROOT / "data" / "predictions" / "latest.json"
STATE_PATH = ROOT / "data" / ".auto-update-state.json"

GENERIC_COLUMNS = {"编号", "统计"}
MIN_FILL_RATIO = 0.90        # 当期完整度低于此值才值得补抓
REFRESH_GAP_MINUTES = 60     # 两次补抓之间至少间隔，避免反复骚扰站点（2026-11-13 由 75 下调）
HARD_GAP_MINUTES = 35        # 同一时间窗重复触发的最小间隔（21:45 与 22:30 两场都会被放行）
# 2026-11-13 事故整改：launchd 改 15 分钟巡检后，原 6 次上限在上午就被烧光，
# 导致 08:19/08:42 才发布的当期文章再也抓不到（30 页大丰那 7 格就是这么空的）。
# 现在按「按需抓取」设计：上限放宽到 18 次，但只在实际抓取成功且有新增时才计数。
MAX_FETCHES_PER_DAY = 18     # 每天最多抓 18 次预测（覆盖 06:00–23:00 约每 55 分钟一次）
RESERVED_EVENING_FETCHES = 4  # 21–23 点保底 4 次（次期预测高峰），白天不得侵占
COOLDOWN_MINUTES = 30        # 触发 468 限流后的冷却时间（失败不消耗配额，冷却后可立即重试）
# V58（2026-12-27 22:56 第 348 期事故）：468 是单站限流，不该把「晚间次期预测首抓」
# 一并冻结 30 分钟。冷却满 8 分钟后若次期仍未落表，每冷却窗口允许一次限量补抓
# （pages=3、不广扫），既不让新期号空窗，也不持续骚扰源站。
NEXT_ISSUE_GRACE_MINUTES = 8
# 2026-11-14 事故整改：第 20 页（一定牛十大专家）是单一源页，源站当天 15 点后才发当期文章。
# 全量抓取一轮要 27 分钟，且受 REFRESH_GAP_MINUTES=60 约束；任何一次抓取都会重置
# lastPredictAt，于是「整页空」的页可能被无限期顺延（当天 14:26 抓到空、14:50 又被
# 468 重置，到 15:47 仍是空的）。整页缺口改为单独的「定向补抓」通道：只抓该页背后的
# 站点、（默认）只补这一页、跳过上一期回补，一轮 1–2 个请求、几十秒完成。
GAP_RETRY_MINUTES = 12       # 同一页两次定向补抓的最小间隔
GAP_RETRY_MAX_PER_DAY = 8    # 同一页每天最多定向补抓次数（死页不至于反复打站）
GAP_RETRY_MAX_SITES = 5      # 单页定向补抓最多带几个站，防止宽源页把请求量放大
NETWORK_RETRY_MINUTES = 8    # 抓取前一天网络预检失败时的重试间隔（开机/唤醒网络未就绪）
SSQ_ISSUES_PER_YEAR = 153
SSQ_FEED_REFRESH_MINUTES = 75
EVENING_HOURS = (21, 22, 23)  # 各站发布次日期预测的高峰窗口
MORNING_HOURS = (5, 6, 7, 8, 9, 10)  # 隔夜补发窗口
# 开奖等待窗口（2026-11-14 事故后定案）：3D 每日 21:15、双色球二/四/日 21:15 开奖。
# 官网号码没公布前，长抓取会把「取号」这件事憋住整整一轮（21:32 起跑 27 分钟，
# 304 期因此晚了一小时才上线）。窗口内号码未出就不启动长抓取，交给 draw_watch.py
# 每 2 分钟单独取号，取到立刻联动；号码一落地就恢复正常抓取节奏。
DRAW_WAIT_START = (21, 5)
DRAW_WAIT_END = (22, 50)
RUN_LOCK_PATH = ROOT / "data" / ".auto-update.lock"
RUN_LOCK_STALE_MINUTES = 60  # 覆盖 45 分钟抓取超时及后续校验/同步，避免误判在跑任务

# ---- 定时巡检（2026-11-13 用户定案，完整落地）----
# 3D：每日 12:00 / 14:30 全表查漏（14:30 起进入 15:00 收口窗口）；
# 双色球：每周二/四/日 11:00（深扫）+ 14:00（增量）。
# 与抓取场次冲突时以巡视为准：11:30、15:30 已取消，双色球 11:00 周场就地改造。
# 巡检不等于全量重抓——先本地扫缺（零请求），只对真缺页发起抓取，且当日同页有上限。
INSPECTION_ENABLED = True
INSPECTION_3D = ((12, 0), (14, 30))       # 每日两场；第二场 14:30 即「15:00 收口」起点
# ---- 15:00 收口（2026-11-19 用户定案）----
# 用户的决策窗口不能被「晚发稿」挤掉。旧排期第二场巡检 15:00 才触发、15:01 才结束，
# 站点只要在 15:00 前后换稿就整轮落空，只能等 15:16，今天甚至拖到 19:36。
# 改为 14:30 进入收口窗口：每轮都扫缺、定向补抓，直到满编或 14:58 截止，
# 15:00 写收口报告（缺哪页哪列、源站是谁、源站是否还没发稿）。
FINALIZE_WINDOW_START = (14, 30)
FINALIZE_DEADLINE = (14, 58)
FINALIZE_MIN_GAP_MINUTES = 8              # 窗口内两次抓取的最小间隔
COVERAGE_PATH = ROOT / "data" / "daily" / "coverage.json"
INSPECTION_SSQ = ((9, 40), (11, 0), (11, 20), (14, 0))  # 周二/四/日；11:20 为「11:30 收口」场（2026-11-19 用户定：100% 到位时间提前到 11:30，留足决策时间）；14:00 只作晚发作者兜底
SSQ_FINALIZE_WINDOW = (11, 15)           # 从此刻起每轮都做深扫刷新（为 11:30 定论服务）
SSQ_COVERAGE_PATH = ROOT / "data" / "daily" / "ssq-coverage.json"
SSQ_INSPECTION_DAYS = {1, 3, 6}          # weekday()：周一=0，故 1=周二、3=周四、6=周日
SSQ_DRAW_WEEKDAYS = {1, 3, 6}            # 双色球开奖日（21:15），与巡检日同日
INSPECTION_EARLY_MINUTES = 5             # 允许提前几分钟触发（刻度漂移），再多就等准点
INSPECTION_TOLERANCE_MINUTES = 15        # 准点后容差（launchd 15 分钟刻度，实测落在 :08/:23/:38/:53）
INSPECTION_CATCHUP_MINUTES = 120         # 错过窗口后 2 小时内仍补跑（睡眠/关机唤醒）
INSPECTION_PAGES = 4                     # 巡检补抓的扫描深度（常规场次用 6，全量 8）
INSPECTION_DOC_LIMIT = 3                 # 一轮最多盯着几页补
INSPECTION_PAGE_DAILY_CAP = 3            # 同一页当日最多被巡检补几次，防止对空页反复抓
SYNC_LATENCY_PATH = ROOT / "data" / "daily" / "sync-latency.json"
# 与 scripts/sync_watchdog.py 的 PUSH_AFTER_MINUTES / OVERDUE_MINUTES 保持一致
SYNC_PUSH_AFTER_MINUTES = 10             # 本机已变、云端未变超过 10 分钟 → 看门狗补推
SYNC_OVERDUE_MINUTES = 30                # 超过 30 分钟仍未上线 → 告警


def now() -> dt.datetime:
    return dt.datetime.now().astimezone()


def load_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def save_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def run_script(name: str, args: list[str] | None = None, timeout: int = 900) -> tuple[int, str]:
    """运行同级脚本并实时转发输出，同时返回完整输出供状态判定。"""
    command = [sys.executable, "-u", str(SCRIPTS / name)] + (args or [])
    try:
        process = subprocess.Popen(
            command, cwd=str(ROOT), stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, text=True, bufsize=1,
        )
    except OSError as error:
        return 127, f"[{name}] 无法启动：{error}"

    output = []

    def forward_output():
        if process.stdout is None:
            return
        for line in process.stdout:
            output.append(line)
            print(line, end="", flush=True)

    reader = threading.Thread(target=forward_output, daemon=True)
    reader.start()
    try:
        return_code = process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        reader.join()
        return 124, "".join(output) + f"\n[{name}] 超时（{timeout}s）"
    reader.join()
    return return_code, "".join(output)


def tail(text: str, limit: int = 1200) -> str:
    text = text.strip()
    return text[-limit:]


FILL_TIMING_PATH = ROOT / "data" / "daily" / "fill-timing.json"


def record_fill_timing(prediction: dict) -> None:
    """记下每页「什么时候第一次满编」。

    用户 2026-11-16 说「每个网页有哪些作者、发布时间基本都是固定的」。
    要按发稿钟点排程，先得有一份真实观测：每轮抓完扫一遍，某页首次从有空格
    变成 0 空格，就把那一刻写下来。攒上几天，`scripts/fill_timing_report.py`
    就能算出每页的中位发稿时刻，用来取代现在「到点全站扫」的粗放做法。
    """
    issue = str(prediction.get("issue") or "")
    documents = prediction.get("documents") or {}
    if not issue or not documents:
        return
    data = load_json(FILL_TIMING_PATH, {}) or {}
    days = data.get("days") if isinstance(data.get("days"), dict) else {}
    today = now().date().isoformat()
    day = days.get(today) or {"issue": issue, "pages": {}}
    if str(day.get("issue") or "") != issue:
        day = {"issue": issue, "pages": {}}
    pages = day.setdefault("pages", {})
    stamp = now().isoformat(timespec="seconds")
    changed = False
    for name, doc in documents.items():
        cells = (doc or {}).get("cells") or {}
        if not cells:
            continue
        empty = sum(1 for value in cells.values()
                    if not str((value or {}).get("value") or "").strip())
        entry = pages.setdefault(name, {"cells": len(cells), "empty": empty,
                                        "firstSeen": stamp})
        entry["cells"] = max(int(entry.get("cells") or 0), len(cells))
        entry["empty"] = empty
        if empty == 0 and not entry.get("firstFullAt"):
            entry["firstFullAt"] = stamp
            changed = True
    days[today] = day
    if changed or not FILL_TIMING_PATH.exists():
        # 只留最近 30 天：够算「每页通常几点发满」，也不会把文件撑大
        kept = dict(sorted(days.items())[-30:])
        save_json(FILL_TIMING_PATH, {"version": 1, "days": kept})


def fetch_scope_plan() -> dict:
    """问 fetch_scope.py：本轮该抓哪些站、抓多深（满编则 skip）。"""
    code, output = run_script("fetch_scope.py", ["--json"], timeout=60)
    if code != 0:
        return {}
    line = next((row for row in reversed(output.strip().splitlines())
                 if row.strip().startswith("{")), "")
    if not line:
        return {}
    try:
        return json.loads(line)
    except ValueError:
        return {}


# 导入器供数列（columnExempt）：这些格由专用导入器直接写 documents.json，
# latest.json 里永远没有对应 cells。算进分母只会让收口永远「不满编」，
# 也算进缺口 → fetch_scope 找不到供数站 → 退回全量抓（11-16 要求明令禁止）。
COLUMN_EXEMPT: dict[str, set[str]] = {}


def load_column_exempt(sources: dict) -> dict[str, set[str]]:
    """读 data/sources.json 的 columnExempt（"*" = 整页都由导入器供数）。"""
    raw = (sources or {}).get("columnExempt") or {}
    out: dict[str, set[str]] = {}
    for doc, columns in raw.items():
        if columns == "*" or (isinstance(columns, list) and "*" in columns):
            out[str(doc)] = {"*"}
            continue
        if isinstance(columns, list):
            names = {str(name).strip() for name in columns if str(name).strip()}
            if names:
                out[str(doc)] = names
    return out


def requirement(columns: list[str], doc_id: str | None = None) -> int:
    """一个文档需要填的格数：去掉编号、统计列与导入器供数列。"""
    skip = COLUMN_EXEMPT.get(str(doc_id), set()) if doc_id else set()
    if "*" in skip:
        return 0
    count = 0
    for column in columns:
        name = str(column).strip()
        if not name or name in GENERIC_COLUMNS or name.startswith("统计"):
            continue
        if name in skip:
            continue
        count += 1
    return count


def fill_stats(prediction: dict, documents: list[dict], exempt: set[str] | None = None) -> dict:
    """当期完整度：需要 N 格、已有 M 格。

    豁免页（没有单格数字来源的，如 3表5、连连）不计入分母，
    否则完整度永远上不去，会误触发补抓。
    """
    exempt = exempt or set()
    cells_by_doc = (prediction.get("documents") or {}) if prediction else {}
    need = 0
    filled = 0
    empty_docs: list[str] = []
    for doc in documents:
        doc_id = doc.get("id") or doc.get("title") or "?"
        if doc_id in exempt:
            continue
        required = requirement(doc.get("columns") or [], doc_id)
        if not required:
            continue
        need += required
        got = len(((cells_by_doc.get(doc_id) or {}).get("cells")) or {})
        filled += min(got, required)
        if got == 0:
            empty_docs.append(doc_id)
    ratio = (filled / need) if need else 0.0
    return {"need": need, "filled": filled, "ratio": round(ratio, 3),
            "exempt": len(exempt), "emptyDocs": empty_docs}


def genuine_gaps(empty_docs: list[str], prediction_issue: str, lookback: int = 3) -> list[str]:
    """整页空缺里，哪些是「真缺口」。

    2026-11-13 第 20 页（百十个SH）事故：当期 303 完整度 0.901 刚好越过 0.90 阈值，
    整页 30 格全空却被平均值掩盖，15:30/17:30 两场都判「无需重抓」，用户看到的是
    一页空表。判据不能只看全局比例，整页为空的页必须单独触发补抓。

    但源站长期没有的页（如 135–289 期无历史的页）不能天天触发，否则白耗配额、
    还要挨站点限流。判据：该页最近 lookback 期内出现过数据，才算真缺口。
    """
    if not empty_docs or not str(prediction_issue).isdigit():
        return []
    try:
        data = load_json(DOCUMENTS_PATH, {}) or {}
    except Exception:
        return []
    docs = data.get("documents", data) if isinstance(data, dict) else data
    by_id = {doc.get("id"): doc for doc in docs if isinstance(doc, dict)}
    target = int(prediction_issue)
    gaps: list[str] = []
    for doc_id in empty_docs:
        doc = by_id.get(doc_id)
        if not doc:
            continue
        tail: list[int] = []
        for row in doc.get("rows") or []:
            head = str((row or [""])[0]).strip()
            if not head.isdigit():
                continue
            if any(str(cell).strip() for cell in (row or [])[1:]):
                tail.append(int(head))
        if tail and max(tail) >= target - lookback:
            gaps.append(doc_id)
    return gaps


def gap_document_sites(gap_docs: list[str], sources: dict) -> dict[str, list[str]]:
    """整页缺口页 → 该页背后的站点。

    定向补抓只跑这些站，才能把「一轮 27 分钟」压到几十秒；站点取不到就跳过该页，
    宁可等全量抓取，也不盲猜站点去打站。
    """
    mapping: dict[str, set[str]] = {}
    for key in ("positionDocuments", "conditionDocuments", "formDocuments"):
        for doc_id, cfg in (sources.get(key) or {}).items():
            sites = {site for site in (cfg.get("sites") or []) if site}
            if sites:
                mapping.setdefault(doc_id, set()).update(sites)
    for doc_id, cfg in (sources.get("documents") or {}).items():
        sites = {item.get("site") for item in (cfg.get("manual") or []) if item.get("site")}
        if sites:
            mapping.setdefault(doc_id, set()).update(sites)
    return {doc: sorted(mapping.get(doc, set())) for doc in gap_docs}


def gap_retry_plan(gaps: list[str], targets: dict[str, list[str]], state: dict,
                   today: str, issue: str, expected: str,
                   cooldown_gap: float, network_gap: float) -> list[tuple[str, list[str]]]:
    """整页缺口「定向补抓」的候选清单（纯函数，便于回归）。

    返回 [(页 id, 站点列表)]，最多两页。门槛：
    - 期号必须已追平当期，否则交给全量抓取把整表推进；
    - 468 冷却 / 网络预检失败期间不动；
    - 同一页 12 分钟内不重复、每天最多 8 次，避免死页反复打站。
    """
    if not gaps or not issue:
        return []
    if expected and issue != expected:
        return []
    if cooldown_gap < COOLDOWN_MINUTES or network_gap < NETWORK_RETRY_MINUTES:
        return []
    attempts = ((state.get("gapRetry") or {}).get(today)) or {}
    last_at = state.get("gapRetryAt") or {}
    plan: list[tuple[str, list[str]]] = []
    for doc_id in gaps[:2]:
        sites = (targets.get(doc_id) or [])[:GAP_RETRY_MAX_SITES]
        if not sites:
            continue
        if int(attempts.get(doc_id) or 0) >= GAP_RETRY_MAX_PER_DAY:
            continue
        if minutes_since(last_at.get(doc_id)) < GAP_RETRY_MINUTES:
            continue
        plan.append((doc_id, sites))
    return plan


def baseline_kind(doc_id: str, sources: dict, column: str = "") -> str:
    """基线补格（feed 缺、本体有值）时的判定口径。

    2026-12-11：杀跨/杀尾页的列若当期没抓到站点数据，旧代码一律写 kind=danz，
    于是审计按「胆码看是否开出」重算，与库内按杀号口径写下的判定全线相反
    （12-11 跨页排序后 257 格误报就是这么来的）。这里改为按页面配置取口径：
    columnKinds 逐列优先，其次 conditionDocuments 的 topics（span→杀跨、tail→杀尾）或显式 kind。
    """
    ck = (sources.get("columnKinds") or {}).get(f"{doc_id}|{column}")
    if ck:
        return str(ck)
    cfg = (sources.get("conditionDocuments") or {}).get(doc_id) or {}
    if not isinstance(cfg, dict):
        return "danz"
    if cfg.get("kind"):
        return str(cfg["kind"])
    topics = set(cfg.get("topics") or [])
    if topics == {"span"}:
        return "kill-span"
    if topics == {"tail"}:
        return "kill-tail"
    return "danz"


def reconcile_secondary_cells(prediction: dict, documents: list[dict], issue: str,
                             exempt: set[str] | None = None) -> list[str]:
    """把「不经分位源」的已填号码补记进预测 feed，消灭假缺口（2026-11-13）。

    第 26 页兰姐/天天由 sync_cz89_sd1.py 直接写 documents.json（cz89 复盘行一次
    拿近 4 期），分位源（positionDocuments）根本不管这两列 → feed 里永远少 2 格，
    完整度统计把用户看得见的数据算成缺失，还会误触发补抓。

    只补「feed 缺 + 本体当期行有值」的格，不覆盖已有记录、不改本体，幂等。
    返回被补记的「页:列」清单。
    """
    exempt = exempt or set()
    if not prediction or not str(issue).strip():
        return []
    sources = load_json(ROOT / "data" / "sources.json", {}) or {}
    COLUMN_EXEMPT.clear()
    COLUMN_EXEMPT.update(load_column_exempt(sources))
    position_docs = set((sources.get("positionDocuments") or {}).keys())
    evidence = load_json(ROOT / "data" / "daily" / ".cz89-sd1-evidence.json", {}) or {}
    evidence_by_col = {str(item.get("column")): item
                       for item in (evidence.get("evidence") or [])}
    slots = prediction.setdefault("documents", {})
    patched: list[str] = []
    for doc in documents:
        doc_id = doc.get("id") or doc.get("title")
        if not doc_id or doc_id in exempt or doc_id in position_docs:
            continue
        columns = doc.get("columns") or []
        row = None
        for candidate in doc.get("rows") or []:
            if str((candidate or [""])[0]).strip() == str(issue).strip():
                row = candidate
                break
        if row is None:
            continue
        slot = slots.get(doc_id)
        if not isinstance(slot, dict):
            slot = {"issue": str(issue), "cells": {}, "unmatched": []}
            slots[doc_id] = slot
        if str(slot.get("issue") or "") != str(issue):
            continue                      # 槽位还停在上一期，交给采集流程重写
        cells = slot.get("cells")
        if not isinstance(cells, dict):
            cells = {}
            slot["cells"] = cells
        for index, column in enumerate(columns):
            name = str(column).strip()
            if not name or name in GENERIC_COLUMNS or name.startswith("统计"):
                continue
            if name in cells:
                continue
            value = str((row[index] if index < len(row) else "") or "").strip()
            if not value:
                continue
            item = evidence_by_col.get(name) or {}
            cell = {"issue": str(issue), "value": value, "kind": baseline_kind(doc_id, sources, name),
                    "author": name, "site": "cz89" if item else "documents"}
            if item.get("url"):
                cell["source"] = str(item["url"])
            cells[name] = cell
            patched.append(f"{str(doc_id).rsplit('/', 1)[-1]}:{name}")
        slot["unmatched"] = [str(c).strip() for c in columns
                             if str(c).strip() and str(c).strip() not in cells
                             and str(c).strip() not in GENERIC_COLUMNS
                             and not str(c).strip().startswith("统计")]
    return patched


def inspection_due(started: dt.datetime, state: dict, kind: str) -> str:
    """到点（或错过窗口后的补跑期内）返回巡检标签，如 "3D-12:00"；否则空串。

    kind = "3d" | "ssq"。判定用「最早一个已过点且今日未做」的窗口：
      · 准点容差 ±15 分钟（launchd 15 分钟刻度，12:00 实际常在 :08 触发）
      · 错过窗口 2 小时内仍补跑（睡眠/关机唤醒），保证「当日必达」
      · 当日同一场次只做一次（state.inspectionDone 记账），防抖
    """
    if not INSPECTION_ENABLED:
        return ""
    if kind == "ssq":
        if started.weekday() not in SSQ_INSPECTION_DAYS:
            return ""
        slots = INSPECTION_SSQ
    else:
        slots = INSPECTION_3D
    done = state.get("inspectionDone") or {}
    today = started.date().isoformat()
    best: tuple[float, str] | None = None
    for hour, minute in slots:
        window = started.replace(hour=hour, minute=minute, second=0, microsecond=0)
        delta = (started - window).total_seconds() / 60
        if delta < -INSPECTION_EARLY_MINUTES or delta > INSPECTION_CATCHUP_MINUTES:
            continue
        label = f"{kind.upper()}-{hour:02d}:{minute:02d}"
        if done.get(label) == today:
            continue
        # 早于窗口一点点也算到点（避免 11:53 那种刻度把 12:00 场漏掉）
        score = max(delta, 0.0)
        if best is None or score < best[0]:
            best = (score, label)
    return best[1] if best else ""


def inspection_imminent(started: dt.datetime, label: str) -> bool:
    """label 是否就是「现在这一刻」的场次（而不是补跑窗口里的旧场次）。"""
    if not label or "-" not in label:
        return False
    try:
        hour, minute = (int(part) for part in label.rsplit("-", 1)[-1].split(":"))
    except ValueError:
        return False
    window = started.replace(hour=hour, minute=minute, second=0, microsecond=0)
    delta = (started - window).total_seconds() / 60
    return -INSPECTION_EARLY_MINUTES <= delta <= INSPECTION_TOLERANCE_MINUTES


def resolve_inspections(started: dt.datetime, state: dict) -> tuple[str, str]:
    """返回本轮要做的 (双色球场次, 3D 场次)。

    两类巡检撞在同一轮时只做「更近的那场」：14:00 的双色球巡检正好落在
    12:00 3D 巡检的 2 小时补跑窗口里，3D 还有 14:30 正场兜底，没必要
    一次运行先跑完整套双色球派生页、再抓 4 页 3D，把配额与限流额度一起烧掉。
    """
    ssq = inspection_due(started, state, "ssq")
    three = inspection_due(started, state, "3d")
    if ssq and three and not inspection_imminent(started, three):
        three = ""
    return ssq, three


def inspection_gaps(prediction: dict, documents: list[dict],
                    exempt: set[str] | None = None) -> list[dict]:
    """全表扫缺（纯本地、零请求）：返回 [{doc, got, need}]，豁免页不计。"""
    exempt = exempt or set()
    cells_by_doc = (prediction or {}).get("documents") or {}
    gaps: list[dict] = []
    for doc in documents or []:
        doc_id = doc.get("id") or doc.get("title")
        if not doc_id or doc_id in exempt:
            continue
        need = requirement(doc.get("columns") or [], doc_id)
        if not need:
            continue
        got = len(((cells_by_doc.get(doc_id) or {}).get("cells")) or {})
        if got < need:
            gaps.append({"doc": doc_id, "got": got, "need": need})
    return gaps


def inspection_targets(gaps: list[dict], state: dict,
                       started: dt.datetime) -> list[str]:
    """按「空页优先 + 当日补抓次数上限」挑出本轮要补的页。"""
    today = started.date().isoformat()
    counts = {k: v for k, v in (state.get("inspectionPageCount") or {}).items()
              if isinstance(v, dict) and v.get("date") == today}
    ranked = sorted(gaps, key=lambda item: (item["got"] > 0, item["got"] / item["need"]))
    picked = []
    for item in ranked:
        doc_id = item["doc"]
        used = int((counts.get(doc_id) or {}).get("count") or 0)
        if used >= INSPECTION_PAGE_DAILY_CAP:
            continue
        picked.append(doc_id)
        if len(picked) >= INSPECTION_DOC_LIMIT:
            break
    return picked


def mark_inspection_done(state: dict, label: str, started: dt.datetime,
                        docs: list[str] | None = None) -> None:
    """记「这一场巡检已做」，并给被补的页累计当日次数。"""
    if not label:
        return
    today = started.date().isoformat()
    done = dict(state.get("inspectionDone") or {})
    done[label] = today
    if len(done) > 12:                     # 只留最近 12 条，防止状态文件膨胀
        for key in sorted(done)[:len(done) - 12]:
            done.pop(key, None)
    state["inspectionDone"] = done
    counts = {k: v for k, v in (state.get("inspectionPageCount") or {}).items()
              if isinstance(v, dict) and v.get("date") == today}
    for doc_id in docs or []:
        entry = counts.get(doc_id) or {"date": today, "count": 0}
        entry["count"] = int(entry.get("count") or 0) + 1
        entry["date"] = today
        counts[doc_id] = entry
    state["inspectionPageCount"] = counts


def in_finalize_window(moment) -> bool:
    """是否处于 15:00 收口窗口（14:30–14:58）。"""
    start = FINALIZE_WINDOW_START[0] * 60 + FINALIZE_WINDOW_START[1]
    end = FINALIZE_DEADLINE[0] * 60 + FINALIZE_DEADLINE[1]
    return start <= moment.hour * 60 + moment.minute <= end


def in_ssq_finalize(moment) -> bool:
    """双色球是否已进入「11:30 收口」时段（当日 11:15 起每轮都深扫刷新）。"""
    if moment.weekday() not in SSQ_INSPECTION_DAYS:
        return False
    return moment.hour * 60 + moment.minute >= SSQ_FINALIZE_WINDOW[0] * 60 + SSQ_FINALIZE_WINDOW[1]


def column_gaps(prediction: dict, documents: list[dict], exempt: set[str],
                sources: dict) -> list[dict]:
    """逐页逐列找空格，带上供数站：给收口报告用（用户要能一眼看出是谁还没发）。"""
    cells_by_doc = (prediction or {}).get("documents") or {}
    out: list[dict] = []
    for doc in documents or []:
        doc_id = doc.get("id") or doc.get("title")
        if not doc_id or doc_id in exempt:
            continue
        got = set(((cells_by_doc.get(doc_id) or {}).get("cells") or {}).keys())
        skip = COLUMN_EXEMPT.get(str(doc_id), set())
        if "*" in skip:
            continue
        missing = []
        for column in doc.get("columns") or []:
            name = str(column).strip()
            if not name or name in GENERIC_COLUMNS or name.startswith("统计"):
                continue
            if name in skip:
                continue
            if name not in got:
                missing.append(name)
        if missing:
            out.append({
                "doc": doc_id,
                "missing": missing,
                "sites": (gap_document_sites([doc_id], sources) or {}).get(doc_id, []),
            })
    return out


def importer_page_stats(documents: list[dict], issue: str) -> list[dict]:
    """导入器供数页（columnExempt）当期落盘情况：直接数 documents.json 本体。

    这些格不在 latest.json 的 cells 里（图带 OCR / 专用导入器直写），收口分母
    已排除它们；但「排除」不等于「不看」——单独出一块，谁没落盘一眼可见，
    免得收口报「全部到位」而四页还是空的。
    """
    tail = str(issue or "").strip().lstrip("0")
    out: list[dict] = []
    if not tail:
        return out
    for doc in documents or []:
        doc_id = str(doc.get("id") or "")
        skip = COLUMN_EXEMPT.get(doc_id) or set()
        if not skip:
            continue
        columns = doc.get("columns") or []
        wanted = [(i, str(name).strip()) for i, name in enumerate(columns)
                  if str(name).strip() and str(name).strip() not in GENERIC_COLUMNS
                  and not str(name).strip().startswith("统计")]
        if "*" not in skip:
            wanted = [(i, name) for i, name in wanted if name in skip]
        if not wanted:
            continue
        row = next((item for item in (doc.get("rows") or [])
                    if str(item[0]).strip().lstrip("0") == tail), None)
        filled = sum(1 for index, _ in wanted
                     if row is not None and index < len(row) and str(row[index]).strip())
        out.append({"doc": doc_id, "issue": str(issue), "filled": filled,
                    "need": len(wanted)})
    return out


def write_coverage_report(prediction: dict, documents: list[dict], exempt: set[str],
                          sources: dict, moment, issue: str) -> dict:
    """写 15:00 收口报告：满编还是缺、缺哪页哪列、源站是谁。

    产出的 data/daily/coverage.json 是「今天数据到底齐没齐」的唯一凭据，
    页面/日志/次日复盘都以它为准，不再靠人肉比对。
    """
    stats = fill_stats(prediction, documents, exempt)
    gaps = column_gaps(prediction, documents, exempt, sources)
    total_missing = sum(len(item["missing"]) for item in gaps)
    cur = moment.hour * 60 + moment.minute
    deadline = FINALIZE_DEADLINE[0] * 60 + FINALIZE_DEADLINE[1]
    payload = {
        "date": moment.date().isoformat(),
        "issue": issue,
        "deadline": f"{FINALIZE_WINDOW_START[0]:02d}:{FINALIZE_WINDOW_START[1]:02d}"
                    f"→{FINALIZE_DEADLINE[0]:02d}:{FINALIZE_DEADLINE[1]:02d}",
        "need": stats["need"],
        "filled": stats["filled"],
        "ratio": stats["ratio"],
        "ok": stats["filled"] >= stats["need"] and total_missing == 0,
        "missingCells": total_missing,
        "gaps": gaps,
        "importerPages": importer_page_stats(documents, issue),
        "generatedAt": now().isoformat(timespec="seconds"),
        "finalized": bool(stats["filled"] >= stats["need"] or cur >= deadline),
    }
    COVERAGE_PATH.parent.mkdir(parents=True, exist_ok=True)
    COVERAGE_PATH.write_text(
        json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    if payload["ok"]:
        print(f"[收口] {issue} 期 {stats['filled']}/{stats['need']} 全部到位"
              f"（{now().strftime('%H:%M')}）", flush=True)
    importer = [item for item in payload["importerPages"] if item["filled"] < item["need"]]
    if importer:
        print("[收口·导入器页] " + "、".join(
            f"{item['doc'].rsplit('/', 1)[-1]} {item['filled']}/{item['need']}"
            for item in importer), flush=True)
    if not payload["ok"]:
        detail = "、".join(
            f"{item['doc'].rsplit('/', 1)[-1]}({len(item['missing'])})"
            for item in gaps[:6])
        print(f"[收口] {issue} 期 {stats['filled']}/{stats['need']}，"
              f"仍缺 {total_missing} 格：{detail}", flush=True)
    return payload


def expected_draw_issue_3d(draw_issue: str) -> str:
    """已开奖 3D 期号（2026308）→ 下一期完整期号（2026309）。

    快源探测必须给七位完整期号：中彩网接口的 issue 参数按七位匹配，三位短号
    一律回「无数据」（2026-11-19 21:27 实测：'309'→{}、'2026309'→156）。
    旧写法在等号循环里对 3D 用 expected_issue()（预测期号 309），中彩网源于是
    整场空转，3D 快源只剩 500 单源——500 一迟发就退回「干等官网」的老毛病。
    双色球走 expected_ssq_issue()，本来就是七位，不受影响。
    """
    digits = re.sub(r"\D", "", str(draw_issue or ""))
    if len(digits) != 7:
        return ""
    year, tail = int(digits[:4]), int(digits[-3:])
    if tail >= 365:            # 3D 每天一期，年末第 365 期之后进次年第 1 期
        return f"{year + 1}001"
    return f"{year}{tail + 1:03d}"


def expected_issue(draw_issue: str) -> str:
    """开奖号期号（2026297）→ 下一期预测期号（298）。"""
    digits = re.sub(r"\D", "", str(draw_issue or ""))
    if len(digits) < 3:
        return ""
    tail = digits[-3:]
    try:
        return str(int(tail) + 1)
    except ValueError:
        return ""


def in_draw_wait(moment) -> bool:
    """是否处于开奖等待窗口（21:05–22:50）。"""
    current = moment.hour * 60 + moment.minute
    return (DRAW_WAIT_START[0] * 60 + DRAW_WAIT_START[1]
            <= current
            <= DRAW_WAIT_END[0] * 60 + DRAW_WAIT_END[1])


def draw_pending_tonight(draw_date: str, moment) -> bool:
    """今晚的开奖号是否还没落地：表内最新开奖日不是今天，且已进入等待窗口。

    304 期事故就是这一条缺失——21:32 取到的是 303（昨天），脚本照常启动 27 分钟
    全量抓取，把 22:14 才公布的号码压到下一轮才取。
    """
    return bool(draw_date) and draw_date != moment.date().isoformat()


def ssq_draw_day(moment) -> bool:
    """双色球开奖日：周二(1)、周四(3)、周日(6)，均 21:15 开奖。"""
    return moment.weekday() in SSQ_DRAW_WEEKDAYS


def pending_draw_games(moment) -> list[tuple[str, str, Path]]:
    """今晚哪些彩种的开奖号还没落地：[(彩种, 取号脚本, 落地文件)]。

    3D 每天开；双色球只在二/四/日开。只看「日期不是今天」即可——过了开奖时间
    还是昨天的日期，就说明官网还没公布。
    """
    today = moment.date().isoformat()
    games: list[tuple[str, str, Path]] = []
    daily_3d = load_json(DAILY_PATH, {}) or {}
    if str(daily_3d.get("drawDate") or "") != today:
        games.append(("3d", "fetch_daily.py", DAILY_PATH))
    if ssq_draw_day(moment):
        daily_ssq = load_json(SSQ_DAILY_PATH, {}) or {}
        if str(daily_ssq.get("drawDate") or "") != today:
            games.append(("ssq", "fetch_ssq_daily.py", SSQ_DAILY_PATH))
    return games


def fast_draw_record(game: str, seen: dict, source_name: str) -> dict:
    """把快源先见到的号码做成与官方文件同构的开奖记录（lottery 字段沿用官方惯例）。"""
    stamp = now().isoformat(timespec="seconds")
    seen = dict(seen)
    # 期号闸门：第三方源偶尔只回短期号（3D 的 305 / 双色球的 131），
    # 直接落盘会把 latest.json 写成三位数，后面所有「期号对比」全部失真。
    digits = re.sub(r"\D", "", str(seen.get("issue") or ""))
    if len(digits) == 3:
        seen["issue"] = f"{now().year}{digits}"
    elif len(digits) == 7:
        seen["issue"] = digits
    if game == "3d":
        previous = load_json(DAILY_PATH, {}) or {}
        return {
            "issue": seen["issue"],
            "drawDate": now().date().isoformat(),
            "numbers": [str(digit) for digit in seen["list"]],
            "startupNumber": previous.get("startupNumber") or "",
            "testNumber": previous.get("testNumber") or "",
            "updatedAt": stamp,
            "source": f"{draw_source.SOURCES[source_name]['label']}（快源先发，待官网复核）",
            "sourceUrl": CWL_PAGE_URL,
            "fastAdopted": source_name,
        }
    reds = [str(ball) for ball in seen["red"]]
    blue = str(seen["blue"])
    return {
        "lottery": "ssq",
        "issue": seen["issue"],
        "drawDate": now().date().isoformat(),
        "red": reds,
        "blue": blue,
        "numbers": reds + [blue],
        "slotLetters": ["A", "B", "C", "D", "E", "F"],
        "slotNumbers": ["1", "2", "3", "4", "5", "6"],
        "slots": ["A/1", "B/2", "C/3", "D/4", "E/5", "F/6"],
        "updatedAt": stamp,
        "source": f"{draw_source.SOURCES[source_name]['label']}（快源先发，待官网复核）",
        "sourceUrl": CWL_PAGE_URL,
        "fastAdopted": source_name,
    }


def is_placeholder_draw(red: list[str], blue: str) -> bool:
    """占位/试机号签名（2026-11-24 用户定案）：红球恰为 01–06 六连号且蓝球 07。

    中彩网/500 对未开奖期会回报这个默认组合（135–140 六期全部 01 02 03 04 05 06
    + 07 的污染根源）。真实开奖开出此组合的概率约 1/C(33,6)/16，低于万亿分之三，
    宁可漏采等官网，也绝不把占位号写进判定历史。
    """
    return [str(n).zfill(2) for n in sorted(int(x) for x in red)] == [
        "01", "02", "03", "04", "05", "06"] and str(blue).zfill(2) == "07"


def upsert_daily_index(record: dict, path: Path | None = None) -> None:
    """3D 快源落号后立即补进 index.json（2026-12-03 事故根因修复）。

    根因：adopt_fast_draw 的 3d 分支只写 latest.json 与按日期留档，没有同步
    index.json；而 fix_chenhua_p4 / fix_p11_tail1 / bake_prediction_history /
    judge_stat_columns 等全部从 index.json 读开奖号。快源先见的当晚，这些
    脚本认为当期未开奖，把刚打上的 ✓/✕ 判成「应为空格」，verify 报 JUDGE_MISMATCH。
    SSQ 分支早有 upsert_ssq_history 补历史，3D 缺同等动作——这里补上。

    与 fetch_daily.build_manifest 口径一致：按 issue 覆盖同号记录，按日期+期号
    倒序；只读/写 index.json，不碰 documents.json。官网到货后 fetch_daily 的
    60 期清单会覆盖本条（fresh 优先）。
    """
    path = path or DAILY_INDEX_PATH
    try:
        index = load_json(path, {}) or {}
        records = list(index.get("records") or [])
    except (OSError, ValueError):
        records = []
    issue = str(record.get("issue") or "")
    numbers = [str(value) for value in (record.get("numbers") or [])]
    if len(issue) != 7 or len(numbers) != 3:
        return
    entry = {
        "date": str(record.get("drawDate") or ""),
        "issue": issue,
        "numbers": numbers,
    }
    records = [item for item in records if str(item.get("issue") or "") != issue]
    records.append(entry)
    records.sort(key=lambda item: (str(item.get("date") or ""), str(item.get("issue") or "")), reverse=True)
    index.update({"updatedAt": now().isoformat(timespec="seconds"), "records": records})
    save_json(path, index)


def upsert_ssq_history(record: dict, path: Path | None = None) -> None:
    """快源落号后立刻补进 ssq-history，让判定脚本拿得到当期开奖号。

    2026-11-19 事故：中彩网 21:20 就落了 133 期，官网仍停在 132；21:32 之后
    的抓取/导入脚本一律按 ssq-history 判「133 未开奖」，把 21:20 刚补上的判定
    符号整片清空（131 格 → 39 页 270 格无符号，体检拿官网 132 当期还看不出）。
    官网随后到货时 fetch_ssq_history 的同 issue 记录会覆盖这条（fresh 优先）。

    2026-11-24 加占位号拦截：红球 01–06 + 蓝球 07 是第三方对未开奖期的默认
    回报，一概拒绝写库（135–140 六期占位号污染判定窗口的机制修复）。

    2026-11-24 追加真凶修复：adopt_fast_draw 经此函数落盘时曾固定写生产
    ssq-history.json，测试跑一次就往生产历史塞一期「下一期」垃圾——135–140
    六期占位号与 11-15 事故同源。现改走 SSQ_HISTORY_PATH 常量，测试可整体重定向。
    """
    path = path or SSQ_HISTORY_PATH
    hist = load_json(path, {}) or {}
    red = [str(n).zfill(2) for n in (record.get("red") or []) if str(n).strip()]
    blue = str(record.get("blue") or "").strip()
    if len(red) < 6 or not blue:
        return
    if is_placeholder_draw(red, blue):
        print(f"[占位号拦截] {record.get('issue')} 回报 01 02 03 04 05 06 + 07，"
              f"判定为未开奖占位号，拒绝写入 ssq-history", flush=True)
        return
    nums = sorted(int(n) for n in red)
    odd = sum(1 for n in nums if n % 2)
    sections = [sum(1 for n in nums if lo <= n <= hi) for lo, hi in ((1, 11), (12, 22), (23, 33))]
    try:
        weekday = str(dt.date.fromisoformat(str(record.get("drawDate"))).isoweekday())
    except (TypeError, ValueError):
        weekday = ""
    entry = {
        "issue": str(record.get("issue")),
        "tail": str(record.get("issue"))[-3:],
        "weekday": weekday,
        "red": red,
        "blue": blue,
        "sum": str(sum(nums)),
        "span": str(nums[-1] - nums[0]),
        "sectionRatio": ":".join(str(n) for n in sections),
        "oddEvenRatio": f"{odd}:{6 - odd}",
        "fastAdopted": record.get("fastAdopted") or "",
    }
    draws = [d for d in (hist.get("draws") or []) if str(d.get("issue")) != entry["issue"]]
    draws.append(entry)
    draws.sort(key=lambda d: str(d.get("issue") or ""))
    hist.update({
        "draws": draws,
        "latestIssue": draws[-1]["issue"] if draws else "",
        "count": len(draws),
        "updatedAt": now().isoformat(timespec="seconds"),
    })
    save_json(path, hist)
    print(f"[ssq-history] 快源补期 {entry['issue']}（官网未到货，判定先用它）", flush=True)


def reactivate_tracker(reason: str) -> None:
    """开奖落号 → 把「网页发布时间跟踪」从静默拉回激活（2026-11-20 用户定）。

    发布时间跟踪器（publish_tracker.py）完成一轮统计并过校验后会自动静默，
    停止后续抓取；重新激活的两个触发点：开奖联动（这里）与新执行指令（CLI）。
    失败不影响主链路，静默吞掉。
    """
    try:
        subprocess.run(
            [sys.executable, "-u", str(SCRIPTS / "publish_tracker.py"),
             "--reactivate", "--reason", reason],
            cwd=str(ROOT), timeout=30, capture_output=True, check=False)
    except Exception as error:               # 联动失败只记日志，不打断开奖处理
        print(f"[发布跟踪] 重新激活失败：{type(error).__name__} {error}", flush=True)


def _expected_next_issue(game: str) -> str:
    """下一期期望期号（年+三位流水）。快源闸门的比对基准。"""
    if game == "3d":
        cur = load_json(DAILY_PATH, {}) or {}
        issue = str(cur.get("issue") or "")
    else:
        hist = load_json(SSQ_HISTORY_PATH, {}) or {}
        tails = [int(d["tail"]) for d in (hist.get("draws") or [])
                 if str(d.get("tail") or "").isdigit()]
        issue = str(max(tails)) if tails else ""
    if not issue:
        return ""
    digits = re.sub(r"\D", "", issue)
    year = digits[:-3] or str(now().year)
    return f"{year}{int(digits[-3:]) + 1:03d}"


def adopt_fast_draw(game: str, seen: dict, source_name: str) -> dict | None:
    """快源采用：把第三方先见到的号码写进开奖文件并登记待复核。

    官网随后到货时 verify_fast_draws 会复核；号码不符自动用官网数据全表重算。
    fetch_daily / fetch_ssq_daily 带「不回退」守卫，官网没跟上时不会覆盖这份记录。

    2026-11-24 闸门：期号必须等于最新期+1 才准采用——中彩网把 2016131
    （01-06 连号+07）当成「131」回报，旧逻辑补个年份前缀就写进历史，
    所有组的 131 期判定全被带歪（AEIM/CGKO 等页面连错假象的根源）。
    """
    record = fast_draw_record(game, seen, source_name)
    expected = _expected_next_issue(game)
    if expected and record["issue"] != expected:
        print(f"[快源闸门] {source_name} 回报期号 {record['issue']} ≠ 期望下一期 "
              f"{expected}，判定为旧年份同期号，拒绝采用", flush=True)
        return None
    if game == "ssq" and is_placeholder_draw(seen.get("red") or [], seen.get("blue") or ""):
        print(f"[快源闸门] {source_name} 回报 {record['issue']} 为占位号 "
              f"01 02 03 04 05 06 + 07（未开奖期默认值），拒绝采用", flush=True)
        return None
    if game == "3d":
        save_json(DAILY_PATH, record)
        save_json(DAILY_PATH.parent / f"{record['drawDate']}.json", record)
        # 12-03 事故根因：判定脚本读 index.json，快源必须先补索引，
        # 否则当晚所有 323 期判定被误判为「未开奖应留空」（verify 6 项假失败）。
        upsert_daily_index(record)
    else:
        save_json(SSQ_DAILY_PATH, record)
        upsert_ssq_history(record)
    pending = load_json(draw_source.FAST_DRAW_PATH, {}) or {}
    pending[game] = {"issue": record["issue"], "numbers": seen["display"],
                     "source": source_name, "time": record["updatedAt"]}
    save_json(draw_source.FAST_DRAW_PATH, pending)
    print(f"[快源采用] {source_name} 先见 {record['issue']} {seen['display']}，"
          f"已写入开奖文件并触发判定（官网到货后复核）", flush=True)
    draw_latency.note_from_record(game, record)
    return {"from": "", "issue": record["issue"], "numbers": seen["display"],
            "drawDate": record["drawDate"], "record": record}


def verify_fast_draws(report: dict) -> None:
    """快源采用后的官网复核：号码一致 → 清登记；不一致 → 官网数据全表重算并告警。"""
    pending = load_json(draw_source.FAST_DRAW_PATH, {}) or {}
    if not pending:
        return
    for game in list(pending):
        adopted = pending[game]
        path = DAILY_PATH if game == "3d" else SSQ_DAILY_PATH
        record = load_json(path, {}) or {}
        if record.get("fastAdopted") or str(record.get("issue") or "") != adopted.get("issue"):
            continue   # 官网还没跟上或还没写盘，留着下轮复核
        official = ("".join(record.get("numbers") or []) if game == "3d"
                    else " ".join(record.get("red") or [])
                    + " + " + str(record.get("blue") or ""))
        if draw_source.digits_key(official) == draw_source.digits_key(adopted.get("numbers", "")):
            print(f"[快源复核] {game} {adopted.get('issue')} 与官网一致，采用有效", flush=True)
        else:
            print(f"[快源复核] {game} {adopted.get('issue')} 与官网不一致！"
                  f"快源 {adopted.get('numbers')} vs 官网 {official}，按官网全表重算", flush=True)
            report.setdefault("errors", []).append(
                f"快源 {adopted.get('source')} 号码与官网不一致：{adopted.get('issue')} "
                f"{adopted.get('numbers')} ≠ {official}，已用官网数据重算")
            code, output = run_script("draw_link.py", ["--apply"], timeout=300)
            if code != 0:
                report["errors"].append(f"快源复核重算失败：{tail(output, 200)}")
            run_script("push_live_snapshot.py", ["--quiet"], timeout=180)
        del pending[game]
        save_json(draw_source.FAST_DRAW_PATH, pending)


# 官网取号超时（秒）。开奖窗口里每拍间隔 60 秒，取号本身再占 180 秒会把节拍
# 顶到 4 分钟开外——2026-11-16 21:26 就是 124 超时把整拍吃掉、第三方探测被跳过。
OFFICIAL_FETCH_TIMEOUT = 60


def poll_draw_published(interval: int = 60, max_minutes: int = 45,
                        on_change=None) -> dict[str, dict]:
    """开奖等待窗口内就地等号：两个彩种哪个没出就等哪个，等到就返回变化明细。

    每拍两件事：①逐个问第三方源（500彩票网、中彩网）有没有先见到号码——首次
    可见时间记 draw-source-times.json；②官网取号（3D / 双色球各一个请求）。
    2026-11-16 起顺序反转：快源秒级响应，官网 60 秒超时也不阻塞出号。
    每拍间隔 60 秒（原 120 秒）：源站一发布，1–2 分钟内就能采用。

    采用规则（2026-11-15 晚修正）：官网先出用官网；官网没出但任一第三方源已见，
    **立刻采用最先见到的那家**（adopt_fast_draw），官网到货后由 verify_fast_draws 复核。
    旧写法是「只有触发源先见才采用」，而触发源缺配置时默认官网——等于永远等官网，
    21:15 开奖、21:21 第三方已出号，我们却一动不动等了半小时。触发源只决定
    「优先信谁」，不能决定「要不要采用」。

    每拍刷新运行锁，免得等到一半被别的实例判成「锁已过期」而并发跑起来。
    """
    games = pending_draw_games(now())
    if not games:
        return {}
    before = {
        game: str((load_json(path, {}) or {}).get("issue") or "")
        for game, _script, path in games
    }
    expected = {}
    for game in before:
        # 快源探测要的是「下一期开奖号」的完整期号：3D 七位（2026309）、双色球七位
        # （2026133）。曾误用 expected_issue() 给 3D 传三位预测号 309，中彩网接口
        # 按七位匹配 → 整场返回空，3D 快源实际只剩 500 一家（2026-11-19 修复）。
        expected[game] = (expected_ssq_issue(before[game]) if game == "ssq"
                          else expected_draw_issue_3d(before[game]))
    labels = {"3d": "3D", "ssq": "双色球"}
    trigger = draw_source.load_trigger()
    deadline = now() + dt.timedelta(minutes=max_minutes)
    resolved: dict[str, dict] = {}
    linked: set[str] = set()
    while now() < deadline and in_draw_wait(now()):
        time.sleep(interval)
        touch_run_lock()
        changed: dict[str, dict] = {}
        for game, script, path in games:
            if game in resolved:          # 这个彩种本轮已拿到，别再重复取
                continue
            # ① 第三方源先问（秒级）：2026-11-16 官网 21:15 开奖、21:32 仍无号，
            #    取号请求 180 秒超时；旧顺序「官网失败 → continue」把第三方探测整段
            #    跳过，两个源（500、中彩网）21:20 就挂着 432，系统却干等到 21:35。
            #    先问快源，官网超时也不影响出号；官网到货后 verify_fast_draws 复核。
            adopted_seen = None
            adopted_name = ""
            seen_trigger = None
            for name, source in draw_source.SOURCES.items():
                try:
                    seen = source["fetch"](game, expected[game])
                except Exception as error:      # 单源异常不能拖垮整拍
                    print(f"[开奖守望] {labels[game]} {source.get('label')} 探测异常："
                          f"{type(error).__name__}: {error}", flush=True)
                    continue
                if not seen:
                    continue
                draw_source.record_source_time(game, name,
                                               seen["issue"], seen.get("numbers", ""))
                print(f"[开奖守望] {labels[game]} {source['label']} "
                      f"{now().strftime('%H:%M')} 已见 {seen['issue']} "
                      f"{seen.get('numbers', '')}", flush=True)
                if adopted_seen is None:            # 最先见到的一家，先到先用
                    adopted_seen, adopted_name = seen, name
                if name == trigger:                 # 配置的触发源优先于先到者
                    seen_trigger = (name, seen)
            if seen_trigger:
                adopted_name, adopted_seen = seen_trigger
            # ② 官网（权威口径）：超时或失败都不再丢弃第三方结果
            record = {}
            issue = ""
            official_new = False
            code, output = run_script(script, timeout=OFFICIAL_FETCH_TIMEOUT)
            if code != 0:
                print(f"[开奖守望] {labels[game]} 官网取号失败（退出码 {code}）："
                      f"{tail(output, 120)}；本次改用第三方源结果", flush=True)
            else:
                record = load_json(path, {}) or {}
                issue = str(record.get("issue") or "")
                official_new = bool(issue) and issue != before[game]
            if official_new:
                numbers = ("".join(record.get("numbers") or []) if game == "3d" else
                           f"{' '.join(record.get('red') or [])} + {record.get('blue')}")
                changed[game] = {
                    "from": before[game],
                    "issue": issue,
                    "numbers": numbers,
                    "drawDate": record.get("drawDate"),
                    "record": record,
                }
                draw_source.record_source_time(game, "cwl", issue, numbers)
                print(f"[开奖守望] 等到{labels[game]}新号码 {before[game]} → {issue} "
                      f"{numbers}（{now().strftime('%H:%M')}）", flush=True)
            elif adopted_seen:
                adopted = adopt_fast_draw(game, adopted_seen, adopted_name)
                if adopted:                       # 闸门拒收时不触发联动
                    changed[game] = adopted
        if changed:
            resolved.update(changed)
            reactivate_tracker("draw-" + "-".join(sorted(changed)))
            fresh = {g: v for g, v in changed.items() if g not in linked}
            if fresh and on_change:
                # 事件驱动：谁先开奖谁先算先推，不等另一个彩种
                on_change(fresh)
                linked.update(fresh)
            if len(resolved) >= len(games):
                return resolved
            still = "、".join(labels[g] for g, _s, _p in games if g not in resolved)
            print(f"[开奖守望] {now().strftime('%H:%M')} 已拿到"
                  f"{'、'.join(labels[g] for g in changed)}，继续等 {still}", flush=True)
            continue
        waiting = "、".join(labels[game] for game, _s, _p in games if game not in resolved)
        print(f"[开奖守望] {now().strftime('%H:%M')} 官网仍未公布（在等 {waiting}），"
              f"{interval} 秒后再看", flush=True)
    return resolved



def expected_ssq_issue(draw_issue: str) -> str:
    """双色球已开奖期号 → 下一期完整期号。"""
    digits = re.sub(r"\D", "", str(draw_issue or ""))
    if len(digits) != 7:
        return ""
    year, tail = int(digits[:4]), int(digits[-3:])
    if tail >= SSQ_ISSUES_PER_YEAR:
        return f"{year + 1}001"
    return f"{year}{tail + 1:03d}"


def minutes_since(stamp: str | None) -> float:
    if not stamp:
        return 1e9
    try:
        then = dt.datetime.fromisoformat(stamp)
    except ValueError:
        return 1e9
    if then.tzinfo is None:
        then = then.astimezone()
    return (now() - then).total_seconds() / 60.0


def network_ready(timeout: float = 6.0) -> bool:
    """抓取前网络预检：2026-11-13 06:03 那轮在唤醒后立刻跑，
    多个站点同时 [Errno 8] nodename nor servname（DNS 未就绪），
    一整轮抓取只剩 13/169 篇，却照样消耗了一次配额。
    这里先探一次官网 DNS+TCP，失败就当本轮网络不可用。"""
    import socket
    for host in ("www.cwl.gov.cn", "www.97654.com"):
        try:
            socket.create_connection((host, 443), timeout=timeout).close()
            return True
        except OSError:
            continue
    return False


def _lock_pid_alive(pid: int) -> bool:
    """锁里记的进程还活着吗（被 kill / 崩溃的运行会留下假锁）。"""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return True
    return True


def touch_run_lock() -> None:
    """刷新运行锁（等号期间每一拍调用），避免长等待被误判成过期。"""
    try:
        RUN_LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
        RUN_LOCK_PATH.write_text(
            f"{now().isoformat(timespec='seconds')} pid={os.getpid()}", encoding="utf-8")
    except OSError:
        pass


def acquire_run_lock() -> bool:
    """运行互斥锁：13:00 的 3D 场与 13:10 的双色球场曾并发打架，
    两进程交替覆写 .auto-update-state.json，谁的数据都不完整。
    锁文件存在且未过期 → 拒绝运行；进程已死或已过期（崩溃残留）→ 接管。

    2026-11-14：304 期事故当天出现过「锁在、进程没了」的残留锁（文件停在 22:31，
    没有任何对应运行），流水线因此空转到 23:31。锁里现在记 pid，死的立即接管。
    """
    if RUN_LOCK_PATH.exists():
        try:
            parts = RUN_LOCK_PATH.read_text(encoding="utf-8").strip().split()
        except OSError:
            parts = []
        pid = None
        for part in parts[1:]:
            if part.startswith("pid="):
                try:
                    pid = int(part[4:])
                except ValueError:
                    pid = None
        if pid and not _lock_pid_alive(pid):
            print(f"[锁] 上次运行（pid={pid}）已不在，接管残留锁", flush=True)
        else:
            try:
                stamp = dt.datetime.fromisoformat(parts[0] if parts else "")
                if stamp.tzinfo is None:
                    # 兼容旧实例写入的无时区戳：按本地时区归一化，
                    # 避免 aware now() 与 naive stamp 相减时 TypeError
                    stamp = stamp.astimezone()
                age = (now() - stamp).total_seconds() / 60
                if age < RUN_LOCK_STALE_MINUTES:
                    return False
            except ValueError:
                pass  # 锁内容损坏，视为残留，接管
    RUN_LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
    RUN_LOCK_PATH.write_text(
        f"{now().isoformat(timespec='seconds')} pid={os.getpid()}", encoding="utf-8")
    return True


def release_run_lock() -> None:
    try:
        RUN_LOCK_PATH.unlink()
    except FileNotFoundError:
        pass


def run(args) -> int:
    state = load_json(STATE_PATH, {}) or {}
    started = now()
    report: dict = {
        "startedAt": started.isoformat(timespec="seconds"),
        "draw": None, "expectedIssue": None, "predictionIssue": None,
        "fillBefore": None, "fillAfter": None,
        "fetched": False, "fetchArgs": [], "skipReason": "",
        "rateLimited": False, "errors": [], "needPublish": False,
        "ssq": None, "ssqChanged": False,
        "ssqHistory": None, "ssqHistoryChanged": False,
        "ssqS9": None, "ssqExperts": None,
        "sd1": None, "shapeChanged": 0,
        "inspection": None,
    }

    # 巡检窗口判定（早于所有抓取分支：双色球要在 1d/1e 之前知道本轮是否强制刷新）
    inspect_ssq, inspect_3d = resolve_inspections(started, state)
    if inspect_ssq and not inspect_3d and inspection_due(started, state, "3d"):
        # 14:00 双色球巡检与 12:00 3D 补跑窗口重叠：3D 顺延到 14:30 正场
        print(f"[巡检] 3D 场次与 {inspect_ssq} 同轮且已过正场，顺延给 14:30",
              flush=True)
    # 2026-11-19：11:00 深扫 / 11:20 收口场都要把作者列表索引刷满一天（--deep），
    # 否则「标题当期、正文上一期」的骨架稿永远进不了索引（43/51/52 页 133 期事故）。
    ssq_finalize = in_ssq_finalize(started)
    ssq_deep = bool(inspect_ssq) or ssq_finalize
    ssq_fetch_args = ["--recent"] + (["--deep"] if ssq_deep else [])
    if inspect_ssq or inspect_3d:
        report["inspection"] = {"ssq": inspect_ssq or None, "threeD": inspect_3d or None}
        print(f"[巡检] 本轮到点：{inspect_ssq or ''} {inspect_3d or ''}".strip(),
              flush=True)

    # ---- 1. 开奖号（轻量，几乎不会被限流；--ssq-only 模式跳过 3D）----
    if args.ssq_only:
        report["draw"] = None
    else:
        code, output = run_script("fetch_daily.py", timeout=180)
        if code != 0:
            report["errors"].append(f"fetch_daily 退出码 {code}：{tail(output, 300)}")
        daily = load_json(DAILY_PATH, {}) or {}
        draw_issue = str(daily.get("issue") or "")
        report["draw"] = {"issue": draw_issue,
                          "date": daily.get("drawDate"),
                          "numbers": "".join(daily.get("numbers") or []),
                          "updatedAt": daily.get("updatedAt")}
        report["expectedIssue"] = expected_issue(draw_issue)
        draw_latency.note_from_record("3d", daily)   # 首次落地记账（重复落地不覆盖）

        # ---- 1a2. 开奖窗口就地等号（2026-11-14 事故）----
        # 11-14 的 304 期：21:32 这轮取号时官网还没公布，脚本照常启动 27 分钟全量抓取，
        # 下一轮要等 15 分钟（22:14）才再取号，用户白等近一小时。
        # 窗口内号码没出就在这里每 2 分钟看一次，一出现立刻往下走判定+推送，
        # 不把「取号」压到下一轮。
        if not args.dry_run and in_draw_wait(started) and pending_draw_games(started):
            waiting = "、".join({"3d": "3D", "ssq": "双色球"}[game]
                               for game, _script, _path in pending_draw_games(started))
            ssq_local = str((load_json(SSQ_DAILY_PATH, {}) or {}).get("issue") or "?")
            print(f"[开奖守望] 进入等号：在等 {waiting}"
                  f"（表内 3D {draw_issue or '?'} / 双色球 {ssq_local}），"
                  f"已过开奖时间", flush=True)

            def _live_link(fresh: dict) -> None:
                """谁先拿到号码就先算先推，不等另一个彩种，也不等流水线走到 1c。

                2026-11-15 晚：双色球 131 期 21:21 第三方源已出号，却因为这里要等
                「下一个 15 分钟轮次」才进表，用户白等半小时。开奖号一到就地把
                历史导入 + 判定 + 推云端跑完。
                """
                patch = {"errors": report.setdefault("errors", []),
                         "ssqChanged": False, "ssqHistoryChanged": False}
                done = []
                if fresh.get("ssq"):
                    patch["ssq"] = {"issue": fresh["ssq"]["issue"]}
                    patch["ssqChanged"] = refresh_ssq_from_history(report)
                    done.append(f"双色球 {fresh['ssq']['issue']}")
                if fresh.get("3d"):
                    record = fresh["3d"]["record"]
                    patch["draw"] = {"issue": record.get("issue"),
                                     "date": record.get("drawDate"),
                                     "numbers": "".join(record.get("numbers") or []),
                                     "updatedAt": record.get("updatedAt")}
                    done.append(f"3D {record.get('issue')}")
                early_draw_link(patch, state)
                # 标记已处理：后面 1b/1c 的常规联动不会再重复算一遍
                if fresh.get("3d"):
                    state["lastDrawIssue"] = fresh["3d"]["record"].get("issue")
                if fresh.get("ssq"):
                    state["lastSsqIssue"] = fresh["ssq"]["issue"]
                save_json(STATE_PATH, state)
                print(f"[即时联动] {'、'.join(done)} 已判定并推送", flush=True)

            changed = poll_draw_published(on_change=_live_link)
            if changed.get("3d"):
                record = changed["3d"]["record"]
                report["draw"] = {"issue": record.get("issue"),
                                  "date": record.get("drawDate"),
                                  "numbers": "".join(record.get("numbers") or []),
                                  "updatedAt": record.get("updatedAt")}
                report["expectedIssue"] = expected_issue(str(record.get("issue") or ""))
                report["drawWaited"] = True
            if changed.get("ssq"):
                report["ssqWaited"] = changed["ssq"]["issue"]
            if not changed:
                report.setdefault("warnings", []).append(
                    "开奖等待窗口内官网一直未公布新号码")

    # ---- 1b. 双色球开奖号（第 32 页起用；同一站点，一次请求，失败不阻断 3D 流程）----
    ssq_path = ROOT / "data" / "daily" / "ssq-latest.json"
    ssq_before = load_json(ssq_path, {}) or {}
    ssq_code, ssq_output = run_script("fetch_ssq_daily.py", timeout=120)
    if ssq_code != 0:
        report["errors"].append(f"fetch_ssq_daily 退出码 {ssq_code}：{tail(ssq_output, 200)}")
    ssq = load_json(ssq_path, {}) or {}
    report["ssq"] = {"issue": ssq.get("issue"), "red": ssq.get("red"), "blue": ssq.get("blue")}
    draw_latency.note_from_record("ssq", ssq)   # 双色球首次落地记账
    report["ssqChanged"] = bool(ssq.get("issue")) and (
        ssq.get("issue") != ssq_before.get("issue")
        or ssq.get("red") != ssq_before.get("red")
        or ssq.get("blue") != ssq_before.get("blue")
        or ssq.get("issue") != state.get("lastSsqIssue")
    )

    # ---- 1c. 双色球历史开奖 → S1 表（新浪站，与 3D 站彼此独立，每场只 1 个请求）----
    # 新期号出来后：更新 ssq-history.json → 增量写进 documents.json 的 S1 页 →
    # 由下面的 sync_public.py 一起发到公网；网页端还会按同一份 JSON 再无感补写一次。
    history_path = SSQ_HISTORY_PATH
    history_before = load_json(history_path, {}) or {}
    changed_history = refresh_ssq_from_history(report, history_before)
    history_after = load_json(history_path, {}) or {}
    report["ssqHistory"] = {
        "count": history_after.get("count"),
        "latestIssue": history_after.get("latestIssue"),
    }
    report["ssqHistoryChanged"] = changed_history

    # ---- 1b2. 开奖变更即刻联动 ----
    if not args.dry_run:
        # 快源采用后的官网复核（号码不符会自动用官网数据全表重算）
        verify_fast_draws(report)
        summary = early_draw_link(report, state, ssq_only=args.ssq_only)
        if summary:
            report["earlyDrawLink"] = summary

    documents = load_json(DOCUMENTS_PATH, []) or []
    sources = load_json(ROOT / "data" / "sources.json", {}) or {}
    exempt = set(sources.get("fillExempt") or [])
    prediction = load_json(PREDICTION_PATH, {}) or {}
    report["predictionIssue"] = str(prediction.get("issue") or "")
    before = fill_stats(prediction, documents, exempt)
    report["fillBefore"] = before

    # ---- 1d. 双色球专家表：S9（78500 三栏目）与 S10（800820 专家三胆）----
    # 只在「最新一期开奖号还没进表」时才去抓：S9 一次 3 个请求、S10 一个作者一个请求，
    # 没必要每场都跑。抓到就立刻落盘并让 needPublish 置真。
    ssq_issue = re.sub(r"\D", "", str((report.get("ssq") or {}).get("issue") or ""))
    ssq_target_issue = expected_ssq_issue(ssq_issue)
    report["ssqTargetIssue"] = ssq_target_issue or None

    s9_path = ROOT / "data" / "daily" / "ssq-s9.json"
    s9_payload = load_json(s9_path, {}) or {}
    s9_section = (s9_payload.get("sections") or {}).get("S9-1") or {}
    # 2026-11-14 修复「第 44–46 页开奖后不跟进」：判重不能只看期号 key。
    # 开奖当晚 21:49 抓得太早，78500 还没发文，fetch 落了一个 picks 为空的
    # 占位期（2026131），此后「key 存在就不重抓」把它挡到周日深扫为止。
    # 现在按「实际有几个作者交稿」判：不足历史满编（10 位）就补抓，
    # 有 75 分钟节流兜底，不会连发打站。
    s9_expected = max((len(v.get("picks") or {}) for v in s9_section.values()), default=0)
    s9_target_picks = len(((s9_section.get(ssq_target_issue) or {}).get("picks") or {}))
    s9_issues = set(s9_section.keys())
    s9_latest = sorted(s9_issues)
    report["ssqS9"] = {"latestIssue": s9_latest[-1] if s9_latest else None, "changed": False}
    # 巡检日（周二/四/日 11:00、14:00）无视 75 分钟节流、也无视「本期已入库」：
    # 全面巡检的意义就是抓「当期已入库但作者还在补发」的漏稿。
    if (ssq_target_issue and not args.dry_run
            and (ssq_target_issue not in s9_issues
                 or s9_target_picks < s9_expected
                 or inspect_ssq)
            and (inspect_ssq
                 or minutes_since(state.get("lastSsqS9CheckAt")) >= SSQ_FEED_REFRESH_MINUTES)):
        state["lastSsqS9CheckAt"] = started.isoformat(timespec="seconds")
        code, output = run_script("fetch_ssq_s9.py", timeout=300)
        if code != 0:
            report["errors"].append(f"fetch_ssq_s9 退出码 {code}：{tail(output, 200)}")
        else:
            refreshed = load_json(s9_path, {}) or {}
            refreshed_sections = refreshed.get("sections") or {}
            refreshed_issues = set((refreshed_sections.get("S9-1") or {}).keys())
            refreshed_latest = sorted(refreshed_issues)
            if refreshed_sections != (s9_payload.get("sections") or {}):
                import_code, import_output = run_script("import_ssq_s9.py", ["--apply"], timeout=180)
                if import_code != 0:
                    report["errors"].append(
                        f"import_ssq_s9 退出码 {import_code}：{tail(import_output, 200)}"
                    )
                else:
                    report["ssqS9"]["changed"] = True
                    print(f"[S9] {tail(import_output, 300)}", flush=True)
            report["ssqS9"]["latestIssue"] = refreshed_latest[-1] if refreshed_latest else None

    experts_path = ROOT / "data" / "daily" / "ssq-experts.json"
    experts_payload = load_json(experts_path, {}) or {}
    experts_issues = experts_payload.get("issues") or {}
    experts_latest = sorted(experts_issues)
    report["ssqExperts"] = {"latestIssue": experts_latest[-1] if experts_latest else None, "changed": False}
    # 2026-11-14 同款修复：key 存在 ≠ 交稿齐全。历史满编 15 位，
    # 当期作者数没追平就继续补抓（--resume 幂等，75 分钟节流兜底），
    # 别让晚发稿的作者拖到周日深扫才进表。
    experts_expected = max((len(v) for v in experts_issues.values() if v), default=0)
    # 2026-11-15 缺数事故：原来只看「当期」是否满编，历史期缺多少都不会触发补抓，
    # 于是 115/122/125/129/130 期各缺 3–9 格一直烂在库里（47 页肉眼可见的空格）。
    # 现在把最近 6 期一起纳入判断，缺格就补——抓取侧同时加宽了列表刷新窗口。
    experts_recent = [
        k for k in sorted(experts_issues)
        if len(k) == 7 and (not ssq_target_issue or int(k) <= int(ssq_target_issue) + 1)
    ][-6:]
    experts_gaps = [
        k for k in experts_recent
        if len(experts_issues.get(k) or {}) < experts_expected
    ]
    if experts_gaps:
        report["ssqExperts"]["gaps"] = experts_gaps
    if (ssq_target_issue and not args.dry_run
            and (ssq_target_issue not in experts_issues
                 or len(experts_issues.get(ssq_target_issue) or {}) < experts_expected
                 or experts_gaps
                 or inspect_ssq)
            and (inspect_ssq
                 or minutes_since(state.get("lastSsqExpertsCheckAt")) >= SSQ_FEED_REFRESH_MINUTES)):
        state["lastSsqExpertsCheckAt"] = started.isoformat(timespec="seconds")
        # 刷 10 页 ≈ 一周多的新稿：晚发/漏跑的稿子还能在窗口里被重新看到
        code, output = run_script(
            "fetch_ssq_experts.py", ["--resume", "--refresh-pages", "10", "--max-refetch", "8"],
            timeout=900)
        if code != 0:
            report["errors"].append(f"fetch_ssq_experts 退出码 {code}：{tail(output, 200)}")
        else:
            refreshed = load_json(experts_path, {}) or {}
            refreshed_issues = refreshed.get("issues") or {}
            refreshed_keys = sorted(refreshed_issues)
            if refreshed_issues != experts_issues:
                import_code, import_output = run_script("import_ssq_s10.py", ["--apply"], timeout=180)
                if import_code != 0:
                    report["errors"].append(
                        f"import_ssq_s10 退出码 {import_code}：{tail(import_output, 200)}"
                    )
                else:
                    report["ssqExperts"]["changed"] = True
                    print(f"[S10] {tail(import_output, 300)}", flush=True)
            report["ssqExperts"]["latestIssue"] = refreshed_keys[-1] if refreshed_keys else None

    # ---- 1e. 杀号作者表（800820 专栏作者，v72）：新文章增量抓取 ----
    # 数据页 + 排名页都由 import 脚本整页重建，authors 数据变了才重导并发布。
    # 爬取锁（全量回溯进行中）存在时跳过，避免两个进程同时打 800820。
    kill_path = ROOT / "data" / "daily" / "ssq-kill-authors.json"
    kill_payload = load_json(kill_path, {}) or {}
    report["ssqKill"] = {"changed": False}
    kill_lock = ROOT / "data" / ".kill-crawl.lock"
    if kill_lock.exists():
        report["ssqKill"]["skipReason"] = "全量爬取进行中（锁存在），本轮跳过"
    elif not args.dry_run and kill_payload.get("authors"):
        code, output = run_script("fetch_ssq_kill_authors.py", ssq_fetch_args, timeout=900)
        if code != 0:
            report["errors"].append(
                f"fetch_ssq_kill_authors 退出码 {code}：{tail(output, 200)}"
            )
        else:
            refreshed = load_json(kill_path, {}) or {}
            if refreshed.get("authors") != kill_payload.get("authors"):
                import_code, import_output = run_script(
                    "import_ssq_kill_authors.py", ["--apply"], timeout=180)
                if import_code != 0:
                    report["errors"].append(
                        f"import_ssq_kill_authors 退出码 {import_code}：{tail(import_output, 200)}"
                    )
                else:
                    report["ssqKill"]["changed"] = True
                    print(f"[杀号作者] {tail(import_output, 300)}", flush=True)

    # ---- 1f. 杀号作者表 B 批（list_47 点点红→猪八戒 → S8-5/S8-8）：同款增量 ----
    killb_path = ROOT / "data" / "daily" / "ssq-kill-authors-b.json"
    killb_payload = load_json(killb_path, {}) or {}
    report["ssqKillB"] = {"changed": False}
    if not killb_payload.get("authors"):
        report["ssqKillB"]["skipReason"] = "无 B 批采集数据，跳过"
    elif kill_lock.exists():
        report["ssqKillB"]["skipReason"] = "全量爬取进行中（锁存在），本轮跳过"
    elif not args.dry_run:
        code, output = run_script(
            "fetch_ssq_kill_authors_b.py", ssq_fetch_args, timeout=900)
        if code != 0:
            report["errors"].append(
                f"fetch_ssq_kill_authors_b 退出码 {code}：{tail(output, 200)}")
        else:
            refreshed = load_json(killb_path, {}) or {}
            if refreshed.get("authors") != killb_payload.get("authors"):
                import_code, import_output = run_script(
                    "import_ssq_kill_authors_b.py", ["--apply"], timeout=180)
                if import_code != 0:
                    report["errors"].append(
                        f"import_ssq_kill_authors_b 退出码 {import_code}："
                        f"{tail(import_output, 200)}")
                else:
                    report["ssqKillB"]["changed"] = True
                    print(f"[杀号作者B] {tail(import_output, 300)}", flush=True)

    # ---- 1g. 杀蓝作者表（list_39 二狗→蛋蛋 → SL1–SL5）：同款增量 ----
    blue_path = ROOT / "data" / "daily" / "ssq-kill-blue-authors.json"
    blue_payload = load_json(blue_path, {}) or {}
    report["ssqKillBlue"] = {"changed": False}
    if not blue_payload.get("authors"):
        report["ssqKillBlue"]["skipReason"] = "无杀蓝作者采集数据，跳过"
    elif kill_lock.exists():
        report["ssqKillBlue"]["skipReason"] = "全量爬取进行中（锁存在），本轮跳过"
    elif not args.dry_run:
        code, output = run_script(
            "fetch_ssq_blue_authors.py", ssq_fetch_args, timeout=900)
        if code != 0:
            report["errors"].append(
                f"fetch_ssq_blue_authors 退出码 {code}：{tail(output, 200)}")
        else:
            refreshed = load_json(blue_path, {}) or {}
            if refreshed.get("authors") != blue_payload.get("authors"):
                import_code, import_output = run_script(
                    "import_ssq_blue_authors.py", ["--apply"], timeout=180)
                if import_code != 0:
                    report["errors"].append(
                        f"import_ssq_blue_authors 退出码 {import_code}："
                        f"{tail(import_output, 200)}")
                else:
                    report["ssqKillBlue"]["changed"] = True
                    print(f"[杀蓝作者] {tail(import_output, 300)}", flush=True)

    # ---- 1h. 红球定胆作者表（list_100 点名 17 位 → SHD1–SHD3）：同款增量 ----
    reddan_path = ROOT / "data" / "daily" / "ssq-red-dan-authors.json"
    reddan_payload = load_json(reddan_path, {}) or {}
    report["ssqRedDan"] = {"changed": False}
    if not reddan_payload.get("authors"):
        report["ssqRedDan"]["skipReason"] = "无红球定胆采集数据，跳过"
    elif (ROOT / "data" / ".red-dan-crawl.lock").exists():
        report["ssqRedDan"]["skipReason"] = "全量爬取进行中（锁存在），本轮跳过"
    elif not args.dry_run:
        code, output = run_script(
            "fetch_ssq_red_dan_authors.py", ssq_fetch_args, timeout=900)
        if code != 0:
            report["errors"].append(
                f"fetch_ssq_red_dan_authors 退出码 {code}：{tail(output, 200)}")
        else:
            refreshed = load_json(reddan_path, {}) or {}
            if refreshed.get("authors") != reddan_payload.get("authors"):
                import_code, import_output = run_script(
                    "import_ssq_red_dan_authors.py", ["--apply"], timeout=180)
                if import_code != 0:
                    report["errors"].append(
                        f"import_ssq_red_dan_authors 退出码 {import_code}："
                        f"{tail(import_output, 200)}")
                else:
                    report["ssqRedDan"]["changed"] = True
                    print(f"[红球定胆] {tail(import_output, 300)}", flush=True)
                group_code, group_output = run_script(          # 2026-11-24：红胆分组（按 id 相邻）
                    "shd_group_predictor.py", ["--apply"], timeout=180)
                if group_code != 0:
                    report["errors"].append(
                        f"shd_group_predictor 退出码 {group_code}："
                        f"{tail(group_output, 200)}")

    # ---- 1h2. S11 杀三/四/五红（cmw163 彩岷网文章源，2026-12-11）----
    # 源站每期以「一篇文章一位作者」发布，没有表格页；抓列表 5 页 → 新文章进缓存，
    # 再离线解析写进第 75–79 页。开奖联动那侧只跑离线写库（SSQ_LOCAL_JUDGE），
    # 网络抖动不影响开奖推送时延。
    if not args.dry_run:
        code, output = run_script("fetch_ssq_kill_red.py", ["--sync"], timeout=600)
        if code != 0:
            report["errors"].append(
                f"fetch_ssq_kill_red --sync 退出码 {code}：{tail(output, 200)}")
        else:
            print(f"[S11 杀红] {tail(output, 300)}", flush=True)

    # ---- 1h3. S12 杀三/四/五红（97654 天中网，2026-12-11）----
    # 同一形态：每天一篇文章/栏目，正文自带 16–20 期历史；抓列表 4 页盖住近三期，
    # 新文章进缓存后离线解析写进第 80–82 页。杀几个由号码个数定，判词有
    # 正确/对/准/✓ 与 错/✗ 两套，判定一律用本机开奖号重算（源站判词只做交叉校验）。
    if not args.dry_run:
        code, output = run_script("fetch_ssq_kill_red_97654.py", ["--sync"], timeout=600)
        if code != 0:
            report["errors"].append(
                f"fetch_ssq_kill_red_97654 --sync 退出码 {code}：{tail(output, 200)}")
        else:
            print(f"[S12 杀红] {tail(output, 300)}", flush=True)

    # ---- 1h3b. S13 另三源采集 + 空列回填（2026-12-20 第74/79/84页不跟进事故永久机制）----
    # 事故根因：ydniu/800820/ssqzj 三个采集器 + 合并脚本从未进流水线，源站已发
    # 146/147 期，交稿库却停在 144/145，S13 对应页整页不跟进。此段每轮：
    #   ① 三源联网抓 → 更新交稿库（800820 已修为全量重建，不再误删 S13 已有作者）
    #   ② backfill_extended_authors --apply 把新期号码填进 S13 空列（不重排、不动已有号码）
    # 停更作者（cmw163 系）由 remove/fix 脚本的排除名单挡住，不会被加回来。
    if not args.dry_run:
        for script, label in (
            ("fetch_ssq_kill_red_ydniu.py", "ydniu 杀红"),
            ("fetch_ssq_kill_red_800820.py", "800820 杀红"),
            ("fetch_ssq_dan_ssqzj.py", "ssqzj 杀红"),
        ):
            flag = ["--sync"]
            code, output = run_script(script, flag, timeout=600)
            if code != 0:
                report["errors"].append(f"{script} {' '.join(flag)} 退出码 {code}：{tail(output, 200)}")
            else:
                print(f"[{label}] {tail(output, 200)}", flush=True)
        # 三源更新后回填 S13 空列（只填空、不重排、不动已有号码与判定）
        code, output = run_script("backfill_extended_authors.py", ["--apply"], timeout=180)
        if code != 0:
            report["errors"].append(f"backfill_extended_authors --apply 退出码 {code}：{tail(output, 200)}")
        else:
            print(f"[S13空列回填] {tail(output, 200)}", flush=True)
        # 2026-12-25 永久闸门：S13 已有作者按空格补新期 + 本机重算判定（不重排/不增删页）。
        # 800820 索引刷新后旧列 147/148 缺口必须自动回填，杜绝第76页整页停更。
        code, output = run_script("fill_s13_gaps.py", ["--apply"], timeout=180)
        if code != 0:
            report["errors"].append(f"fill_s13_gaps --apply 退出码 {code}：{tail(output, 200)}")
        else:
            print(f"[S13空格补缺] {tail(output, 200)}", flush=True)

    # ---- 1h4. S14 胆码页四源采集 + 按期回填（2026-12-16 145期整期全空事故永久机制）----
    # 事故根因：fetch_ssq_dan_authors.py 从未进流水线，源站提前发下期稿后没有任何
    # 自动环节把号码搬进 S14 页，144/145 两期都靠人工一次性回填。此段每轮：
    # 强制刷新四站列表页 → 解析进池 → 对池最新两期（T 提前稿 + T-1 补判定）调
    # backfill_dan_issue.py 只填空格、号码保真、不重排。全程不碰开奖即时推送时延。
    if not args.dry_run:
        code, output = run_script("refresh_s14_pages.py", ["--quiet"], timeout=900)
        if code != 0:
            report["errors"].append(
                f"refresh_s14_pages 退出码 {code}：{tail(output, 200)}")
        else:
            print(f"[S14胆码] {tail(output, 300)}", flush=True)

    # ---- 1i. 双色球巡检收尾（2026-11-13 定案）----
    # 11:00 深扫：把全部派生页按现有历史强制重算一遍（导入脚本幂等、纯本地），
    #   修「数据已在库里、页面没重建」的漏判；14:00 增量：只补新文章，不重算。
    if inspect_ssq and not args.dry_run:
        if inspect_ssq.endswith("11:00") or inspect_ssq.endswith("11:20"):
            # 清单与开奖联动共用 SSQ_LOCAL_JUDGE，避免两处漂移（2026-11-17：
            # 这里原来漏了 S10，深扫也补不到 47/48 页的判定）
            for script, label in SSQ_LOCAL_JUDGE:
                code, output = run_script(script, ["--apply"], timeout=180)
                if code != 0:
                    report["errors"].append(
                        f"巡检 {script} 退出码 {code}：{tail(output, 200)}")
                else:
                    print(f"[巡检·{label}] {tail(output, 160)}", flush=True)
            report["inspection"]["deep"] = True
        mark_inspection_done(state, inspect_ssq, started)
        print(f"[巡检] {inspect_ssq} 双色球链路完成"
              f"{'（深扫：派生页已重算）' if (inspect_ssq.endswith('11:00') or inspect_ssq.endswith('11:20')) else '（增量）'}",
              flush=True)

    # ---- 1j. 双色球收口报告（2026-11-19 用户定：11:30 前 100% 到位）----
    # 每轮覆写 data/daily/ssq-coverage.json：哪页缺哪位作者、是源站未发还是待回访。
    # 当日首次「满编且已过 11:15」的时刻记为 finalizedAt，此后不再改写，作为当日定论。
    if not args.dry_run:
        # 先记旧文件的定稿时刻：ssq_coverage.py 每次整文件重写，会把 finalizedAt 冲掉
        prior = load_json(SSQ_COVERAGE_PATH, {}) or {}
        code, output = run_script("ssq_coverage.py", [], timeout=120)
        if code not in (0, 2):                 # 2 = 有缺口，属正常返回
            report["errors"].append(f"ssq_coverage 退出码 {code}：{tail(output, 200)}")
        cov = load_json(SSQ_COVERAGE_PATH, {}) or {}
        if cov:
            today = started.date().isoformat()
            if (prior.get("finalizedAt") or "").startswith(today) and prior.get("issue") == cov.get("issue"):
                cov["finalizedAt"] = prior["finalizedAt"]
            if cov.get("ok") and not cov.get("finalizedAt") and in_ssq_finalize(started):
                cov["finalizedAt"] = cov.get("generatedAt")
            cov["finalized"] = bool(cov.get("finalizedAt"))
            SSQ_COVERAGE_PATH.write_text(
                json.dumps(cov, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
            report["ssqCoverage"] = cov
            if cov.get("ok"):
                print(f"[SSQ收口] {cov.get('issue')} 期 {cov.get('filled')}/{cov.get('need')} 全部到位"
                      + (f"（定稿 {cov['finalizedAt'][11:16]}）" if cov.get("finalizedAt") else ""),
                      flush=True)
            else:
                gaps = "；".join(
                    f"p{item.get('page')} 缺 {len(item.get('missing') or [])} 位"
                    for item in (cov.get("pages") or [])[:4])
                print(f"[SSQ收口] {cov.get('issue')} 期 {cov.get('filled')}/{cov.get('need')}"
                      f"，仍缺 {cov.get('missingCells')} 格：{gaps}", flush=True)

    # ---- 1k. 发布时间跟踪（2026-11-20 用户新功能，区块化管理）----
    # active：每轮抓列表→补详情发布时间→统计→出任务面板；任务 100% 完成 → 静默(done)，
    # 时段外无新稿 → 暂时静默(offwindow)、进入作者发布时段自动激活。
    # 重新激活：开奖落号（reactivate_tracker）/ 新指令 / 进时段，见 publish_tracker.py。
    PUBLISH_TRACKER_STATE = ROOT / "data" / "daily" / "publish-tracker-state.json"
    if not args.dry_run:
        pt_code, pt_out = run_script("publish_tracker.py", ["--run"], timeout=240)
        if pt_code != 0:
            report["errors"].append(f"publish_tracker 退出码 {pt_code}：{tail(pt_out, 200)}")
        pt_state = load_json(PUBLISH_TRACKER_STATE, {}) or {}
        report["publishTracker"] = {
            "mode": pt_state.get("mode"),
            "kind": pt_state.get("kind"),
            "reason": pt_state.get("reason"),
            "tasks": pt_state.get("tasks"),
            "lastCapture": pt_state.get("lastCapture"),
        }
        pt_kind = pt_state.get("kind") or ""
        if pt_state.get("mode") == "silent":
            print(f"[发布跟踪] 已静默（{pt_kind or 'done'}；"
                  + ("时段一到自动激活）" if pt_kind == "offwindow" else "下次开奖自动重新激活）"),
                  flush=True)

    # ---- 2. 是否抓预测 ----
    hour = started.hour
    pages = args.pages
    reason = ""
    # 2026-11-16：能不能把抓取范围收到「只抓缺页对应的站」。
    # 期号落后、晚间发布高峰、强制重抓这三种情况要广度，一律不缩范围。
    scope_ok = True
    if args.ssq_only:
        # ssq-only 模式：不抓 3D 预测，上面 1b–1e 的双色球链路已跑完
        report["skipReason"] = report.get("skipReason") or "ssq-only：只跑双色球链路"
    gap = minutes_since(state.get("lastPredictAt"))
    today = started.date().isoformat()
    if state.get("fetchDate") != today:
        state["fetchDate"] = today
        state["fetchCount"] = 0
    report["fetchesToday"] = state.get("fetchCount", 0)
    # 整页空缺单独判定：全局完整度达标也不许留空白整页（2026-11-13 第 20 页事故）
    gaps = genuine_gaps(before.get("emptyDocs") or [], report.get("predictionIssue") or "")
    report["gapDocs"] = gaps
    if args.ssq_only:
        pass  # ssq-only：跳过 3D 抓取判断链（skipReason 已在上方设置）
    elif args.force:
        reason = "强制重抓"
        pages = pages or 8
        scope_ok = False
    elif (hour in EVENING_HOURS
          and report["expectedIssue"]
          and report["predictionIssue"] != report["expectedIssue"]
          and NEXT_ISSUE_GRACE_MINUTES <= minutes_since(state.get("lastRateLimitedAt")) < COOLDOWN_MINUTES
          and state.get("cooldownGraceAt") != state.get("lastRateLimitedAt")):
        # V58：次期首抓优先于单站 468 全局冷却；每冷却窗口仅豁免一次，限量 3 页
        state["cooldownGraceAt"] = state.get("lastRateLimitedAt")
        reason = "次期首抓优先：468 冷却内限量补抓（晚间高峰，3 页）"
        pages = 3
        scope_ok = False
    elif minutes_since(state.get("lastRateLimitedAt")) < COOLDOWN_MINUTES:
        report["skipReason"] = (
            f"限流冷却中（上次 468 在 {state.get('lastRateLimitedAt')}，"
            f"冷却 {COOLDOWN_MINUTES} 分钟）"
        )
    elif minutes_since(state.get("lastNetworkFailAt")) < NETWORK_RETRY_MINUTES:
        report["skipReason"] = (
            f"网络预检未通过（上次 {state.get('lastNetworkFailAt')}），"
            f"{NETWORK_RETRY_MINUTES:.0f} 分钟后重试"
        )
    elif in_draw_wait(started) and pending_draw_games(started):
        # 2026-11-14 事故：21:32 那轮「晚间发布高峰」全量抓取跑了 27 分钟，
        # 而 304 期号码 22:14 才公布，取号因此被憋到 22:14:54，用户白等近一小时。
        # 号码没出就不起长抓取（3D 每天等；双色球二/四/日等），改由 1a2 段就地等号。
        names = "、".join({"3d": "3D", "ssq": "双色球"}[game]
                          for game, _script, _path in pending_draw_games(started))
        report["skipReason"] = (
            f"今晚{names}开奖号未出，不启动长抓取，就地每 2 分钟取号")
    elif hour == 21 and 10 <= started.minute <= 24:
        # 开奖窗口让位（2026-11-13 用户反馈「21:15 开奖了还没更新」）：
        # 21:09 起跑的全量抓取要 27 分钟，正好把 21:15 的开奖判定压到 21:36 之后。
        # 开奖前后 15 分钟一律不启动长抓取（含期号落后），先让开奖号与判定跑完；
        # 抓取顺延到 21:25 之后，与 22:30 场照样覆盖次期预测。
        report["skipReason"] = (
            "开奖窗口让位（21:15 开奖，先让开奖号与判定跑完，抓取顺延）")
    elif report["expectedIssue"] and report["predictionIssue"] != report["expectedIssue"]:
        reason = f"期号落后（表内 {report['predictionIssue']}，应为 {report['expectedIssue']}）"
        scope_ok = False        # 新一期刚露面：必须全站广扫，不能按缺口缩范围
        # 2026-11-16「死寂」整改：原先期号落后就扫 6 页（240 篇 × 多站 × 1.2 秒节流
        # ≈ 20 分钟），这段时间 documents 不变、云库不变，页面一动不动，用户以为系统挂了。
        # 列表按时间倒序，当期稿子必在前 3 页；晚发的稿子下一轮仍在前 3 页出现，
        # 历史缺口另有 gapDocs 定向补抓通道，所以 3 页足够，把一轮压到 6–8 分钟。
        pages = pages or 3
    elif in_finalize_window(started) and before["filled"] < before["need"] \
            and gap >= FINALIZE_MIN_GAP_MINUTES:
        # 15:00 收口：不管 60 分钟常规间隔，只要没满编就补，只抓缺页对应的站。
        # 这一步的意义是把「晚发稿」的窗口从 15:00 前移到 14:30–14:58，
        # 用户 15:00 拿到的一定是齐的（或带明确缺口清单）。
        reason = (f"15:00 收口：{before['filled']}/{before['need']}，"
                  f"补 {len(gaps) or '部分'} 页缺格")
        pages = pages or 3
    elif gap < HARD_GAP_MINUTES:
        # 同一时间窗内重复触发（比如手动点过一次）就别再抓，避免无意义请求
        report["skipReason"] = (
            f"距上次抓取 {gap:.0f} 分钟，未到 {HARD_GAP_MINUTES} 分钟的最小间隔"
        )
    elif state.get("fetchCount", 0) >= MAX_FETCHES_PER_DAY - (
        0 if hour in EVENING_HOURS else RESERVED_EVENING_FETCHES
    ):
        # 白天不得侵占晚间保底配额：21–23 点各站才发次期预测，配额要留到那时候
        report["skipReason"] = (
            f"今天已抓取 {state.get('fetchCount')} 次，"
            f"白天上限 {MAX_FETCHES_PER_DAY - RESERVED_EVENING_FETCHES} 次已用尽"
            f"（晚间保底 {RESERVED_EVENING_FETCHES} 次）"
        )
    elif inspect_3d and gap >= HARD_GAP_MINUTES:
        # 定时巡检：先本地扫缺（零请求），只在真缺页上补抓；不受 MIN_FILL_RATIO 约束
        inspect_missing = inspection_gaps(prediction, documents, exempt)
        inspect_targets = inspection_targets(inspect_missing, state, started)
        report["inspection"]["gaps"] = inspect_missing
        report["inspection"]["targets"] = inspect_targets
        if inspect_targets:
            reason = (f"定时巡检 {inspect_3d}：{len(inspect_missing)} 页缺格，补 "
                      f"{len(inspect_targets)} 页"
                      f"（{'、'.join(t.rsplit('/', 1)[-1] for t in inspect_targets)}）")
            pages = pages or INSPECTION_PAGES
        else:
            report["skipReason"] = (
                f"定时巡检 {inspect_3d} 通过：{len(inspect_missing)} 页待补，"
                f"均已达当日上限或本轮无需抓取")
            mark_inspection_done(state, inspect_3d, started)
            print(f"[巡检] {inspect_3d} 无新增缺格，跳过抓取", flush=True)
    elif hour in EVENING_HOURS:
        reason = "晚间发布高峰"
        pages = pages or 6
        scope_ok = False        # 次期稿子集中发布：需要覆盖所有站
    elif hour in MORNING_HOURS and before["ratio"] < MIN_FILL_RATIO:
        reason = "隔夜补发窗口"
        pages = pages or 5
    elif gaps and gap >= REFRESH_GAP_MINUTES:
        reason = f"整页空缺 {len(gaps)} 页（{'、'.join(g.rsplit('/', 1)[-1] for g in gaps)}），补整页"
        pages = pages or 4
    elif before["ratio"] < MIN_FILL_RATIO and gap >= REFRESH_GAP_MINUTES:
        reason = f"当期完整度 {before['ratio']:.0%} 偏低，补空"
        pages = pages or 4
    else:
        report["skipReason"] = (
            f"当期 {report['predictionIssue']} 完整度 {before['ratio']:.0%}，"
            f"无需重抓（上次抓取 {state.get('lastPredictAt') or '未知'}）"
        )

    site_args: list[str] = []
    if reason and scope_ok:
        # 只抓「缺页对应的站」。页满编时直接不抓 —— 以前每轮全站扫 16 家、
        # 翻 8–10 层列表、几百篇历史稿，一轮 20–40 分钟，绝大多数轮次是空跑。
        try:
            scoped = fetch_scope_plan()
        except Exception as error:                      # noqa: BLE001 - 算不出就按全量
            print(f"[范围] 计算失败（{type(error).__name__}: {error}），按全量抓", flush=True)
            scoped = None
        if scoped:
            report["fetchScope"] = scoped
            print(f"[范围] {scoped.get('reason')}", flush=True)
            if scoped.get("action") == "skip":
                # 交叉校验：范围说「满编」，但完整度统计说没满 → 以完整度为准，宁可多抓。
                # 2026-11-17 事故：两者口径不同源（一个按页面定义、一个按 feed 格数），
                # 该不一致让全天 19 轮零抓取，缺口 83 格挂了一整天。
                stats_now = fill_stats(prediction, documents, exempt)
                if stats_now["filled"] < stats_now["need"]:
                    scoped = dict(scoped, action="full", pages=4,
                                  reason=(f"范围判定满编，但完整度 {stats_now['filled']}/"
                                          f"{stats_now['need']} 未达标，按全量保底"))
                    report["fetchScope"] = scoped
                    print(f"[范围] {scoped['reason']}", flush=True)
                    pages = min(pages or 4, 4)
                else:
                    report["skipReason"] = scoped.get("reason") or "当期已满编，本轮不抓"
                    reason = ""
            if scoped.get("action") == "targeted":
                sites = scoped.get("sites") or []
                if sites:
                    site_args = ["--site", ",".join(sites)]
                    pages = min(pages or scoped.get("pages") or 3,
                                scoped.get("pages") or 3)
    if reason and not args.dry_run:
        if not network_ready():
            report["skipReason"] = "网络预检未通过（DNS/目标站不可达），本轮不抓、不消耗配额"
            state["lastNetworkFailAt"] = now().isoformat(timespec="seconds")
            print("[更新] 网络预检未通过，跳过本轮抓取（不计入每日配额）", flush=True)
            reason = ""
    if reason and not args.dry_run:
        report["fetchArgs"] = ["--pages", str(pages)] + site_args
        print(f"[更新] {reason} → fetch_predictions.py --pages {pages}"
              + (f" --site {site_args[1]}" if site_args else ""), flush=True)
        previous_generated = (
            load_json(PREDICTION_PATH, {}) or {}).get("generatedAt")
        # 超时放宽到 45 分钟：2026-11-10 加每主机节流后全量抓取约需 20-35 分钟，
        # 原 900s 会在中途被杀，导致 latest.json 根本不落盘（15:31 场的教训）。
        code, output = run_script("fetch_predictions.py",
                                  ["--pages", str(pages)] + site_args, timeout=2700)
        print(tail(output, 4000), flush=True)
        if "468" in output:
            report["rateLimited"] = True
            state["lastRateLimitedAt"] = now().isoformat(timespec="seconds")
            report["errors"].append("触发第三方限流 HTTP 468，已进入冷却")
        if code == 124:
            report["errors"].append("fetch_predictions 抓取超时，保留上一份预测数据")
        elif code != 0:
            report["errors"].append(f"fetch_predictions 退出码 {code}")
        state["lastPredictAt"] = now().isoformat(timespec="seconds")
        # 2026-11-13 整改：失败（超时 / 468 / 无任何产出）不再消耗每日配额。
        # 原实现不管成败都 +1，导致「06:03 DNS 全灭 + 两次 468」直接烧掉 3 次配额，
        # 上午就把当天额度用光，08:19/08:42 才发布的当期文章再没机会被抓。
        fetched_ok = code == 0 and not report.get("rateLimited")
        if fetched_ok:
            state["fetchCount"] = state.get("fetchCount", 0) + 1
            state["lastNetworkFailAt"] = ""
        else:
            state["lastNetworkFailAt"] = now().isoformat(timespec="seconds")
        report["fetchesToday"] = state.get("fetchCount", 0)
        prediction = load_json(PREDICTION_PATH, {}) or {}
        report["fetched"] = bool(
            code == 0 and prediction.get("generatedAt") != previous_generated
        )
        if code == 0 and not report["fetched"]:
            report["errors"].append("采集未生成新预测，保留上一版数据")
        report["predictionIssue"] = str(prediction.get("issue") or "")
        report["fillAfter"] = fill_stats(prediction, documents, exempt)
        record_fill_timing(prediction)
        if inspect_3d:
            # 只有真抓成功才算这一场巡检做完；失败留白，2 小时补跑窗口内还能再试
            if fetched_ok:
                mark_inspection_done(state, inspect_3d, started,
                                     (report.get("inspection") or {}).get("targets"))
                print(f"[巡检] {inspect_3d} 补抓完成，当日不再重复", flush=True)
            else:
                print(f"[巡检] {inspect_3d} 抓取未成功，保留补跑机会", flush=True)
    elif reason and args.dry_run:
        report["skipReason"] = f"dry-run：本应抓取（{reason}，pages={pages}）"
        print(f"[dry-run] {reason} → 会执行 fetch_predictions.py --pages {pages}", flush=True)

    # ---- 2.45 缺格体检 + 整页缺口的定向补抓（2026-11-17 巡检加固）----
    # 每轮固定跑 cell_audit（零网络，毫秒级），把缺口分成四类：
    #   LATE      同页别的作者已发稿、这一列没跟上 → 当轮定向补抓
    #   STALE     连续 3 期（含本期）全空 → 映射失效嫌疑，报警（作者改名/换栏目/站点改版）
    #   UNMAPPED  列有定义但找不到任何「列→站点/作者」映射 → 结构性缺配，报警
    #   PENDING   最近有值、本期空 → 源站还没发，正常等待，不算漏洞
    # 2026-11-17 教训：第 3/10/17/18/28/29/30 页缺 26 格，闸门误判满编后全天 19 轮
    # 零抓取，直到用户看图报障才被发现——固定体检就是把这类「无声漏洞」变成
    # 每轮自动汇报的硬检查项。
    audit_late: list[str] = []
    if not args.ssq_only:
        code, output = run_script("cell_audit.py", ["--json"], timeout=120)
        if code == 0:
            try:
                cell_report = json.loads(output.strip() or "{}")
            except ValueError:
                cell_report = {}
            risks = cell_report.get("counts") or {}
            report["cellAudit"] = {
                "issue": cell_report.get("issue"),
                "counts": risks,
                "pendingCells": cell_report.get("pendingCells") or 0,
                "openPages": cell_report.get("openPages") or [],
                "cells": [
                    {"doc": cell.get("doc"), "column": cell.get("column"),
                     "state": cell.get("state"), "authors": cell.get("authors"),
                     "sites": cell.get("sites")}
                    for cell in (cell_report.get("cells") or [])
                ],
            }
            print(f"[体检] {cell_report.get('issue')} 期 "
                  f"漏洞 {sum(risks.values())} 格 {risks or '无'}"
                  f"（等发稿 {report['cellAudit']['pendingCells']} 格）", flush=True)
            for cell in report["cellAudit"]["cells"]:
                if cell.get("state") == "LATE" and cell.get("doc"):
                    audit_late.append(str(cell["doc"]))
        else:
            print(f"[体检] cell_audit 退出码 {code}：{tail(output, 200)}", flush=True)
        # 2026-12-24 永久闸门：全站作者列断更扫描（不依赖单次采集器，曾稳定供数、
        # 连续 >=4 期无值的列一律报警；杜绝两胆页 20 位断更 5–7 期、cjcp-kill 14 格
        # 断更整日无人发现的事故）。每轮流水线必跑，结果落 data/daily/stale-column-report.json。
        run_script("stale_column_scan.py", [], timeout=120)
        # 2026-12-24 永久闸门：未来期数值扫描（第31页345期提前发稿未被主动发现的事故）。
        # > 当期+1 有值一律 ALERT；= 当期+1 的提前发稿明确列明，不再静默。
        run_script("future_issue_scan.py", [], timeout=120)
        future_report = load_json(ROOT / "data" / "daily" / "future-issue-report.json", {}) or {}
        report["futureIssueScan"] = {
            "counts": future_report.get("counts") or {},
            "alerts": future_report.get("alerts") or [],
            "early": future_report.get("early") or [],
        }
        if future_report.get("alerts"):
            print(f"[未来期告警] {len(future_report['alerts'])} 行超过当期+1 却有值："
                  + "、".join(f"P{a['page']}{a['issue']}期" for a in future_report["alerts"][:10]),
                  flush=True)
        elif future_report.get("early"):
            print(f"[提前发稿] {len(future_report['early'])} 行当期+1 有值："
                  + "、".join(f"P{a['page']}{a['issue']}期" for a in future_report["early"][:10]),
                  flush=True)
        stale_report = load_json(ROOT / "data" / "daily" / "stale-column-report.json", {}) or {}
        report["staleColumnScan"] = {
            "counts": stale_report.get("counts") or {},
            "alerts": [
                {"page": item.get("page"), "doc": item.get("doc"),
                 "column": item.get("name"), "gap": item.get("gap"),
                 "sites": item.get("sites"), "authors": item.get("authors")}
                for item in (stale_report.get("alerts") or [])
            ],
        }
        if stale_report.get("alerts"):
            print(f"[断更告警] {len(stale_report['alerts'])} 列连续 >=4 期无值："
                  + "、".join(f"P{a['page']}{a['name']}" for a in stale_report["alerts"][:10]),
                  flush=True)

    # 原整页缺口通道（2026-11-14 第 20 页事故）保留：只抓该页背后的站、只补这一页、
    if not args.ssq_only and not args.dry_run:
        fresh = load_json(PREDICTION_PATH, {}) or {}
        fresh_issue = str(fresh.get("issue") or "")
        fresh_gaps = genuine_gaps(
            (fill_stats(fresh, documents, exempt).get("emptyDocs") or []), fresh_issue)
        # 体检判定的 LATE 页（部分缺格、同页已发稿）并入补抓清单：
        # 整页空走 genuine_gaps，部分缺格走体检，两条腿都不缺。
        for doc_id in audit_late:
            if doc_id not in fresh_gaps:
                fresh_gaps.append(doc_id)
        if fresh_gaps:
            report["gapDocs"] = fresh_gaps
        plan = gap_retry_plan(
            fresh_gaps, gap_document_sites(fresh_gaps, sources), state, today,
            fresh_issue, str(report.get("expectedIssue") or fresh_issue),
            minutes_since(state.get("lastRateLimitedAt")),
            minutes_since(state.get("lastNetworkFailAt")))
        if plan:
            attempts = state.setdefault("gapRetry", {})
            for day in [key for key in attempts if key != today]:
                attempts.pop(day, None)  # 只留当天计数，防止状态文件无限膨胀
            today_attempts = attempts.setdefault(today, {})
            last_at = state.setdefault("gapRetryAt", {})
            report["gapRetry"] = []
            for doc_id, sites in plan:
                code, output = run_script(
                    "fetch_predictions.py",
                    ["--site", ",".join(sites),
                     "--doc", doc_id, "--issue", fresh_issue, "--pages", "2", "--no-prev"],
                    timeout=600)
                last_at[doc_id] = now().isoformat(timespec="seconds")
                today_attempts[doc_id] = int(today_attempts.get(doc_id) or 0) + 1
                filled = ((load_json(PREDICTION_PATH, {}) or {}).get("documents", {})
                          .get(doc_id, {}).get("cells") or {})
                report["gapRetry"].append({"doc": doc_id, "sites": sites,
                                           "code": code, "cells": len(filled)})
                print(f"[缺口] 定向补抓 {doc_id.rsplit('/', 1)[-1]}"
                      f"（{'、'.join(sites)}）退出码 {code}：{tail(output, 300)}", flush=True)

    # ---- 2.4 把 latest.json 烤入 documents.json（2026-11-10 事故后的硬步骤）----
    # 事故根因：抓取只写 data/predictions/latest.json，documents.json 始终是空的，
    # 网页靠浏览器端 applyPredictionFeed 贴行显示——只要贴行没跑到，用户就看到
    # 「第 20/23/24/25 页整页空白」。这里每轮无条件烤一次（幂等：只填空格、
    # 不覆盖手工录入、判定只补空白），保证同步出去的 documents.json 自带数据。
    if not args.ssq_only and not args.dry_run:
        # 第 3 页陈华专用规则（2026-11-29 定案）：推荐码 = 胆+防+两胆三位，
        # 独胆两个定位位置由星号给出；先于此步落盘，bake 再烤入判定。
        chenhua_code, chenhua_output = run_script(
            "chenhua_rebuild.py", ["--from-latest", "--apply"], timeout=60)
        print(f"[陈华] {tail(chenhua_output, 200)}", flush=True)
        if chenhua_code != 0:
            report["errors"].append(
                f"chenhua_rebuild 退出码 {chenhua_code}：{tail(chenhua_output, 200)}")

        # 12-04 根因治理：陈华双页权威闸门不过，禁止 bake / 推云。
        # 不为填满而猜，也不让 800820 赌胆原串 11111 再烤进第 4 页三胆。
        guard_ok = True
        guard_code, guard_out = run_script(
            "guard_chenhua_authority.py", ["--check"], timeout=60)
        if guard_code != 0:
            # 12-04 夜间加固（曲扬令「永远不能再发生」）：
            # ① 先按权威源自动归一 feed（删错误站点/非权威/未覆盖期的脏 cell）；
            # ② 归一后复检：通过则本轮正常继续，彻底自愈；
            # ③ 复检仍失败（documents 层被污染，非 feed 层能自愈）→ 整轮硬停，
            #    退出码 2 供看门狗发现，绝不推云/同步脏数据。
            norm_code, norm_out = run_script(
                "guard_chenhua_authority.py", ["--normalize"], timeout=60)
            print(f"[陈华] feed 自动归一：{tail(norm_out, 200)}", flush=True)
            guard_code, guard_out = run_script(
                "guard_chenhua_authority.py", ["--check"], timeout=60)
        if guard_code != 0:
            guard_ok = False
            report["errors"].append(
                f"陈华双页权威闸门失败（归一后仍失败）：{tail(guard_out, 400)}")
            print(f"[陈华] 权威闸门归一后仍失败，整轮硬停：{tail(guard_out, 400)}",
                  flush=True)
            print("\n=== 决策摘要（陈华闸门硬停）===")
            print(json.dumps(report, ensure_ascii=False, indent=2))
            return 2
        else:
            print("[陈华] 权威闸门通过（P3=800820 赌胆 / P4=cmw163 三胆）",
                  flush=True)

        if guard_ok:
            code, output = run_script("bake_prediction_history.py", ["--apply"], timeout=300)
            report["bake"] = tail(output, 400)
            if code != 0:
                report["errors"].append(
                    f"bake_prediction_history 退出码 {code}：{tail(output, 300)}")
            else:
                match = re.search(r"烤入 (\d+) 格", output or "")
                report["bakedCells"] = int(match.group(1)) if match else 0
                mark_match = re.search(r"判定 (\d+) 条", output or "")
                report["bakedMarks"] = int(mark_match.group(1)) if mark_match else 0
                if "离线降级" in (output or ""):
                    report["errors"].append("福彩官网开奖接口不可用，判定仅覆盖本机已核验开奖号")
                print(f"[烤入] {tail(output, 260)}", flush=True)

                # 12-04 根因治理：判定/行序变化后作者黄/红台账必须跟着刷新。
                # 旧实现只有手工 --apply 才写台账，重排或重判后旧连错段长期挂表头。
                color_code, color_out = run_script(
                    "author_streak.py", ["--refresh"], timeout=60)
                if color_code != 0:
                    report.setdefault("warnings", []).append(
                        f"作者着色台账刷新失败：{tail(color_out, 200)}")
                else:
                    print(f"[作者颜色] {tail(color_out, 160)}", flush=True)

                # ---- 2.41 烤完就推（2026-11-16「死寂」整改）----
                # 关键顺序：抓取只写 latest.json，documents.json 要等这一步 bake 才更新。
                # 旧实现整轮末尾才推一次，抓取+bake+判定+校验这一长串（10–30 分钟）页面
                # 一动不动，用户原话「作者发了稿，页面二十多分钟没有任何动静」。
                # 现在烤入成功就推一次；判定/统计随后还会再推，页面最早这一刻就能看到新号码。
                if not args.no_sync:
                    quick_code, quick_out = run_script(
                        "push_live_snapshot.py", args=["--quiet"], timeout=180)
                    if quick_code == 0:
                        print(f"[即时推送] 烤入完成即推云：{tail(quick_out, 160)}",
                              flush=True)
                    else:
                        report.setdefault("warnings", []).append(
                            f"bake 后即时推送失败：{tail(quick_out, 160)}")
                        print(f"[即时推送] 失败（不影响本机）：{tail(quick_out, 160)}",
                              flush=True)

    # ---- 2.45 第 26/31 页联动（2026-11-12 用户反馈后的硬步骤）----
    # 事故根因：31 页 ✓ 一直只在浏览器端临时渲染、从没写回 documents.json；
    # 26 页兰姐/天天因 cz89「NNN期：五码XXXXX 开」带复盘句式被通用解析器漏掉，
    # 列表页翻页后旧期文章被顶掉，历史格无人回填。两个脚本都只填空格、
    # 手工录入优先、幂等，所以每轮无条件跑；cz89 脚本自带 20 分钟节流。
    if not args.ssq_only and not args.dry_run:
        code, output = run_script("sync_cz89_sd1.py", ["--apply"], timeout=180)
        sd1_result = {"cells": 0, "marks": 0}
        if code != 0:
            report["errors"].append(
                f"sync_cz89_sd1 退出码 {code}：{tail(output, 300)}")
        else:
            cell_match = re.search(r"补号码 (\d+) 格", output or "")
            mark_match = re.search(r"补判定 (\d+) 格", output or "")
            sd1_result["cells"] = int(cell_match.group(1)) if cell_match else 0
            sd1_result["marks"] = int(mark_match.group(1)) if mark_match else 0
            if sd1_result["cells"] or sd1_result["marks"]:
                print(f"[SD1] {tail(output, 260)}", flush=True)
        report["sd1"] = sd1_result

        # ---- 2.46 彩经/澳客专家杀尾杀跨（2026-11-20 新四页，图带 OCR）----
        code, output = run_script("fetch_kill_experts.py", ["--apply"], timeout=240)
        kexp_result = {"cells": 0, "marks": 0, "lowConfidence": 0}
        if code != 0:
            report["errors"].append(
                f"fetch_kill_experts 退出码 {code}：{tail(output, 300)}")
        else:
            fill_match = re.search(r"取(\d+)/10", output or "")
            low_match = re.search(r"低置信(\d+)", output or "")
            judge_match = re.search(r"判定(\d+)", output or "")
            kexp_result["cells"] = int(fill_match.group(1)) if fill_match else 0
            kexp_result["lowConfidence"] = int(low_match.group(1)) if low_match else 0
            kexp_result["marks"] = int(judge_match.group(1)) if judge_match else 0
            if kexp_result["cells"] or kexp_result["marks"] or kexp_result["lowConfidence"]:
                print(f"[专家杀尾杀跨] {tail(output, 260)}", flush=True)
        report["killExperts"] = kexp_result

        # ---- 2.46.1 猪八戒两码和（2026-11-20 换掉 SD2 暮色列；沿用 2.46 的「导入器供数」区块）----
        # 猪八戒发在 800820 list_44（条件/形态栏目），常规胆码链扫不到；
        # 专用导入器只填空格、20 分钟节流、1 列表页 + 1 篇文章。
        code, output = run_script("sync_800820_zhubajie.py", ["--apply"], timeout=180)
        zbj_result = {"cells": 0, "marks": 0}
        if code != 0:
            report["errors"].append(
                f"sync_800820_zhubajie 退出码 {code}：{tail(output, 300)}")
        else:
            cell_match = re.search(r"补号码 (\d+) 格", output or "")
            mark_match = re.search(r"补判定 (\d+) 格", output or "")
            zbj_result["cells"] = int(cell_match.group(1)) if cell_match else 0
            zbj_result["marks"] = int(mark_match.group(1)) if mark_match else 0
            if zbj_result["cells"] or zbj_result["marks"]:
                print(f"[猪八戒] {tail(output, 240)}", flush=True)
        report["zhubajie"] = zbj_result

        code, output = run_script("apply_shape_marks.py", ["--apply"], timeout=120)
        if code != 0:
            report["errors"].append(
                f"apply_shape_marks 退出码 {code}：{tail(output, 300)}")
        else:
            shape_match = re.search(r"需变更 (\d+) 格", output or "")
            report["shapeChanged"] = int(shape_match.group(1)) if shape_match else 0
            if report["shapeChanged"]:
                print(f"[形态] {tail(output, 260)}", flush=True)

        # ---- 2.45b 两胆页（第9/10页 20 位作者）逐期同步（2026-12-24 永久挂入）----
        # 事故：fetch_dan2_history.py / backfill_dan2_history.py 为一次性历史回填脚本，
        # 从未挂入流水线，宋先生/战斗天使/彩神天下/盐都杂谈等 20 位自 339 期起断更
        # 5–7 期，且 cell_audit 的 PENDING 口径将其静默。先增量采源站，再只补格不重排。
        code, output = run_script("fetch_dan2_history.py", ["--workers", "6"], timeout=900)
        if code != 0:
            report["errors"].append(
                f"fetch_dan2_history 退出码 {code}：{tail(output, 240)}")
        else:
            code2, output2 = run_script("advance_dan2_pages.py", ["--apply"], timeout=120)
            if code2 == 0:
                print(f"[两胆页] {tail(output2, 200)}", flush=True)
            else:
                report["errors"].append(
                    f"advance_dan2_pages 退出码 {code2}：{tail(output2, 240)}")

        # ---- 2.46 统计列补齐（2026-11-14 用户反馈「统计项对错符号缺失」）----
        # 统计文本只有前端打开该页时才落盘，没打开过的页整列是空的；
        # 判定也只在「本行 = 最新开奖期」时发生。这里用本地开奖号（--offline，
        # 零请求）重算统计值并补符号，只填空格、幂等，每轮无害。
        code, output = run_script(
            "judge_stat_columns.py", ["--apply", "--offline"], timeout=120)
        if code != 0:
            report["errors"].append(
                f"judge_stat_columns 退出码 {code}：{tail(output, 300)}")
        else:
            text_match = re.search(r"补统计值 (\d+) 格", output or "")
            mark_match = re.search(r"补符号 (\d+) 格", output or "")
            report["statColumns"] = {
                "text": int(text_match.group(1)) if text_match else 0,
                "marks": int(mark_match.group(1)) if mark_match else 0,
            }
            if report["statColumns"]["text"] or report["statColumns"]["marks"]:
                print(f"[统计列] {tail(output, 260)}", flush=True)

        # ---- 2.46.1 杀号专家列判定方向校准（2026-12-02 事故根治）----
        # 12-02 曲扬抽查发现「翠」列源站标「对」、库里却是 wrong，逐格核对共 215 格
        # 方向反转且逐期累积（v160 只修了图带页）。判定由前端 feed 写入，历史源站
        # 自带判定与本站 kill 口径相反时会把错值沉淀下来。每轮用权威口径幂等校准，
        # 与 judge_stat_columns 同样只改 marks、不碰号码，零请求。
        code, output = run_script(
            "rejudge_kill_direction.py", ["--apply"], timeout=120)
        if code != 0:
            report["errors"].append(
                f"rejudge_kill_direction 退出码 {code}：{tail(output, 300)}")
        else:
            match = re.search(r"已落盘 (\d+) 格", output or "")
            fixed = int(match.group(1)) if match else 0
            report["killDirection"] = {"fixed": fixed}
            if fixed:
                print(f"[判定方向] {tail(output, 260)}", flush=True)

        # ---- 2.53 3D 作者列跨页整体排序·每期数据更新排序（V53，2026-12-25 曲扬定）----
        # 判定方向校准后综合键最新，立即跨页重发四组（A/BX杀跨/BT杀尾/C）。
        # 分组按 doc id（12-25 修复页码漂移）；零搬移幂等跳过，不写盘。
        code, output = run_script("global_order_3d.py", ["--apply"], timeout=180)
        if code != 0:
            report["errors"].append(
                f"global_order_3d 退出码 {code}：{tail(output, 300)}")
        else:
            print(f"[跨页排序] {tail(output, 200)}", flush=True)

        # ---- 2.46.2 五组页派生列（2026-11-20 新第27页）----
        # 胆码 = 上期开奖三位的对应组（对上3组取余下两组、对上2组取本组，恒4位）；
        # 四个组列 = 开奖三位全部落在该组内就打 ✓。纯本地计算，零请求、幂等。
        code, output = run_script("bake_derived_columns.py", ["--apply"], timeout=60)
        if code != 0:
            report["errors"].append(
                f"bake_derived_columns 退出码 {code}：{tail(output, 200)}")
        else:
            match = re.search(r"共 (\d+) 格", output or "")
            report["derivedColumns"] = int(match.group(1)) if match else 0
            print(f"[派生列] {tail(output, 200)}", flush=True)

        # ---- 2.46.3 陈华 feed 归一化（2026-12-18）----
        # 源站 800820 偶发脏值（338 期 '66666'、337 期 '3333'）随每轮抓取回灌 feed，
        # 与 documents 权威值（692/351）背离 → verify 报「陈华双页偏离权威」。
        # 每轮在抓取/判定后幂等归一：删 feed 脏 cell，让权威源重新采信。号码不动。
        code, output = run_script(
            "guard_chenhua_authority.py", ["--normalize"], timeout=180)
        if code != 0:
            report["errors"].append(
                f"guard_chenhua normalize 退出码 {code}：{tail(output, 200)}")
        else:
            cleaned = re.search(r"删除\s*(\d+)\s*格|cleaned\s*(\d+)", output or "")
            n = int(next((g for g in cleaned.groups() if g), 0)) if cleaned else 0
            report["chenhuaNormalize"] = n
            if n:
                print(f"[陈华归一] 删除 feed 脏 cell {n} 格", flush=True)

        # ---- 2.46.4 SSQ 观察页联动 + 策略页滚动重建（2026-12-18 曲扬定「公式计算开启同步」）----
        # 71-74 公式页（含 81/82 位置的 S8-1F/2F）随开奖滚动：已开奖期判定、
        # 下一未开奖期用 t-1 期变量出预测；号码全由公式算，零请求、无变化不写盘。
        # 策略页（杀红三档）同步滚动：策略1=固定三作者、策略2=错码作者，口径不变。
        code, output = run_script("ssq_observe_link.py", ["--apply"], timeout=120)
        if code != 0:
            report["errors"].append(f"observe_link 退出码 {code}：{tail(output, 200)}")
        else:
            m = re.search(r"联动已落盘：(\d+)", output or "")
            report["observeLink"] = int(m.group(1)) if m else 0
            if report["observeLink"]:
                print(f"[观察页联动] {report['observeLink']} 处", flush=True)
        code, output = run_script("ssq_kill_strategy_page.py", ["--refresh"], timeout=120)
        if code != 0:
            report["errors"].append(f"kill_strategy refresh 退出码 {code}：{tail(output, 200)}")
        else:
            print(f"[策略页滚动] {tail(output, 200)}", flush=True)
        # 2.46.5 杀10档滚动补齐（2026-12-18 曲扬定「按既有规则补齐」）：空格按引擎算码、
        # 判定本机重算（容错≤1）、已落盘码保真不动；无待补期不写盘。
        code, output = run_script("ssq_kill10_advance.py", ["--apply"], timeout=180)
        if code != 0:
            report["errors"].append(f"kill10 advance 退出码 {code}：{tail(output, 200)}")
        else:
            print(f"[杀10滚动] {tail(output, 200)}", flush=True)

    # ---- 2.47 feed 记账对齐（2026-11-13）----
    # 走非分位源补的号码（26 页兰姐/天天 ← cz89 复盘行）只写进 documents.json，
    # feed 里没有对应格 → 完整度把「用户看得见的数据」算成缺失（假缺口）。
    # 每轮无条件对齐一次：只补 feed 缺、本体有值的格，幂等。
    if not args.ssq_only and not args.dry_run:
        # V44：2.46.3 陈华 feed 归一已改写磁盘，若仍用抓取时的内存旧 prediction
        # 回写，会把 '55555'/'2222' 等脏陈华 cell 复活 → 权威闸门失败。
        prediction = load_json(PREDICTION_PATH, {}) or {}
        fresh_docs = load_json(DOCUMENTS_PATH, []) or []
        patched = reconcile_secondary_cells(
            prediction, fresh_docs, report.get("predictionIssue") or "", exempt)
        if patched:
            PREDICTION_PATH.write_text(
                json.dumps(prediction, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8")
            report["feedAligned"] = patched
            report["fillAfter"] = fill_stats(prediction, fresh_docs, exempt)
            print(f"[feed 对齐] 补记 {len(patched)} 格："
                  f"{'、'.join(patched[:8])}", flush=True)

    # ---- 2.5 行窗口推进（时钟同步机制）----
    # 不管这轮有没有抓数据，都把 3D 页行窗口推到最新期号+1；缺行是
    # 「网站开到 300 期、表格编号停在 100」的根因（2026-11-10 修复）。
    if not args.ssq_only:
        code, output = run_script("ensure_3d_rows.py", timeout=120)
        rows_window = {}
        try:
            start = (output or "").find("{")
            end = (output or "").rfind("}")
            if start >= 0 and end > start:
                rows_window = json.loads(output[start:end + 1])
        except ValueError:
            rows_window = {"raw": tail(output, 200)}
        report["rowsWindow"] = rows_window
        if code != 0:
            report["errors"].append(f"ensure_3d_rows 退出码 {code}：{tail(output, 300)}")
        else:
            print(f"[行窗口] upto={rows_window.get('upto')} "
                  f"added={rows_window.get('addedRows')} "
                  f"trimmed={rows_window.get('trimmedRows')}", flush=True)

    # ---- 2.9 收口补抓（14:45 后仍未满编，等到 14:52 再抓一次）----
    # 第 20 页（百十个SH）的供数文章实测 14:55 前后才换当期稿；14:46 那轮抓完是 14:50，
    # 正好错过。这里让收口轮多等一次，把「当天最后一篇稿」也收进来，15:00 前定稿。
    # SS3D_FINALIZE_RETRY=0 可关闭（测试/调试用）。
    if (not args.ssq_only and not args.dry_run
            and in_finalize_window(now())
            and str(os.environ.get("SS3D_FINALIZE_RETRY", "1")) != "0"):
        cov_docs0 = load_json(DOCUMENTS_PATH, []) or []
        stats0 = fill_stats(load_json(PREDICTION_PATH, {}) or {}, cov_docs0, exempt)
        target = now().replace(hour=14, minute=52, second=5, microsecond=0)
        wait_s = (target - now()).total_seconds()
        if stats0["filled"] < stats0["need"] and 0 < wait_s <= 480:
            print(f"[收口] 未满编 {stats0['filled']}/{stats0['need']}，"
                  f"等到 {target.strftime('%H:%M')} 再补一次"
                  f"（源站常在 14:55 换稿）", flush=True)
            time.sleep(wait_s)
            code, output = run_script("fetch_predictions.py", ["--pages", "3"], timeout=600)
            report["finalizeRetry"] = {"code": code, "tail": tail(output, 200)}
            print(f"[收口] 二次补抓退出码 {code}：{tail(output, 200)}", flush=True)
            if code == 0:
                run_script("bake_prediction_history.py", ["--apply"], timeout=300)
                report["fetched"] = True      # 让 needPublish 置真 → 末尾推云
            report["fillAfter"] = fill_stats(
                load_json(PREDICTION_PATH, {}) or {},
                load_json(DOCUMENTS_PATH, []) or [], exempt)
            after_retry = report["fillAfter"]
            print(f"[收口] 二次补抓后 {after_retry['filled']}/{after_retry['need']}",
                  flush=True)

    # ---- 2.48 双色球判定自检（2026-11-19 事故：号码到了、符号被后跑的导入清空）----
    # 21:20 快源落 133 期并完成判定，21:38 的导入脚本按 ssq-history（官网还停在
    # 132）判「未开奖」，把 39 页 270 格符号整片清掉，而体检当时拿官网 132 当期
    # 比对，报「全部已判定」。现在每轮收尾自检一次：有号码没符号就重跑判定链。
    if not args.dry_run:
        audit_code, audit_out = run_script("audit_ssq_judge.py", [], timeout=90)
        if audit_code == 1:
            print(f"[判定自检] 发现漏判，重跑判定链：{tail(audit_out, 160)}", flush=True)
            redo_failed = []
            for script, label in SSQ_LOCAL_JUDGE:
                rc, out = run_script(script, ["--apply"], timeout=180)
                if rc != 0:
                    redo_failed.append(f"{script}({rc})")
                else:
                    print(f"[判定自检·{label}] {tail(out, 120)}", flush=True)
            rc2, out2 = run_script("judge_stat_columns.py", ["--apply", "--offline"], timeout=180)
            code3, out3 = run_script("audit_ssq_judge.py", [], timeout=90)
            report["ssqJudgeRepair"] = {
                "before": tail(audit_out, 200),
                "after": tail(out3, 200),
                "ok": code3 == 0,
                "failed": redo_failed,
            }
            if code3 != 0:
                report.setdefault("errors", []).append(
                    f"双色球判定自检仍有漏判：{tail(out3, 300)}")
            else:
                print("[判定自检] 已补齐", flush=True)

    # ---- 3. 是否需要发布到公网：预测数据重抓过，或开奖号变了 ----
    after = report["fillAfter"] or before
    # 15:00 收口报告（2026-11-19 用户定案）：14:30 起每轮覆写，
    # 15:00 那一刻的版本就是当日定论 —— 满编，或明确列出「哪页哪列还没发」。
    if not args.ssq_only and not args.dry_run and (
            in_finalize_window(now()) or (now().hour, now().minute) >= FINALIZE_DEADLINE):
        try:
            cov_docs = load_json(DOCUMENTS_PATH, []) or []
            cov_pred = load_json(PREDICTION_PATH, {}) or {}
            report["coverage"] = write_coverage_report(
                cov_pred, cov_docs, exempt, sources, now(),
                str(cov_pred.get("issue") or report.get("predictionIssue") or ""))
        except Exception as error:                  # noqa: BLE001 - 报告不能拖垮主流程
            report["errors"].append(f"收口报告写入失败：{type(error).__name__}: {error}")
    draw_report = report.get("draw") or {}
    draw_changed = bool(draw_report.get("issue")) and (
        draw_report.get("issue") != state.get("lastDrawIssue")
        or "".join(draw_report.get("numbers") or []) != (state.get("lastDrawNumbers") or "")
    )
    report["drawChanged"] = draw_changed
    ssq_signals = (
        report["ssqChanged"] or report["ssqHistoryChanged"]
        or (report.get("ssqS9") or {}).get("changed")
        or (report.get("ssqExperts") or {}).get("changed")
        or (report.get("ssqKill") or {}).get("changed")
        or (report.get("ssqKillB") or {}).get("changed")
        or (report.get("ssqKillBlue") or {}).get("changed")
        or (report.get("ssqRedDan") or {}).get("changed")
    )
    if args.ssq_only:
        report["needPublish"] = bool(ssq_signals or report["errors"])
    else:
        rows_changed = bool((report.get("rowsWindow") or {}).get("changed"))
        report["needPublish"] = bool(
            report["fetched"] or draw_changed or ssq_signals or rows_changed
            or report.get("bakedCells") or report.get("bakedMarks")
            or (report.get("sd1") or {}).get("cells")
            or (report.get("sd1") or {}).get("marks")
            or report.get("shapeChanged")
            or report["errors"]
        )

    if args.ssq_only:
        state.update({
            "lastRunAt": report["startedAt"],
            "lastSsqIssue": report["ssq"].get("issue") if report["ssq"] else None,
            "lastSsqOnlyReason": reason or report.get("skipReason", ""),
            "lastSsqOnlyNeedPublish": report["needPublish"],
        })
    else:
        state.update({
            "lastRunAt": report["startedAt"],
            "lastDrawIssue": report["draw"].get("issue"),
            "lastDrawNumbers": "".join(report["draw"].get("numbers") or []),
            "lastSsqIssue": report["ssq"].get("issue") if report["ssq"] else None,
            "lastPredictionIssue": report["predictionIssue"],
            "lastFill": after,
            "lastReason": reason or report["skipReason"],
            "lastNeedPublish": report["needPublish"],
        })
    save_json(STATE_PATH, state)

    if not args.dry_run:
        write_status(report, "ssq" if args.ssq_only else "3d")

    # 状态文件也必须进入发布目录；此前在写 update-status 前同步，会留下一轮旧状态。
    # 2026-12-01：3D 试机号 + 组三判定（用户新需求）。抓牛彩网最近30期试机号，
    # 幂等合并历史库后按对位相乘公式判定。单次请求、不重试，放在开奖关键路径之后，
    # 不影响推送时延；失败只告警，保留上一份试机号库。
    if not args.dry_run and not args.ssq_only:
        tn_code, tn_output = run_script("fetch_3d_test_numbers.py", timeout=60)
        if tn_code == 0:
            g3_code, g3_output = run_script("group3_predictor.py", timeout=60)
            if g3_code == 0:
                print(f"[试机号] {tail(tn_output, 120)} | {tail(g3_output, 120)}", flush=True)
            else:
                report.setdefault("warnings", []).append(
                    f"组三判定失败：{tail(g3_output, 160)}")
        else:
            report.setdefault("warnings", []).append(
                f"试机号抓取失败（保留上一份）：{tail(tn_output, 160)}")

    # ---- 2.48 福码云数牛人说彩四栏目（第21/26/31/36页，V45）----
    # 放在 sync_public / push_live_snapshot 之前，保证静态目录与云快照带上本轮新列；
    # 源站不可达时保留上一份，不阻断主链路。
    if not args.ssq_only and not args.dry_run and not args.no_sync:
        code, output = run_script("fetch_fumayunshu_niuren.py", ["--apply"], timeout=120)
        if code != 0:
            report.setdefault("warnings", []).append(f"牛人说彩接入失败：{tail(output, 200)}")
            print(f"[牛人说彩] 抓取失败（保留上一份）：{tail(output, 200)}", flush=True)
        else:
            print(f"[牛人说彩] {tail(output, 200)}", flush=True)

    # ---- 2.49 3D之家 PC 站达人页闸门（V49，按历史数据核算胜率）----
    # 源站全量抓取走 fetch_ssqzj_pc.py --crawl/--parse + apply_ssqzj_pc.py --apply；
    # 流水线每轮核验新页与 3D 替换列仍在位，防止后续重排脚本抹掉。
    if not args.dry_run and not args.no_sync:
        code, output = run_script("apply_ssqzj_pc.py", ["--check"], timeout=120)
        if code != 0:
            report["errors"].append(f"ssqzj PC 达人页闸门失败：{tail(output, 200)}")
            print(f"[ssqzj PC] 闸门失败：{tail(output, 200)}", flush=True)
        else:
            print(f"[ssqzj PC] {tail(output, 160)}", flush=True)

    # ---- 2.50 全站停更列自动删除（V50/V52，曲扬 12-25 定：距锚点三期未更→源稿池
    # 认证→确认后自动删除；删除后同类作者按胜率自行填补并加入排序）----
    # 放在 ssqzj 落表之后、sync/push 之前：删除不回滚、保真自检后重算统计与台账。
    if not args.dry_run and not args.no_sync:
        code, output = run_script("prune_stalled_columns.py", ["--apply"], timeout=180)
        if code != 0:
            report.setdefault("warnings", []).append(f"停更列删除失败：{tail(output, 200)}")
            print(f"[停更列] 删除失败：{tail(output, 200)}", flush=True)
        else:
            print(f"[停更列] {tail(output, 200)}", flush=True)
        # V52 删后同类补位：消费 prune 台账，同池候选按胜率补入空槽并加入排序
        code, output = run_script("refill_same_category.py", ["--apply"], timeout=180)
        if code != 0:
            report.setdefault("warnings", []).append(f"同类补位失败：{tail(output, 200)}")
            print(f"[同类补位] 失败：{tail(output, 200)}", flush=True)
        else:
            print(f"[同类补位] {tail(output, 200)}", flush=True)

    if not args.dry_run and not args.no_sync:
        code, output = run_script("sync_public.py", timeout=120)
        if code != 0:
            report["errors"].append(f"sync_public 退出码 {code}：{tail(output, 300)}")
            report["needPublish"] = True
            write_status(report, "ssq" if args.ssq_only else "3d")
            print(f"[同步失败] {tail(output, 300)}", flush=True)
        else:
            print(f"[同步] {tail(output, 300)}", flush=True)

    # 免发版通道：快照推云端，网页端读库即最新（不需要会话里点部署）。
    # 放在 sync_public 之后，保证静态目录与云端快照内容一致；失败只告警。
    if not args.dry_run and not args.no_sync:
        code, output = run_script("push_live_snapshot.py", args=["--quiet"], timeout=180)
        if code != 0:
            report.setdefault("warnings", []).append(f"push_live_snapshot 退出码 {code}：{tail(output, 200)}")
            print(f"[快照] 推送失败（不影响本机与静态站）：{tail(output, 200)}", flush=True)
        else:
            print(f"[快照] {tail(output, 200)}", flush=True)
            # 同步时效（2026-11-13 用户要求 30 分钟内输出）：从「本机数据落盘」
            # 到「云端写入完成」的秒数，写进状态供 watchdog 与网页核对。
            try:
                written = dt.datetime.fromtimestamp(
                    DOCUMENTS_PATH.stat().st_mtime).astimezone()
                now_stamp = now()
                digest = hashlib.sha256(DOCUMENTS_PATH.read_bytes()).hexdigest()
                latency = {
                    "localWriteAt": written.isoformat(timespec="seconds"),
                    "pushedAt": now_stamp.isoformat(timespec="seconds"),
                    "seconds": round((now_stamp - written).total_seconds(), 1),
                    "checksum": digest,
                }
                report["syncLatency"] = latency
                # 与看门狗的记录合并写回，保持同一份 schema：
                # 直接覆盖会让 checkedAt / pendingMinutes / action / history 全部消失，
                # 运维照手册去查就成了「字段不存在」。
                record = load_json(SYNC_LATENCY_PATH, {}) or {}
                history = [item for item in (record.get("history") or [])
                           if isinstance(item, dict)]
                record.update({
                    **latency,
                    "checkedAt": now_stamp.isoformat(timespec="seconds"),
                    "localChecksum": digest[:12],
                    "cloudChecksum": digest[:12],
                    "inSync": True,
                    "pendingMinutes": 0.0,
                    "action": "pushed",
                    "pushAfterMinutes": SYNC_PUSH_AFTER_MINUTES,
                    "overdueMinutes": SYNC_OVERDUE_MINUTES,
                })
                record["history"] = history[-20:]
                save_json(SYNC_LATENCY_PATH, record)
            except (OSError, ValueError) as error:
                report.setdefault("warnings", []).append(f"同步时效记录失败：{error}")

    print("\n=== 决策摘要 ===")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


def missing_columns(issue: str | None) -> dict[str, list[str]]:
    """从 latest.json 的 unmatched 汇总「哪一页哪几列还没取到」。
    2026-11-13 整改：完整度只有一个总数，看不出是哪页哪列；
    30 页大丰 4/11 被 259/322 的总体 80% 掩盖了整整一上午。"""
    payload = load_json(PREDICTION_PATH, {}) or {}
    if not issue or str(payload.get("issue")) != str(issue):
        return {}
    out = {}
    for doc_id, doc in (payload.get("documents") or {}).items():
        cols = [str(c) for c in (doc.get("unmatched") or []) if c]
        if cols:
            out[doc_id] = cols
    return out


def carry_sync_state(previous: dict, payload: dict, pushed: bool) -> None:
    """把看门狗写入的同步告警搬进本轮状态（2026-11-13 补漏）。

    看门狗在流水线最前面跑，紧接着 auto_update 会重建 update-status.json；
    不显式搬运的话，mark_overdue 写的 syncOverdue 几分钟内就被静默抹掉，
    30 分钟 SLA 告警等于没有。本轮推送成功（pushed=True）视为已恢复。
    """
    if pushed:
        payload["syncOverdue"] = False
        payload["pendingMinutes"] = 0
        return
    if not previous.get("syncOverdue"):
        return
    payload["syncOverdue"] = True
    payload["pendingMinutes"] = previous.get("pendingMinutes")
    for key in ("syncLocalChecksum", "syncCloudChecksum"):
        if previous.get(key):
            payload[key] = previous[key]
    message = next(
        (str(item) for item in (previous.get("errors") or [])
         if "待在云端上线" in str(item)), "")
    if message and message not in payload.get("errors", []):
        payload["errors"] = ([message] + list(payload.get("errors") or []))[:5]
    if payload.get("status") == "success":
        # 有告警就不该自称 success，胶囊显示「待发布」更贴近事实
        payload["status"] = "pending"


def write_status(report: dict, mode: str) -> None:
    """记录最近一次更新结果，供网页展示（data/daily/update-status.json）。

    mode = "ssq"（双色球链路）/ "3d"（3D 全链路）。
    状态口径：无错误 → success；有错误但有进展（抓到数据或已有填充）→ partial；
    有错误且毫无进展 → failed。保留最近 20 次，便于复盘。
    """
    errors = report.get("errors") or []
    # 体检告警进状态：STALE / UNMAPPED 不会自愈（映射失效、结构性缺配），
    # 必须在页面上可见，不能只留在日志里；LATE 当轮已补抓，不算遗留告警。
    audit = report.get("cellAudit") or {}
    audit_risks = [cell for cell in (audit.get("cells") or [])
                   if cell.get("state") in ("STALE", "UNMAPPED")]
    if audit_risks:
        preview = "；".join(
            f"{(cell.get('doc') or '?').rsplit('/', 1)[-1].replace('.docx', '')}"
            f" {cell.get('column')}({cell.get('state')})"
            for cell in audit_risks[:4])
        more = f" 等 {len(audit_risks)} 格" if len(audit_risks) > 4 else ""
        errors = list(errors) + [f"体检告警：{preview}{more}——映射失效或缺配置，需修映射"]
    fill_payload = report.get("fillAfter") or report.get("fillBefore") or {}
    fill_need = int(fill_payload.get("need") or 0)
    fill_filled = int(fill_payload.get("filled") or 0)
    pending_cells = max(0, fill_need - fill_filled)
    if fill_need and fill_filled / fill_need < MIN_FILL_RATIO:
        # 2026-11-13 整改：完整度不达标必须在日志里喊出来。
        # 此前 303 期只有 80%、30 页大丰 4/11，全程静默，靠人工发现。
        gaps = missing_columns(report.get("predictionIssue"))
        detail = "；".join(
            f"{doc_id} 缺 {'、'.join(cols[:6])}{'…' if len(cols) > 6 else ''}"
            for doc_id, cols in list(gaps.items())[:6]
        )
        print(
            f"[告警] 当期完整度 {fill_filled}/{fill_need}"
            f"（{fill_filled / fill_need:.0%}）低于 {MIN_FILL_RATIO:.0%}，"
            f"缺 {pending_cells} 格。明细：{detail or '（无 unmatched 记录）'}",
            flush=True,
        )
    progressed = bool(
        report.get("fetched") or report.get("drawChanged")
        or report.get("ssqChanged") or report.get("ssqHistoryChanged")
        or report.get("bakedCells") or report.get("bakedMarks")
        or (report.get("rowsWindow") or {}).get("changed")
    )
    if not errors:
        status = "success"
    elif progressed:
        status = "partial"
    else:
        status = "failed"
    path = ROOT / "data" / "daily" / "update-status.json"
    previous = load_json(path, {}) or {}
    # 2026-11-16 口径修正：页面读的是云库快照，「已发布」只能以云库指纹为准。
    # 旧写法拿 publish_verify 写的公网站点指纹比对，站点文件要人工发版才更新，
    # 于是云库明明最新，胶囊也从 19:41 一直挂到 23:42 报「待发布」——纯误报。
    cloud_mark = (load_json(ROOT / "data" / "daily" / "cloud-fingerprint.json", {}) or {})
    confirmed = str(cloud_mark.get("documents") or "")
    if not confirmed:
        confirmed = previous.get("publishedChecksum") or previous.get("checksum") or ""
    try:
        local_sha = hashlib.sha256(DOCUMENTS_PATH.read_bytes()).hexdigest()
    except OSError:
        local_sha = ""
    # 2026-11-12 修复：以前每轮重建 payload，会把 publish_verify.py 写入的
    # publishedAt / verifiedAt / checksum 抹掉；本机数据变了却仍写 needPublish=false，
    # 造成「本机已更新、线上落后、兜底任务误判已发布」（302 期事故）。
    # 现在：公网已确认指纹 != 本机指纹 ⇒ 一律待发布，状态不再自称 success。
    unpublished = bool(local_sha) and confirmed != local_sha
    need_publish = bool(report.get("needPublish")) or unpublished
    if unpublished and not errors:
        status = "pending"
    stamp = now().isoformat(timespec="seconds")
    payload = {
        "timezone": "Asia/Shanghai",
        "mode": mode,
        "status": status,
        "updatedAt": stamp,
        "drawIssue": (report.get("draw") or {}).get("issue"),
        "ssqIssue": (report.get("ssq") or {}).get("issue"),
        "predictionIssue": report.get("predictionIssue"),
        "fill": fill_payload,
        "fillRatio": round(fill_filled / fill_need, 3) if fill_need else None,
        "pendingCells": pending_cells,
        "missingDocs": fill_payload.get("emptyDocs") or [],
        "missingColumns": missing_columns(report.get("predictionIssue")),
        "rateLimited": bool(report.get("rateLimited")),
        "fetched": bool(report.get("fetched")),
        "needPublish": need_publish,
        "localChecksum": local_sha,
        "publishedChecksum": confirmed,
        "pendingSince": (previous.get("pendingSince") or stamp) if unpublished else "",
        "skipReason": report.get("skipReason") or "",
        "cellAudit": report.get("cellAudit"),
        "errors": [str(item)[:200] for item in errors[:5]],
    }
    if report.get("publishTracker"):
        # 发布时间跟踪（区块化）：状态面板可见「激活/静默(done/offwindow)」与任务完成度
        payload["publishTracker"] = {
            "mode": report["publishTracker"].get("mode"),
            "kind": report["publishTracker"].get("kind"),
            "reason": report["publishTracker"].get("reason"),
            "tasksDone": all((t or {}).get("complete")
                             for t in (report["publishTracker"].get("tasks") or [])),
            "tasks": len(report["publishTracker"].get("tasks") or []),
        }
    carry_sync_state(previous, payload, pushed=bool(report.get("syncLatency")))
    if report.get("inspection"):
        # 巡检履历：网页状态胶囊可显示「今日巡检已做/待补」，运维也能复盘
        payload["inspection"] = {
            "ssq": (report["inspection"] or {}).get("ssq"),
            "threeD": (report["inspection"] or {}).get("threeD"),
            "gaps": len((report["inspection"] or {}).get("gaps") or []),
            "targets": (report["inspection"] or {}).get("targets") or [],
        }
    if report.get("coverage"):
        # 15:00 收口：页面要能一眼看到「今天齐没齐」，不用等用户自己去数格子
        cov = report["coverage"]
        payload["coverage"] = {
            "issue": cov.get("issue"),
            "deadline": cov.get("deadline"),
            "need": cov.get("need"),
            "filled": cov.get("filled"),
            "ok": cov.get("ok"),
            "missingCells": cov.get("missingCells"),
            "finalized": cov.get("finalized"),
            "generatedAt": cov.get("generatedAt"),
            "gaps": [
                {"doc": item.get("doc"),
                 "count": len(item.get("missing") or []),
                 "sites": item.get("sites") or []}
                for item in (cov.get("gaps") or [])[:6]
            ],
        }
    if report.get("ssqCoverage"):
        # 双色球 11:30 收口：页面能直接看到「133 期 195/196，苦瓜待发」
        cov = report["ssqCoverage"]
        payload["ssqCoverage"] = {
            "issue": cov.get("issue"),
            "need": cov.get("need"),
            "filled": cov.get("filled"),
            "ok": cov.get("ok"),
            "missingCells": cov.get("missingCells"),
            "finalized": cov.get("finalized"),
            "finalizedAt": cov.get("finalizedAt"),
            "generatedAt": cov.get("generatedAt"),
            "pages": [
                {"page": item.get("page"), "doc": item.get("doc"),
                 "count": len(item.get("missing") or []),
                 "missing": (item.get("missing") or [])[:6],
                 "awaitingArticle": (item.get("awaitingArticle") or [])[:6]}
                for item in (cov.get("pages") or [])[:6]
            ],
        }
    if report.get("syncLatency"):
        payload["syncLatency"] = report["syncLatency"]
    for key in ("publishedAt", "verifiedAt", "checksum", "lastGoodPublishedAt", "drawLink"):
        if previous.get(key):
            payload[key] = previous[key]
    history = list(previous.get("history") or [])
    # 修复循环引用（2026-11-10）：历史条目存不含 history 键的浅拷贝，
    # 否则 payload -> history -> payload 形成环，json.dumps 直接报错。
    history.append({k: v for k, v in payload.items() if k != "history"})
    payload["history"] = history[-20:]
    save_json(path, payload)


def refresh_ssq_from_history(report: dict, history_before: dict | None = None) -> bool:
    """拉一次双色球历史开奖，并把 S1–S8、杀号作者 A/B 批增量落库。

    返回「历史是否变化」。抽成函数是为了让开奖守望在**看到号码的那一刻**就能调用，
    不必等流水线走到 1c 段——否则 21:21 拿到号码，131 期那一行要 20 多分钟后才进表。
    """
    history_path = SSQ_HISTORY_PATH
    before = history_before if history_before is not None else (load_json(history_path, {}) or {})
    code, output = run_script("fetch_ssq_history.py", timeout=120)
    if code != 0:
        report.setdefault("errors", []).append(
            f"fetch_ssq_history 退出码 {code}：{tail(output, 200)}")
    after = load_json(history_path, {}) or {}
    changed = (after.get("latestIssue") != before.get("latestIssue")
               or after.get("count") != before.get("count"))
    if not changed:
        return False
    import_code, import_output = run_script("import_ssq_s1.py", ["--apply"], timeout=120)
    if import_code != 0:
        report["errors"].append(
            f"import_ssq_s1 退出码 {import_code}：{tail(import_output, 200)}")
    else:
        print(f"[S1] {tail(import_output, 300)}", flush=True)
    # S2 分组计数 / S3 跨度预测 / S4 分区 / S5 间隔断 / S6 余数 / S7 重复码位置 /
    # S8 杀号公式 / 杀号作者表（含排名重算）：同一份历史开奖派生，一起增量落库
    for script, label in (
        ("import_ssq_s2_s3.py", "S2/S3"),
        ("import_ssq_s4_s5.py", "S4/S5"),
        ("import_ssq_s6_s7.py", "S6/S7"),
        ("import_ssq_s8.py", "S8"),
        ("import_ssq_kill_authors.py", "杀号作者"),
        # 2026-11-15：B 批（43/51/52 页）此前只在抓到新稿时才重导，
        # 开奖后 ✓✕ 不刷新；补进来与 A 批同节奏。
        ("import_ssq_kill_authors_b.py", "杀号作者B"),
    ):
        derived_code, derived_output = run_script(script, ["--apply"], timeout=120)
        if derived_code != 0:
            report["errors"].append(
                f"{script} 退出码 {derived_code}：{tail(derived_output, 200)}")
        else:
            print(f"[{label}] {tail(derived_output, 300)}", flush=True)
    return True


# 开奖后必须立即重跑的双色球本地判定（全部离线计算，单个 1–2 秒）。
# 顺序有依赖：S2/S3 用 S1 的开奖历史；杀号作者按判定结果重排名次，放在最后。
# 2026-11-17：此前开奖联动只跑 judge_stat_columns，S10/SL/SHD 的判定要等下一轮
# 抓取才更新，出现「开奖后 39 页之后判定没启动」。
SSQ_LOCAL_JUDGE = (
    ("import_ssq_s1.py", "S1"),
    ("import_ssq_s2_s3.py", "S2/S3"),
    ("import_ssq_s4_s5.py", "S4/S5"),
    ("import_ssq_s6_s7.py", "S6/S7"),
    ("import_ssq_s8.py", "S8"),
    # 2026-12-23：第46页 S8-3 改为反向拟合定胆公式，唯一滚动入口（import_ssq_s8 不再重建）
    ("ssq_p46_dan_advance.py", "S8-3定胆逐期同步"),
    ("import_ssq_s9.py", "S9"),      # 2026-11-19：S9 三页 30 格一直没人判定（漏在清单外）
    ("import_ssq_s10.py", "S10"),
    ("import_ssq_kill_authors.py", "杀号作者"),
    ("import_ssq_kill_authors_b.py", "杀号作者B"),
    ("import_ssq_blue_authors.py", "SL 杀蓝"),
    ("import_ssq_red_dan_authors.py", "SHD 红球定胆"),
    ("shd_group_predictor.py", "SHD 红胆分组（按 id 相邻）"),
    ("fetch_ssq_kill_red.py", "S11 杀三/四/五红（cmw163 文章源）"),
    ("fetch_ssq_kill_red_97654.py", "S12 杀三/四/五红（97654 天中网）"),
    # 2026-12-19：S8-3优化（第51页）定胆公式逐期推进。此前是写死行号的一次性
    # 补丁（build_page 到140 / advance 到141），从未进流水线，开奖到145页仍停141。
    # 加入清单后每期开奖按页面12条公式自动回填+顺延预测；脚本幂等（已最新返回0）。
    ("ssq_dan_sync.py", "S8-3优化定胆逐期同步"),
)


def early_draw_link(report: dict, state: dict, ssq_only: bool = False) -> dict | None:
    """开奖后立刻判定并推云端：3D / 双色球各自独立判断，任一变化都立即出结果。

    2026-11-13：21:09 起跑的全量抓取要 27 分钟，开奖判定被排在它后面，21:15 的开奖
    要 21:49 才可见 → 判定抽到长抓取之前，先算先推。
    2026-11-14：双色球只有「算」没有「推」——1c 段把 S1/派生表算完，但云推送锁在 3D
    分支里；双色球开奖后若这轮起了长抓取，结果要等流水线收尾才可见。故两彩种分开判，
    并且无论谁变，都在长抓取之前推一次快照。
    """
    early_draw = str((report.get("draw") or {}).get("issue") or "")
    changed_3d = (not ssq_only and bool(early_draw)
                  and early_draw != state.get("lastDrawIssue"))
    changed_ssq = bool(report.get("ssqChanged") or report.get("ssqHistoryChanged"))
    if not (changed_3d or changed_ssq):
        return None

    linked = []
    if changed_3d:
        code, output = run_script("bake_prediction_history.py", ["--apply"], timeout=300)
        if code != 0:
            report.setdefault("errors", []).append(
                f"提前联动 bake 退出码 {code}：{tail(output, 200)}")
        else:
            linked.append("3D 烤入+判定")
            print(f"[提前联动-3D] {tail(output, 200)}", flush=True)
        run_script("ensure_3d_rows.py", timeout=120)
        shape_code, _shape_output = run_script(
            "apply_shape_marks.py", ["--apply"], timeout=120)
        if shape_code == 0:
            linked.append("形态勾")
    if changed_ssq:
        # 2026-11-17 事故：这里原来只跑 judge_stat_columns（补统计列符号）。
        # 132 期开奖后 S10（47/48 页）只补了 1 格、SL 杀蓝与 SHD 红球定胆
        # （53–59 页）整页零判定——因为它们的判定全在各自的 import_* 脚本里，
        # 而开奖联动没有调用。用户看到的就是「39 页之后判定没启动」，
        # 要等下一轮抓取（几十分钟到几小时）才补上。
        # 现在开奖即跑全套本地判定（都不联网，单个 1–2 秒），最后再补统计列。
        for script, label in SSQ_LOCAL_JUDGE:
            code, output = run_script(script, ["--apply"], timeout=180)
            if code == 0:
                linked.append(label)
            else:
                report.setdefault("errors", []).append(
                    f"开奖联动 {label} 退出码 {code}：{tail(output, 160)}")
        stat_code, stat_output = run_script(
            "judge_stat_columns.py", ["--apply"], timeout=180)
        if stat_code == 0:
            linked.append("双色球统计符号")
            print(f"[提前联动-双色球] {tail(stat_output, 200)}", flush=True)
        else:
            report.setdefault("errors", []).append(
                f"提前联动统计符号退出码 {stat_code}：{tail(stat_output, 200)}")
        # 判定覆盖自检：有号码没符号就是漏判，必须留痕（下轮仍会重跑判定，幂等）
        check_code, check_output = run_script("audit_ssq_judge.py", [], timeout=90)
        if check_code != 0:
            report.setdefault("errors", []).append(
                f"双色球判定漏判：{tail(check_output, 220)}")
            print(f"[提前联动-双色球] 判定自检未通过：{tail(check_output, 220)}", flush=True)
        else:
            linked.append("判定覆盖自检")

    snap_code, snap_output = run_script("push_live_snapshot.py", ["--quiet"], timeout=180)
    if snap_code == 0:
        linked.append("云端快照")
        print(f"[提前联动] 3D={early_draw if changed_3d else '无变化'} "
              f"双色球={(report.get('ssq') or {}).get('issue') if changed_ssq else '无变化'}"
              f" 已判定并推送：{tail(snap_output, 160)}", flush=True)
    else:
        report.setdefault("warnings", []).append(
            f"提前联动推送失败：{tail(snap_output, 160)}")
    return {
        "3d": early_draw if changed_3d else None,
        "ssq": (report.get("ssq") or {}).get("issue") if changed_ssq else None,
        "done": linked,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="智能更新开奖号与预测数据")
    parser.add_argument("--force", action="store_true", help="强制重抓预测")
    parser.add_argument("--pages", type=int, default=0, help="列表页扫描页数（0=按窗口自动）")
    parser.add_argument("--dry-run", action="store_true", help="只判断不抓取")
    parser.add_argument("--no-sync", action="store_true", help="不同步发布目录")
    parser.add_argument("--ssq-only", action="store_true",
                        help="只跑双色球链路（开奖/历史/S9/S10/杀号作者），不抓 3D")
    args = parser.parse_args()

    if not acquire_run_lock():
        print("[锁] 已有 auto_update 实例在运行（.auto-update.lock 未过期），本轮跳过")
        return 0
    try:
        return run(args)
    finally:
        release_run_lock()


if __name__ == "__main__":
    sys.exit(main())
