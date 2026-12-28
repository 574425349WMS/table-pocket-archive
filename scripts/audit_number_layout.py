#!/usr/bin/env python3
"""全站数字列巡查（V60，2026-12-27 第 26 页「不良」列重影堆叠漏检复盘）。

背景：用户从 v310 起连续 6 次提醒「数字布局不杂乱 / 多数字隐藏浮窗 / 同行错位 /
数字列直、数字堆叠」，此前只按用户当次举出的 1–2 页局部修补，验收样本不具代表性，
且 test-unified-layout.js 只断言「我写了某段 CSS」，不覆盖全站 90 页真实单元格。

本脚本每次布局改动必跑，做两件事：
  1. 按内容特征扫全站 90 页所有单元格，列出所有「多数字 / 超长格」的页清单（Top 样本），
     作为实屏验收的必看页，杜绝凭印象挑页；
  2. 检查统一层是否存在局部豁免（:not(.is-dan-author) 等）、覆盖层是否仍拆字折行、
     app.js 是否挂齐 is-tip-cell 与浮窗富文本。

用法：python3 scripts/audit_number_layout.py [--list-all]
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UNIFIED_MARK = "/* 6. 同行平列直 + 多数字「隐藏 + 浮窗」"


def is_dense_multi_number(text):
    """与 app.js isDenseMultiNumberCell() 同源，按内容判定、不认页码。"""
    s = str(text if text is not None else "").strip()
    if not s:
        return False
    if len(re.findall(r"(?<!\d)\d{2}(?!\d)", s)) >= 4:
        return True
    if len(s) >= 14 and re.search(r"\d{3,}", s):
        return True
    return len(s) >= 30


def main():
    docs = json.loads((ROOT / "data" / "documents.json").read_text(encoding="utf-8"))
    docs = docs["documents"] if isinstance(docs, dict) and "documents" in docs else docs
    css = (ROOT / "styles.css").read_text(encoding="utf-8")
    js = (ROOT / "app.js").read_text(encoding="utf-8")
    unified = css[css.find(UNIFIED_MARK):] if UNIFIED_MARK in css else ""
    # 剥离注释后再查生效选择器，避免历史复盘说明里的字面选择器误报
    unified_live = re.sub(r"/\*[\s\S]*?\*/", "", unified)

    pages = []
    total = 0
    for i, doc in enumerate(docs, 1):
        count = 0
        sample = ""
        max_len = 0
        for row in doc.get("rows", []):
            for cell in row:
                text = str(cell if cell is not None else "").strip()
                if len(text) > max_len:
                    max_len = len(text)
                if is_dense_multi_number(text):
                    count += 1
                    if not sample:
                        sample = text[:64]
        if count:
            pages.append((i, str(doc.get("title", "")), count, max_len, sample))
            total += count

    checks = [
        ("统一层存在且无局部豁免",
         bool(unified_live) and ":not(.is-ssq):not(.is-dan-author)" not in unified_live
         and ":not(.is-dan-author)" not in unified_live),
        ("覆盖层全站紧排 nowrap + gap:0",
         "flex-wrap: nowrap" in unified and "gap: 0" in unified
         and "inset: 0 28px 0 0" in unified),
        ("多数字格隐藏原文并隐藏覆盖层",
         "td.is-tip-cell > .cell-input" in unified
         and "td.is-tip-cell .chenhua-hit-overlay" in unified
         and "display: none !important" in unified),
        ("隐藏格留「···」提示",
         'content: "···"' in unified and "td.is-tip-cell::after" in unified),
        ("绿码原文透明不重影",
         "td.has-chenhua-hit > .cell-input" in unified
         and "color: transparent !important" in unified),
        ("app.js 按内容判定多数字格",
         "function isDenseMultiNumberCell(" in js),
        ("渲染挂载 is-tip-cell（统计格 + 普通格）",
         js.count('classList.toggle("is-tip-cell"') >= 2),
        ("隐藏格强制浮窗 + 命中号富文本",
         'cell.classList.contains("is-tip-cell")' in js
         and "function cellTipRichValue(" in js
         and ".tip-hit-digit" in unified),
        ("§105 / §107 绿码口径未回退",
         "--hit-green: #0f7b3f;" in css),
    ]

    failed = [name for name, ok in checks if not ok]
    for name, ok in checks:
        print(("PASS " if ok else "FAIL ") + name)
    print(f"\n全站多数字格 {total} 个，涉及 {len(pages)} / {len(docs)} 页")
    limit = len(pages) if "--list-all" in sys.argv else 20
    for page_no, title, count, max_len, sample in pages[:limit]:
        print(f"  P{page_no:>2} {title[:26]:<26} {count:>4} 格  最长 {max_len:>3}  例：{sample}")
    if failed:
        print(f"\n巡查失败 {len(failed)} 项：" + "、".join(failed))
        return 1
    print("\n全站数字列巡查通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
