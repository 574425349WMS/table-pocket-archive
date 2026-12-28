#!/usr/bin/env python3
"""check_static_freshness.py — 检查线上静态文件是否落后于本机（只读体检，不阻断流水线）。

为什么要有这一步（2026-11-16 事故）：
  免发版通道把新数据推进云库 live_snapshot，但网页端的静态兜底文件
  （data/documents.json、data/predictions/latest.json）只有在「部署」时才更新。
  一旦浏览器端读云失败退回静态，用户看到的还是上一次部署的旧数据——
  当天第 20 页 306 期就是这样在电脑和手机上同时「纹丝不动」。

用法：
    python3 scripts/check_static_freshness.py            # 体检，落后时退出码 1
    python3 scripts/check_static_freshness.py --quiet    # 只输出结论行
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = "https://table-pocket.app.workbuddy.host"
SHARECODE = "OHRRSK55CQ"
TARGETS = (
    ("data/documents.json", "documents"),
)


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def fetch(url: str, timeout: int = 25) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "table-pocket-freshness/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def main() -> int:
    parser = argparse.ArgumentParser(description="检查线上静态文件是否落后")
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()

    stale: list[str] = []
    for rel, label in TARGETS:
        local_path = ROOT / rel
        if not local_path.exists():
            print(f"[静态体检] 本机缺少 {rel}，跳过")
            continue
        local_sha = sha(local_path.read_bytes())
        url = f"{SITE}/{rel}?sharecode={SHARECODE}"
        try:
            live = fetch(url)
        except Exception as error:  # 网络异常不算落后，只提示
            print(f"[静态体检] {label} 取线上失败：{error}")
            continue
        live_sha = sha(live)
        if live_sha == local_sha:
            if not args.quiet:
                print(f"[静态体检] {label} 线上与本机一致（{local_sha[:12]}）")
            continue
        detail = ""
        try:
            remote = json.loads(live)
            if label == "documents" and isinstance(remote, list):
                detail = f"，线上 {len(remote)} 页"
        except Exception:
            pass
        print(f"[静态体检] ⚠ {label} 线上落后：本机 {local_sha[:12]} / 线上 {live_sha[:12]}{detail}"
              " —— 需要执行一次部署（sync_public 只改本机发布目录，不部署不生效）")
        stale.append(label)

    if stale:
        print(f"[静态体检] 结论：{len(stale)} 份静态文件落后（{'、'.join(stale)}），浏览器退回静态时看到的是旧数据")
        return 1
    print("[静态体检] 结论：静态与云端一致")
    return 0


if __name__ == "__main__":
    sys.exit(main())
