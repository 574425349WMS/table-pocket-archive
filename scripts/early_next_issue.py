#!/usr/bin/env python3
"""V58 晚间次期首抓快通道（2026-12-27 22:56 第 348 期未出现事故整改）。

根因：auto_update 的 1d–1k 双色球长采集耗时 20–30 分钟，3D 次期预测抓取
排在第 2 段；22:40 启动的定时轮直到 23:02 才抓 348，而 22:32 轮又撞在
22:13:49 触发的 HTTP 468 三十分钟冷却里，用户 22:56 页面仍停在 347。

本脚本挂在 sync_pipeline.sh 中 auto_update 之前（锁已检查、auto_update 尚未启动）：
仅在晚间 21:25–23:35、次期预测尚未落表、距上次抓取 >= 8 分钟时，先跑一次
限量 3 页的 3D 抓取，并跑齐陈华权威闸门 → bake → 即时推云，让页面在 3–5
分钟内看到新期号。同日同期只跑一次；失败不动生产数据、不推云，交回
auto_update 正常链路。退出码恒 0，绝不阻断主流水线。
"""
import json
import re
import subprocess
import sys
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
PREDICTION = DATA / "predictions" / "latest.json"
STATE = DATA / ".auto-update-state.json"
DAILY = DATA / "daily" / "latest.json"
LEDGER = DATA / ".early-next-issue.json"

EVENING_START = (21, 25)
EVENING_END = (23, 35)
GRACE_MINUTES = 8      # 距上次抓取的最小间隔，防止反复打站
COOLDOWN_MINUTES = 30  # 468 冷却总时长（与 auto_update 一致）
PAGES = 3


def now():
    return datetime.now().astimezone()


def load_json(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return default if default is not None else {}


def save_json(path, obj):
    Path(path).write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def minutes_since(iso):
    if not iso:
        return 999999
    try:
        ts = datetime.fromisoformat(str(iso))
        if ts.tzinfo is None:
            ts = ts.astimezone()
        return max(0.0, (now() - ts).total_seconds() / 60.0)
    except Exception:
        return 999999


def expected_next_issue():
    """从最新开奖号期号推三位次期预测号，不依赖页码或人工配置。"""
    for path in (DAILY, DATA / "daily" / "3d.json", DATA / "daily" / "3d-test-numbers.json"):
        data = load_json(path)
        if not data:
            continue
        issues = []
        if isinstance(data, dict):
            for key in ("draws", "records", "history", "items"):
                val = data.get(key)
                if isinstance(val, list):
                    for item in val:
                        if isinstance(item, dict) and item.get("issue"):
                            issues.append(str(item["issue"]))
            if data.get("issue"):
                issues.append(str(data["issue"]))
        elif isinstance(data, list):
            for item in data:
                if isinstance(item, dict) and item.get("issue"):
                    issues.append(str(item["issue"]))
        tails = [re.sub(r"\D", "", s)[-3:] for s in issues if re.sub(r"\D", "", s)]
        if tails:
            latest = max(tails, key=lambda s: int(s))
            return f"{int(latest) + 1:03d}"
    return ""


def run_step(script, args, timeout=900):
    cmd = [sys.executable, str(ROOT / "scripts" / script)] + list(args)
    try:
        proc = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=timeout)
        return proc.returncode, (proc.stdout or "") + (proc.stderr or "")
    except subprocess.TimeoutExpired:
        return 124, "超时"


def main():
    t = now()
    if not (EVENING_START <= (t.hour, t.minute) <= EVENING_END):
        return 0
    pred = load_json(PREDICTION)
    have = str(pred.get("issue") or "")
    expected = expected_next_issue()
    if not expected or have == expected:
        return 0

    ledger = load_json(LEDGER)
    if str(ledger.get("date")) == t.strftime("%Y-%m-%d") and str(ledger.get("issue")) == expected:
        return 0

    state = load_json(STATE)
    rate_gap = minutes_since(state.get("lastRateLimitedAt"))
    fetch_gap = minutes_since(state.get("lastPredictAt"))
    if fetch_gap < GRACE_MINUTES:
        return 0
    # 468 冷却内不反复打站：只有冷却已过或「冷却满 8 分钟且本窗口未豁免」才放行
    if rate_gap < COOLDOWN_MINUTES and (
        rate_gap < GRACE_MINUTES or state.get("cooldownGraceAt") == state.get("lastRateLimitedAt")
    ):
        print(f"[次期首抓] 468 冷却内（{rate_gap:.0f} 分钟），让位主链", flush=True)
        return 0

    state["cooldownGraceAt"] = state.get("lastRateLimitedAt")
    print(f"[次期首抓] 表内 {have}，应为 {expected}；先于双色球长链限量抓 {PAGES} 页", flush=True)
    code, out = run_step("fetch_predictions.py", ["--pages", str(PAGES), "--no-prev"], timeout=900)
    if "468" in out:
        state["lastRateLimitedAt"] = t.isoformat(timespec="seconds")
        state["lastNetworkFailAt"] = t.isoformat(timespec="seconds")
        save_json(STATE, state)
        print("[次期首抓] 触发 468，记冷却并交回主链（不推云）", flush=True)
        return 0
    if code != 0:
        print(f"[次期首抓] 抓取退出码 {code}，交回主链（不推云）", flush=True)
        return 0

    pred2 = load_json(PREDICTION)
    if str(pred2.get("issue") or "") != expected:
        print(f"[次期首抓] 抓取后仍为 {pred2.get('issue')}，交回主链", flush=True)
        return 0

    state["lastPredictAt"] = t.isoformat(timespec="seconds")
    save_json(STATE, state)

    # 与 2.4 段同口径：先过陈华权威闸门，再 bake、即时推云；任一步失败不推云
    for script, args, timeout in (
        ("chenhua_rebuild.py", ["--from-latest", "--apply"], 60),
        ("guard_chenhua_authority.py", ["--check"], 60),
        ("bake_prediction_history.py", ["--apply"], 300),
        ("push_live_snapshot.py", ["--quiet"], 180),
    ):
        rc, output = run_step(script, args, timeout=timeout)
        if rc != 0:
            print(f"[次期首抓] {script} 退出码 {rc}，停止快通道，交回主链："
                  f"{output.strip()[-240:]}", flush=True)
            return 0
        print(f"[次期首抓] {script} 完成", flush=True)

    save_json(LEDGER, {"date": t.strftime("%Y-%m-%d"), "issue": expected,
                       "at": t.isoformat(timespec="seconds")})
    print(f"[次期首抓] {expected} 期已落表并推云", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
