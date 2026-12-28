#!/usr/bin/env python3
"""把「整表快照」推到云端数据库，网页端直接读库 —— 数据更新不再经过发版。

为什么要有这一步（2026-11-13 定案）：

  原来的链路是「本机算完 → sync_public.py 拷到发布目录 → 会话里点部署」。
  最后一步只能由 WorkBuddy 会话发起，所以每期开奖后都要人提醒一次才会更新线上；
  本机算得再准，线上也慢一拍。

  云端库（本应用已开通的 genie-baas）与站点同源，网页端可以直接读；
  维护端用可发布密钥就能写。于是「发布」这件事被拆掉了：
  本机算完就把快照写进 live_snapshot 表，网页端下次打开/下次轮询就是最新。

三份快照：
  documents  data/documents.json（唯一事实源，约 3MB）
  draws      latest / index / ssq-latest / ssq-history / ssq-s9 / ssq-experts /
             predictions（3D 预测 feed）/ version（结构指纹）/ authorStreak /
             authorRetired（作者连错名单）—— 前端读的每份数据文件都必须在这里，
             缺一份那份数据就会永远停在上次发版时刻
  status     data/daily/update-status.json（状态胶囊）

用法：
    python3 scripts/push_live_snapshot.py              # 只推有变化的
    python3 scripts/push_live_snapshot.py --dry-run    # 只看会推什么
    python3 scripts/push_live_snapshot.py --only documents
    python3 scripts/push_live_snapshot.py --force      # 忽略 checksum，强制覆盖

失败不致命：云端写不进去时只告警，本机与静态站点仍然可用（网页端读不到快照会退回静态文件）。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "data" / "documents.json"
DAILY = ROOT / "data" / "daily"

# 与 app.js 的 CLOUD_PUBLIC_CONFIG 保持一致：这是可发布（public）密钥，本来就随页面公开。
REST = "https://table-pocket.app.workbuddy.host/.cloud/database/rest"
KEY = "wbpk_nof8jvZtoh8P9QLi5jiniu_DlKL2PLbQ87l0IZv7gie5UofXHC8lfnr"
TABLE = "live_snapshot"
TIMEOUT = 60

DRAW_FILES = (
    ("latest", DAILY / "latest.json"),
    ("index", DAILY / "index.json"),
    ("ssqLatest", DAILY / "ssq-latest.json"),
    ("ssqHistory", DAILY / "ssq-history.json"),
    # 2026-12-01 试机号 + 组三判定（前端顶部小字与第27页判定列读取）
    ("testNumbers", DAILY / "3d-test-numbers.json"),
    ("group3", DAILY / "3d-group3.json"),
    # 2026-11-13 补齐：下面四份前端也会读，缺了就会在读不到快照时退回静态旧文件
    ("s9", DAILY / "ssq-s9.json"),
    ("experts", DAILY / "ssq-experts.json"),
    ("predictions", ROOT / "data" / "predictions" / "latest.json"),
    ("version", ROOT / "data" / "version.json"),
    # 作者连错黄/红字与清退名单（2026-11-29 定案），前端按编号同步上色
    ("authorStreak", ROOT / "data" / "author-streak.json"),
    ("authorRetired", ROOT / "data" / "author-retired.json"),
)


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def request(method: str, path: str, body: dict | None = None, extra: dict | None = None):
    headers = {"x-wb-webapp-access-key": KEY}
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if extra:
        headers.update(extra)
    req = urllib.request.Request(REST + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=TIMEOUT) as response:
        raw = response.read()
    return json.loads(raw) if raw.strip() else None


def remote_checksums() -> dict[str, str]:
    rows = request("GET", f"/{TABLE}?select=name,checksum") or []
    return {row["name"]: row.get("checksum") or "" for row in rows}


def push(name: str, checksum: str, payload, version: str, source: str) -> None:
    request(
        "POST",
        f"/{TABLE}?on_conflict=name",
        {
            "name": name,
            "checksum": checksum,
            "version": version,
            "source": source,
            "payload": payload,
            "updated_at": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
        },
        {"Prefer": "resolution=merge-duplicates,return=minimal"},
    )


def build_documents() -> tuple[str, object]:
    """documents 快照（2026-12-03 静态化改造）。

    根因：documents.json 约 4MB，每 15 分钟整包读写是数据库资源点 99.8% 的大头；
    高级版单应用 50000 点/月，22 天就烧穿触发 402（DATABASE_RESOURCE_ISOLATED）。

    改造后云库 documents 行只留「指针」：checksum 仍是 documents.json 的真实 sha256
    （状态口径/探针/指纹失效全部不变），payload 只有几百字节的元信息。前端读到
    非数组 payload 就走静态 data/documents.json（带 sharecode），号码本体不再进云库。

    闸门：只有线上静态文件已升级到支持指针的前端版本（pageVersion >= 181）才切指针。
    否则云库先恢复、线上还是旧前端时，旧前端拿到非数组 payload 会当空数据 → 整站空白。
    闸门读 data/daily/static-documents-ready.json（发版核验通过后写入），未就绪继续整包。
    """
    raw = DOCS.read_bytes()
    checksum = sha(raw)
    if not static_documents_ready():
        return checksum, json.loads(raw.decode("utf-8"))
    version = read_json(ROOT / "data" / "version.json") if (ROOT / "data" / "version.json").exists() else {}
    payload = {
        "format": "static-pointer",
        "checksum": checksum,
        "pages": int(version.get("pages") or 0),
        "issue": str(version.get("issue") or ""),
        "pageVersion": version.get("pageVersion"),
        "path": "./data/documents.json",
    }
    return checksum, payload


READY_FLAG = DAILY / "static-documents-ready.json"


def static_documents_ready() -> bool:
    """静态化闸门：线上前端已支持指针 + 静态 documents 已核验，才可切轻量指针。

    由发布流程在部署核验通过后写 READY_FLAG；缺文件/未就绪一律返回 False，
    保持整包 payload，避免「云库先恢复、线上旧前端读指针变空白」的事故。
    """
    try:
        flag = read_json(READY_FLAG)
        return bool(flag.get("ready")) and int(flag.get("pageVersion") or 0) >= 181
    except (OSError, ValueError, TypeError):
        return False


def build_draws() -> tuple[str, dict]:
    digest = hashlib.sha256()
    payload: dict[str, object] = {}
    for key, path in DRAW_FILES:
        if not path.exists():
            continue
        raw = path.read_bytes()
        digest.update(key.encode())
        digest.update(raw)
        payload[key] = json.loads(raw.decode("utf-8"))
    return digest.hexdigest(), payload


def build_status() -> tuple[str, object] | None:
    path = DAILY / "update-status.json"
    if not path.exists():
        return None
    raw = path.read_bytes()
    return sha(raw), json.loads(raw.decode("utf-8"))


FINGERPRINT_PATH = DAILY / "cloud-fingerprint.json"


def record_cloud_fingerprint(documents_checksum: str) -> None:
    """记下「云端此刻的 documents 指纹」，给状态文件当「已发布」的唯一依据。

    页面读的是云库快照，不是公网站点文件；两者混用会让状态长期谎报待发布。
    """
    if not documents_checksum:
        return
    stamp = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    FINGERPRINT_PATH.write_text(
        json.dumps({"documents": documents_checksum, "at": stamp},
                   ensure_ascii=False, indent=1) + "\n",
        encoding="utf-8")
    try:                                   # 同一份也给看门狗与状态文件复用
        status_path = DAILY / "update-status.json"
        status = json.loads(status_path.read_text(encoding="utf-8"))
        if status.get("publishedChecksum") != documents_checksum:
            status["publishedChecksum"] = documents_checksum
            status_path.write_text(
                json.dumps(status, ensure_ascii=False, indent=1) + "\n",
                encoding="utf-8")
    except (OSError, ValueError):
        pass


def version_of() -> str:
    try:
        return str(read_json(ROOT / "data" / "version.json").get("contentVersion") or "")[:12]
    except (OSError, ValueError):
        return ""


def mark_published(checksum: str) -> bool:
    """快照写进云端之后，把 update-status 的「已发布」口径对齐到云端。

    以前 publishedChecksum 指的是「站点部署工具推上去的那一版」，而部署要人催，
    于是状态长期停在 pending。现在网页端读的是云端快照，快照到了就是数据到了，
    所以这里把 publishedChecksum 记成本机指纹 —— 状态胶囊不再谎报「待发布」。
    """
    path = DAILY / "update-status.json"
    if not path.exists():
        return False
    status = read_json(path)
    if status.get("publishedChecksum") == checksum and not status.get("needPublish"):
        return False
    stamp = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    status["publishedChecksum"] = checksum
    status["publishedAt"] = stamp
    status["verifiedAt"] = stamp
    status["needPublish"] = False
    status["status"] = "success"
    status["publishedVia"] = "cloud-snapshot"
    path.write_text(json.dumps(status, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="推送云端快照（数据更新的免发版通道）")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--only", choices=("documents", "draws", "status"))
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()

    builders = {"documents": build_documents, "draws": build_draws, "status": build_status}
    names = [args.only] if args.only else ["documents", "draws", "status"]
    # status 放在最后单独处理：documents 推成功后要先把「已发布」口径改成云端，再推状态
    order = [name for name in names if name != "status"] + (["status"] if "status" in names else [])

    try:
        known = remote_checksums()
    except (urllib.error.URLError, urllib.error.HTTPError, ValueError, OSError) as error:
        print(f"[快照] 云端不可用，跳过推送：{error}", file=sys.stderr)
        return 0
    # 2026-11-16：把「云端此刻的 documents 指纹」落在本地，供 auto_update 判状态用。
    # 用户看到的页面读的就是云库快照，所以「已发布」只能以云库为准；
    # 以前拿公网静态文件的旧指纹比对，云库明明最新也会报「待发布」。
    if not args.dry_run:
        try:
            record_cloud_fingerprint(str(known.get("documents") or ""))
        except OSError:
            pass

    pushed, skipped = [], []
    docs_checksum = None
    for name in order:
        try:
            built = builders[name]()
        except (OSError, ValueError) as error:
            print(f"[快照] {name} 读取失败：{error}", file=sys.stderr)
            continue
        if not built:
            continue
        checksum, payload = built
        if name == "documents":
            docs_checksum = checksum
        if name == "status" and not args.dry_run and docs_checksum:
            # 快照已到云端 = 数据已上线：先把状态口径改成已发布，再写 status 这份快照
            if mark_published(docs_checksum):
                checksum, payload = build_status() or (checksum, payload)
        if not args.force and known.get(name) == checksum:
            skipped.append(name)
            continue
        if args.dry_run:
            size = len(json.dumps(payload, ensure_ascii=False).encode("utf-8"))
            pushed.append(f"{name}({size / 1024:.0f}KB, {checksum[:12]})")
            continue
        try:
            push(name, checksum, payload, version_of(), "mac-pipeline")
        except (urllib.error.URLError, urllib.error.HTTPError, ValueError, OSError) as error:
            print(f"[快照] {name} 推送失败：{error}", file=sys.stderr)
            continue
        pushed.append(f"{name}({checksum[:12]})")

    if not args.quiet or pushed:
        summary = "、".join(pushed) if pushed else "无变化"
        tail = f"；未变 {'、'.join(skipped)}" if skipped else ""
        print(f"[快照] {'试运行 ' if args.dry_run else ''}已推 {summary}{tail}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
