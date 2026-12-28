// 第46页反向拟合定胆公式页「中奖数字逐码绿字」（2026-12-23 曲扬定）。
// 与 app.js 的 isSsqDanDoc / buildSsqDanHitOverlay 同源（源码 slice 执行），
// 并静态断言渲染挂载处排除了开奖号/命中计数/判定列。
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "app.js"), "utf8");

function makeNode() {
  const node = { className: "", children: [], textContent: "", _classes: new Set() };
  node.classList = {
    add(c) { node._classes.add(c); node.className = `${node.className} ${c}`.trim(); },
    contains(c) { return node._classes.has(c); },
  };
  node.setAttribute = () => {};
  node.append = (child) => { node.children.push(child); };
  return node;
}
const context = { console, document: { createElement: () => makeNode() } };
vm.createContext(context);

const importStart = source.indexOf("function isSsqImportDocument(");
const importEnd = source.indexOf("\n// ===== 2026-12-18", importStart);
if (importStart < 0 || importEnd < 0) throw new Error("找不到 isSsqImportDocument");
vm.runInContext(source.slice(importStart, importEnd), context);

const fnStart = source.indexOf("function isSsqDanDoc(");
const fnEnd = source.indexOf("function statDigitHit(", fnStart);
if (fnStart < 0 || fnEnd < 0) throw new Error("找不到 isSsqDanDoc / buildSsqDanHitOverlay / ssqGreenScope");
vm.runInContext(source.slice(fnStart, fnEnd), context);

const isSsqDanDoc = vm.runInContext("isSsqDanDoc", context);
const buildSsqDanHitOverlay = vm.runInContext("buildSsqDanHitOverlay", context);
const ssqGreenScope = vm.runInContext("ssqGreenScope", context);
const doc = (id, columns, meta = {}) => Object.assign({ id, category: "导入", columns: ["编号", ...columns] }, meta);

let failed = 0, total = 0;
function check(name, actual, expected) {
  total += 1;
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failed += 1;
    console.log(`  ✗ ${name}\n    实际 ${JSON.stringify(actual)}\n    期望 ${JSON.stringify(expected)}`);
  } else console.log(`  ✓ ${name}`);
}
function overlayHits(value, reds) {
  const ov = buildSsqDanHitOverlay(value, reds, false);
  if (!ov) return null;
  return ov.children.filter((s) => s.classList.contains("is-hit")).map((s) => s.textContent);
}

const reds106 = ["06", "11", "13", "14", "22", "30"];

// ---- 白名单：第46页纳入，杀号页不误入 ----
check("第46页 ssqFormulas.kind=dan 纳入绿字",
  isSsqDanDoc({ id: "导入/S8-3.docx", ssqFormulas: { kind: "dan" } }), true);
check("第47页 S8-3优化 纳入绿字",
  isSsqDanDoc({ id: "导入/S8-3优化.docx", ssqFormulas: { kind: "dan" } }), true);
check("S8-1 杀号页不走胆码排版白名单",
  isSsqDanDoc({ id: "导入/S8-1.docx", ssqFormulas: { kind: "kill" } }), false);
check("普通双色球页不纳入", isSsqDanDoc({ id: "导入/S1.docx" }), false);

// ---- 逐码绿字：只绿命中开奖红球的号码 ----
check("106 共识5胆 22 33 04 09 11 → 22/11 绿",
  overlayHits("22 33 04 09 11", reds106), ["22", "11"]);
check("106 公式列 20 21 22 → 22 绿",
  overlayHits("20 21 22", reds106), ["22"]);
check("106 公式列 32 33 → 无命中不叠层",
  overlayHits("32 33", reds106), null);
check("未开奖行无红球 → 不叠层",
  overlayHits("03 19 07 08 09", null), null);

// ---- 真实数据核对（106 行与 147 行） ----
const docs = JSON.parse(fs.readFileSync(path.join(root, "data/documents.json"), "utf8"));
const p46 = docs.find((d) => d.id === "导入/S8-3.docx");
check("第46页共识5胆列存在", p46.columns[16], "共识5胆");
check("第46页106行共识5胆绿码", overlayHits(p46.rows[1][16], reds106), ["22", "11"]);
const reds147 = ["09", "10", "17", "19", "29", "33"];
check("第46页147行共识5胆绿码", overlayHits(p46.rows[42][16], reds147), ["09"]);
check("第46页148行预测未开奖不叠层", overlayHits(p46.rows[43][16], null), null);

// ---- 汇总展示列排除（统一由 ssqGreenScope 判定） ----
const p46Meta = { ssqFormulas: { kind: "dan" } };
check("当期红球列排除", ssqGreenScope(doc("导入/S8-3.docx", ["当期红球"], p46Meta), 1), null);
check("命中/5列排除", ssqGreenScope(doc("导入/S8-3.docx", ["命中/5"], p46Meta), 1), null);
check("判定列排除", ssqGreenScope(doc("导入/S8-3.docx", ["判定"], p46Meta), 1), null);
check("共识5胆列不排除", ssqGreenScope(doc("导入/S8-3.docx", ["共识5胆"], p46Meta), 1), "red");
check("公式列不排除", ssqGreenScope(doc("导入/S8-3.docx", ["((D-F)*(-15))"], p46Meta), 1), "red");

// ---- 2026-12-26 全站扩展：所有胆码预测页 + 多码杀号页 ----
check("S8-1 公式杀红纳入", ssqGreenScope(doc("导入/S8-1.docx", ["B+5"], { ssqFormulas: { kind: "kill" } }), 1), "red");
check("S9-1 红球三胆纳入", ssqGreenScope(doc("导入/S9-1.docx", ["余辉"], { ssqSection: { kind: "dan3" } }), 1), "red");
check("S9-2 红球杀三码纳入", ssqGreenScope(doc("导入/S9-2.docx", ["余辉"], { ssqSection: { kind: "kill-red3" } }), 1), "red");
check("S9-3 蓝球杀三码纳入", ssqGreenScope(doc("导入/S9-3.docx", ["余辉"], { ssqSection: { kind: "kill-blue3" } }), 1), "blue");
check("S10-1 专家三胆纳入", ssqGreenScope(doc("导入/S10-1.docx", ["维迪"], { ssqExperts: {} }), 1), "red");
check("SHD1 红胆分组纳入", ssqGreenScope(doc("导入/SHD1.docx", ["A"], { ssqRedDan: {} }), 1), "red");
check("SHG1 红胆组合纳入", ssqGreenScope(doc("导入/SHG1.docx", ["D·G·J·M"], { ssqGroup: {} }), 1), "red");
check("S13-1 杀三红纳入", ssqGreenScope(doc("导入/S13-1.docx", ["爬雪山"], { ssqKillAuthors: { kind: "kill", killCount: 3 } }), 1), "red");
check("SL1 杀蓝纳入", ssqGreenScope(doc("导入/SL1.docx", ["中神通"], { ssqKillAuthors: { kind: "kill-blue" } }), 1), "blue");
check("S14-1 三胆纳入", ssqGreenScope(doc("导入/S14-1.docx", ["尘封"], { ssqKillAuthors: { kind: "dan", danCount: 3 } }), 1), "red");
check("S8-杀红三档推荐码纳入", ssqGreenScope(doc("导入/S8-杀红三档.docx", ["杀10·推荐码", "当期红球"]), 1), "red");
check("S8-杀红三档当期红球不绿", ssqGreenScope(doc("导入/S8-杀红三档.docx", ["杀10·推荐码", "当期红球"]), 2), null);
check("S8-杀蓝5-10推荐码纳入", ssqGreenScope(doc("导入/S8-杀蓝5-10.docx", ["杀5·推荐码", "当期蓝球"]), 1), "blue");
check("S8-杀蓝5-10当期蓝球不绿", ssqGreenScope(doc("导入/S8-杀蓝5-10.docx", ["杀5·推荐码", "当期蓝球"]), 2), null);
check("S8-4 命中计数页不绿", ssqGreenScope(doc("导入/S8-4.docx", ["15.16.21.22"], { ssqPickGroups: {} }), 1), null);
check("编号列不绿", ssqGreenScope(doc("导入/S13-1.docx", ["爬雪山"], { ssqKillAuthors: { kind: "kill", killCount: 3 } }), 0), null);
check("杀蓝逐球比对蓝球", overlayHits("14 13 16 15 06", ["13"]), ["13"]);
check("杀红逐球比对红球", overlayHits("22 26 33", reds106), ["22"]);

// ---- 渲染挂载静态断言（删掉即失败） ----
check("挂载处使用 ssqGreenScope", source.includes("const ssqScope = ssqGreenScope(archiveDocument, columnIndex);"), true);
check("挂载处排除汇总列", /if \(ssqScope && !isRetiredColumn\(archiveDocument, columnIndex\) && value\)/.test(source), true);
check("挂载处使用逐球覆盖层", source.includes("const ssqOverlay = buildSsqHitOverlay(value, drawnList);"), true);
check("白名单含 ssqFormulas.kind", source.includes('doc.ssqRedDan || doc.ssqGroup || doc.ssqFormulas'), true);

console.log(failed ? `\n${failed}/${total} 项失败` : `\n第46页中奖数字绿字 ${total} 项全通过`);
process.exit(failed ? 1 : 0);
