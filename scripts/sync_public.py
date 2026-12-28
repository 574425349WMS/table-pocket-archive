#!/usr/bin/env python3
"""把网页运行必需的文件同步到公网发布目录。

源工程里混有备份、抓取脚本和临时文件，不适合整包发布；
本脚本只复制浏览器实际会请求的静态资源与三份数据 JSON。
每次本机数据更新后运行一次，再重新发布 public 目录即可。

顺带生成 data/version.json：内容是 documents.json 的结构指纹（页数 + 哈希）。
浏览器启动时拿它跟本地存档里的 baseVersion 比对，云端改过就提示一键同步。
"""

import hashlib
import json
import re
import shutil
import sys
from datetime import datetime
from pathlib import Path

SRC = Path("/Users/apple/WorkBuddy/archive-reader")
DST = Path("/Users/apple/WorkBuddy/archive-reader-public")

FILES = [
    "index.html",
    "app.js",
    "styles.css",
    "sw.js",
    "manifest.webmanifest",
    "icon-192.png",
    "icon-512.png",
    "icon-1024.png",
    "data/documents.json",
    "data/author-streak.json",
    "data/author-retired.json",
    "data/s_layouts.json",
    "data/daily/latest.json",
    "data/daily/update-status.json",
    "data/daily/index.json",
    "data/daily/ssq-latest.json",
    "data/daily/ssq-history.json",
    "data/daily/ssq-experts.json",
    "data/daily/ssq-s9.json",
    # 2026-12-01：3D 试机号 + 组三判定（前端顶部小字 / 第27页判定列）
    "data/daily/3d-test-numbers.json",
    "data/daily/3d-group3.json",
    "data/predictions/latest.json",
]


def content_version(documents, predictions):
    """内容指纹：页面集合 + 列名 + 版式 + 期号 + 云端抓到的号码。

    为什么不只算结构：云端每天补抓新号码，如果指纹不变，桌面端就收不到
    「云端已更新」的提示，会出现「手机上是最新的、电脑上还是旧的」。
    用户自己录入的号码只存在浏览器里，不进这个指纹，所以不会互相干扰。
    """
    signature = [
        [
            doc.get("id"),
            doc.get("title"),
            doc.get("columns"),
            doc.get("layout") or "",
            doc.get("positionLabels") or [],
            # 行窗口也要进指纹：行数 / 首尾编号变化（行窗口推进器补行、
            # 滚动裁剪）必须让桌面端收到「云端已更新」提示，否则用户
            # 浏览器拿不到新行结构（2026-11-10 期号停 100 问题的补丁）。
            len(doc.get("rows") or []),
            (doc.get("rows") or [[""]])[0][0] if doc.get("rows") else "",
            (doc.get("rows") or [[""]])[-1][0] if doc.get("rows") else "",
            # S 系页（云端直接带数据 / 派生判定）非空单元格与判定 marks 都要进指纹：
            # 否则新增期号或重判对错时 contentVersion 不变，桌面端收不到「云端已更新」提示
            # （v69 教训：S3 只翻 marks 时指纹纹丝不动）。
            (
                [cell for row in (doc.get("rows") or []) for cell in row if str(cell).strip()]
                if (doc.get("ssqImport") or doc.get("ssqExperts") or doc.get("ssqSection")
                    or doc.get("ssqGroups") or doc.get("ssqSpan") or doc.get("ssqFormulas")
                    or doc.get("ssqPickGroups") or doc.get("ssqZones") or doc.get("ssqS5")
                    or doc.get("ssqMod") or doc.get("ssqRepeat")
                    or doc.get("ssqKillAuthors") or doc.get("ssqKillRanking")
                    or doc.get("ssqRedDan"))
                else []
            ),
            # 对错符号全页进指纹（2026-11-10 用户口径：统计项对错要持续保留并
            # 跨设备同步）；cells 仍仅 S 系页进指纹（3D cells 由 predictions feeds 覆盖）。
            [mark for row in (doc.get("marks") or []) for mark in row if str(mark).strip()],
        ]
        for doc in documents
    ]
    feeds = [predictions or {}] + list((predictions or {}).get("history") or [])
    cells = []
    for feed in feeds:
        for doc_id, doc in sorted((feed.get("documents") or {}).items()):
            for column, cell in sorted(((doc or {}).get("cells") or {}).items()):
                cell = cell or {}
                value = str(cell.get("value", "")).strip()
                if value:
                    cells.append([feed.get("issue") or "", doc_id, column, value])
    payload = json.dumps(
        {
            "documents": signature,
            "issue": (predictions or {}).get("issue"),
            "cells": cells,
        },
        ensure_ascii=False,
        sort_keys=True,
    )
    return hashlib.sha1(payload.encode("utf-8")).hexdigest()[:12]


def boot_version() -> int:
    """从 index.html 的 BOOT_VERSION 读当前页面版本，避免各处手抄漂移。"""
    try:
        html = (SRC / "index.html").read_text(encoding="utf-8")
        found = re.search(r'BOOT_VERSION\s*=\s*"(\d+)"', html)
        return int(found.group(1)) if found else 0
    except OSError:
        return 0


def write_version_json():
    documents = json.loads((SRC / "data/documents.json").read_text(encoding="utf-8"))
    try:
        predictions = json.loads(
            (SRC / "data/predictions/latest.json").read_text(encoding="utf-8")
        )
    except (OSError, ValueError):
        predictions = {}
    version = content_version(documents, predictions)
    payload = {
        "contentVersion": version,
        "pages": len(documents),
        "issue": (predictions or {}).get("issue") or "",
        "updatedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
        # v120 页面自愈：前端每 5 分钟比对 pageVersion，落后线上就自动 reload 升级。
        # v120 页面自愈：pageVersion 直接取 index.html 的 BOOT_VERSION，
        # 不在本文件里手抄（2026-11-20 v130 发版曾因这里写死 129 而漏升）。
        "pageVersion": boot_version(),
    }
    target = DST / "data/version.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(payload, ensure_ascii=False, indent=1)
    target.write_text(serialized, encoding="utf-8")
    # 本机预览（127.0.0.1:4173）也要读到同一份，否则本地永远不提示同步
    local = SRC / "data/version.json"
    local.parent.mkdir(parents=True, exist_ok=True)
    local.write_text(serialized, encoding="utf-8")
    print(f"  {'data/version.json':36s} {target.stat().st_size:>8d} bytes  ({version})")
    return payload


# 可选文件：首次运行前还不存在（如更新状态），缺了不算错，等生成后自然带上去
OPTIONAL = {"data/daily/update-status.json"}


def main():
    # 2026-11-12 用户定案「手动改名保留」：发布前最后一道可见检查。
    # 只告警、不改数据、不阻塞同步，避免误伤用户之后又做的新改名。
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from guard_manual_edits import check_and_report
        check_and_report()
    except Exception as error:  # noqa: BLE001 - 守卫不可用时不影响正常发布
        print(f"  [手工改名守卫] 跳过：{error}")
    DST.mkdir(parents=True, exist_ok=True)
    for rel in FILES:
        src = SRC / rel
        if not src.exists():
            if rel in OPTIONAL:
                print(f"  {rel:36s} (尚未生成，跳过)")
                continue
            raise SystemExit(f"缺少源文件：{src}")
        dst = DST / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
        print(f"  {rel:36s} {src.stat().st_size:>8d} bytes")
    write_version_json()
    print(f"同步完成 -> {DST}")


if __name__ == "__main__":
    main()
