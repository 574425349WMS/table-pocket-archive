#!/usr/bin/env node
/**
 * v314 统一布局模式回归（2026-12-27 曲扬「集中整合，形成统一模式并加入永久记忆」
 * 「纠正同行错位状况,数字行平列直,视觉不错乱」「数字列是不是直的,有些数字堆叠,
 * 是不是可以隐藏形式以浮窗显示」「记录错误,为啥提醒这么久没有发现」）
 *
 * 锁死八件事：
 *   1. 主页面只留数字主体（页名 / 开奖号 / 表格），低频工具与说明全部收进右侧工具浮窗；
 *   2. 工具浮窗与目录浮窗同源视觉、同源交互（遮罩 / Esc / 关闭键 / 互斥让位）；
 *   3. 数字排版统一（tabular-nums、统一行高与网格线），不破坏 §105/§107 绿码口径；
 *   4. 数字字号统一化：表格数据 13px 基准、开奖号 19px，胆码/绿码/窄屏不再突兀放大；
 *   5. 多数字格按内容默认隐藏（···）+ 悬停 / 聚焦浮窗看全量（命中号绿），不再截断堆叠；
 *   6. 同行平列直：全站绿码覆盖层与 input 原文同版式、同字距、同占位，无局部豁免；
 *   7. 全站数字列巡查脚本 audit_number_layout.py 挂 verify.sh，按内容列 Top 样本页；
 *   8. 既有浮窗可见性门槛（V42）与 SD/SSQ 分区入口（v127）不回退，六处版本一致且不低于 315。
 */
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const js = fs.readFileSync(path.join(root, "app.js"), "utf8");
const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
const verify = fs.readFileSync(path.join(root, "scripts/verify.sh"), "utf8");
const version = JSON.parse(fs.readFileSync(path.join(root, "data/version.json"), "utf8"));

let pass = 0;
let fail = 0;
function check(label, actual, expected = true) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    pass += 1;
    console.log(`  ✓ ${label}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${label}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

console.log("1. 顶栏与主体收敛");
const topActions = html.slice(html.indexOf('<div class="top-actions">'), html.indexOf("</header>"));
check("顶栏只留一个工具入口", (topActions.match(/<button\b/g) || []).length, 1);
check("工具入口 id=toolToggle", /id="toolToggle"/.test(topActions));
check("工具入口带 aria-expanded / aria-controls", /aria-expanded="false" aria-controls="toolPanel"/.test(topActions));
const documentPage = html.slice(html.indexOf('<article id="documentPage"'), html.indexOf("</article>"));
check("主内容不留批量编号面板", /numbering-panel/.test(documentPage), false);
check("主内容不留页脚说明", /page-footnote/.test(documentPage), false);
check("SD / SSQ 分区入口仍在页首右上", /class="document-actions"[\s\S]*?class="section-jump"/.test(documentPage));

console.log("2. 统一工具浮窗结构与收纳完整性");
check("工具浮窗与遮罩存在", /id="toolPanel"/.test(html) && /id="toolBackdrop"/.test(html));
check("关闭键存在", /id="toolClose"/.test(html));
const toolPanel = html.slice(html.indexOf('<aside id="toolPanel"'), html.indexOf("</aside>", html.indexOf('<aside id="toolPanel"')));
for (const id of ["zoomOutButton", "zoomResetButton", "zoomInButton", "fullscreenButton",
                  "exportButton", "importButton", "restoreSnapshotButton", "backupFile",
                  "numberingButton", "startNumber"]) {
  check(`收纳 ${id}`, new RegExp(`id="${id}"`).test(toolPanel));
}
check("四组分区标题齐全", ["视图", "数据", "批量编号", "说明"].every((t) => toolPanel.includes(t)));

console.log("3. 与目录浮窗同源视觉与交互");
check("工具浮窗与目录浮窗同层级 z-index 60", /\.tool-panel \{[\s\S]*?z-index: 60;/.test(css)
  && /\.sidebar \{[\s\S]*?z-index: 60;/.test(css));
check("同源圆角与投影", /\.tool-panel \{[\s\S]*?border-radius: 16px;[\s\S]*?box-shadow: 0 18px 48px/.test(css));
check("批量编号仅在浮窗内恢复显示", /\.tool-panel \.numbering-panel \{\s*display: grid !important;/.test(css));
check("与目录浮窗互斥", /if \(!sidebarCollapsed && toolOpen\) \{[\s\S]*?applyToolState\(\);/.test(js)
  && /if \(toolOpen && !sidebarCollapsed\) \{[\s\S]*?setSidebarCollapsed\(true, \{ persist: false \}\);/.test(js));
check("关闭键与遮罩绑定", /elements\.toolClose\.addEventListener\("click", \(\) => setToolOpen\(false\)\)/.test(js)
  && /elements\.toolBackdrop\.addEventListener\("click", \(\) => setToolOpen\(false\)\)/.test(js));
check("Esc 优先关工具浮窗", /if \(event\.key === "Escape"\) \{\s*if \(toolOpen\) \{\s*setToolOpen\(false\);/.test(js));
check("工具浮窗打开时固定浮窗让位", /body\.tool-open \.float-pager/.test(css));

console.log("4. 数字排版统一且不破坏绿码口径");
check("数字等宽 tabular-nums", /table th,\s*table td,\s*\.cell-input,\s*\.chenhua-hit-overlay,\s*\.today-digit b,\s*\.ssq-ball b[\s\S]*?font-variant-numeric: tabular-nums;/.test(css));
check("§105 绿码色值未回退", /--hit-green: #0f7b3f;/.test(css));
check("§107 双色球只改颜色未回退", /td \.chenhua-hit-overlay\.ssq-hit-overlay \.chenhua-hit-digit\.is-hit \{\s*color: var\(--hit-green, #0f7b3f\);/.test(css));
check("V42 浮窗可见性门槛仍在", /\.float-pager \{[\s\S]*?width: 56px;/.test(css));

console.log("5. 数字字号统一与双色球溢出隐藏");
check("表格数字统一 13px 基准（含绿码覆盖层）",
  /#dataTable tbody td,\s*#dataTable tbody td \.cell-input,\s*#dataTable \.chenhua-hit-overlay,\s*#dataTable \.chenhua-hit-digit \{\s*font-size: 13px;/.test(css));
check("密集页保留 11px / 10px 密度例外",
  /#dataTable\.is-dense[\s\S]*?font-size: 11px;/.test(css)
  && /#dataTable\.is-wps\.is-dense[\s\S]*?font-size: 10px;/.test(css));
check("开奖号展示统一 19px", /\.today-digit b,\s*\.ssq-ball b \{\s*font-size: 19px;/.test(css));
check("is-ssq 按 category/id 属性绑定", /elements\.dataTable\.classList\.toggle\("is-ssq", isSsqImportDocument\(archiveDocument\)\)/.test(js));
check("双色球多数字单行不换行 + 超出隐藏",
  /#dataTable\.is-ssq tbody td,\s*#dataTable\.is-ssq tbody td \.cell-input,\s*#dataTable\.is-ssq tbody td \.chenhua-hit-overlay,\s*#dataTable\.is-ssq tbody td \.chenhua-hit-overlay \.chenhua-hit-digit \{\s*white-space: nowrap;\s*overflow: hidden;\s*text-overflow: ellipsis;/.test(css));
check("悬停浮窗出口仍在且能承载超长内容",
  /function scheduleCellTip\(cell\)/.test(js)
  && /function textClipped\(element\)/.test(js)
  && /\.cell-tip \{[\s\S]*?max-height: 60vh;/.test(css));
check("§105 / §107 绿码口径未回退", /--hit-green: #0f7b3f;/.test(css)
  && /td \.chenhua-hit-overlay\.ssq-hit-overlay \.chenhua-hit-digit\.is-hit \{\s*color: var\(--hit-green, #0f7b3f\);/.test(css));

console.log("6. 全站同行平列直 + 多数字隐藏浮窗（v313/v314）");
check("统一层无局部豁免（撤销 v312 排除式选择器）",
  !/:not\(\.is-ssq\):not\(\.is-dan-author\) \.chenhua-hit-overlay/.test(css));
check("覆盖层全站紧排 nowrap + gap:0 + 同文本区",
  /#dataTable tbody td \.chenhua-hit-overlay,\s*#dataTable tbody td \.chenhua-hit-overlay\.ssq-hit-overlay[\s\S]*?inset: 0 28px 0 0;\s*padding: 0 2px;[\s\S]*?flex-wrap: nowrap;\s*gap: 0;\s*white-space: pre;/.test(css));
check("逐码 span 全站继承 input 字体与字距、不占额外宽度",
  /#dataTable tbody td \.chenhua-hit-overlay \.chenhua-hit-digit,\s*#dataTable tbody td \.chenhua-hit-overlay\.ssq-hit-overlay \.chenhua-hit-digit[\s\S]*?min-width: 0;\s*font: inherit;/.test(css));
check("§105 3D 命中绿字 800 / §107 双色球只改颜色",
  /#dataTable tbody td \.chenhua-hit-overlay:not\(\.ssq-hit-overlay\) \.chenhua-hit-digit\.is-hit \{\s*color: var\(--hit-green, #0f7b3f\);\s*font-weight: 800;/.test(css)
  && /#dataTable tbody td \.chenhua-hit-overlay\.ssq-hit-overlay \.chenhua-hit-digit\.is-hit \{\s*color: var\(--hit-green, #0f7b3f\);\s*\}/.test(css));
check("覆盖层按原字符拆分、不改写号码",
  /function buildGreenOverlay\(value, draw, kind\)/.test(js)
  && /for \(const ch of text\) \{\s*const item = document\.createElement\("span"\);/.test(js));
check("多数字格按内容判定并挂 is-tip-cell（统计格 + 普通格）",
  /function isDenseMultiNumberCell\(text\)/.test(js)
  && (js.match(/classList\.toggle\("is-tip-cell"/g) || []).length >= 2);
check("多数字格默认隐藏原文与覆盖层、留「···」提示",
  /#dataTable tbody td\.is-tip-cell > \.cell-input/.test(css)
  && /#dataTable tbody td\.is-tip-cell \.chenhua-hit-overlay \{\s*display: none !important;/.test(css)
  && /content: "···"/.test(css));
check("隐藏格强制浮窗并在浮窗内保留绿码富文本",
  /cell\.classList\.contains\("is-tip-cell"\)/.test(js)
  && /function cellTipRichValue\(cell\)/.test(js)
  && /\.cell-tip-value \.tip-hit-digit/.test(css));
check("全站数字列巡查脚本已挂载", /audit_number_layout\.py/.test(verify));

console.log("7. 六处版本一致");
const boot = (html.match(/BOOT_VERSION = "(\d+)"/) || [])[1];
const appV = (sw.match(/APP_VERSION = "(\d+)"/) || [])[1];
const cacheV = (sw.match(/CACHE_NAME = "table-archive-reader-v(\d+)"/) || [])[1];
const cssV = (html.match(/styles\.css\?v=(\d+)/) || [])[1];
const jsV = (html.match(/app\.js\?v=(\d+)/) || [])[1];
check("BOOT / SW / CACHE / CSS / JS / pageVersion 一致",
  [boot, appV, cacheV, cssV, jsV, String(version.pageVersion)].every((v) => v === boot) && Number(boot) >= 315, true);

console.log(`\n统一布局模式 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
