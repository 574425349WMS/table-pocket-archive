// 验证全站统计项「中奖码逐码绿字、不整组绿」（2026-12-16 用户定案）。
// 与 app.js 的 statDigitHit / buildStatHitOverlay 同源（从源码 slice 执行）。
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");

// 极简 DOM stub：覆盖层只用到 createElement / classList / setAttribute / append / textContent
function makeNode() {
  const node = { className: "", attrs: {}, children: [], textContent: "", _classes: new Set() };
  node.classList = {
    add(c) { node._classes.add(c); node.className = `${node.className} ${c}`.trim(); },
    contains(c) { return node._classes.has(c); },
  };
  node.setAttribute = (k, v) => { node.attrs[k] = v; };
  node.append = (child) => { node.children.push(child); };
  return node;
}
const documentStub = { createElement: () => makeNode() };

const context = {
  console,
  document: documentStub,
  // 依赖外部常量与函数：直接注入等价实现（与 app.js 顶部/STAT_JUDGE_KINDS 同源）
  POSITION_KINDS: ["kill-hundreds", "kill-tens", "kill-ones"],
  STAT_JUDGE_KINDS: new Map([["跨尾系列/跨1.docx", "kill-span"], ["字母系列/SH.docx", "kill-one"]]),
  isSsqImportDocument: (doc) => String(doc?.category ?? "") === "导入"
    || String(doc?.id ?? "").startsWith("导入/"),
};
vm.createContext(context);
const start = source.indexOf("function statDigitHit(");
const end = source.indexOf("function buildSsqBallOverlay(");
if (start < 0 || end < 0) throw new Error("找不到 statDigitHit / buildStatHitOverlay 定义");
vm.runInContext(source.slice(start, end), context);

let failed = 0;
let total = 0;
function check(name, actual, expected) {
  total += 1;
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failed += 1;
    console.log(`✗ ${name}: 实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
  } else {
    console.log(`✓ ${name}`);
  }
}
const statDigitHit = vm.runInContext("statDigitHit", context);
const buildStatHitOverlay = vm.runInContext("buildStatHitOverlay", context);

// 抽取覆盖层的 is-hit 序列：数组每项为 {码, 是否绿}。
// §107 定案双色球覆盖层按 /(\s+)/ 原样保留空格片段以还原号码间距，这里只校验号码本身。
function overlayHits(overlay) {
  if (!overlay) return null;
  return overlay.children
    .filter((c) => String(c.textContent || "").trim())
    .map((c) => ({ code: c.textContent, hit: c.classList.contains("is-hit") }));
}

// ---- 3D：danz 口径（默认），开奖 567 ----
check("danz 1835 只有 5 绿", statDigitHit("5", "danz", ["5", "6", "7"]), true);
check("danz 8 不绿", statDigitHit("8", "danz", ["5", "6", "7"]), false);
check("danz 1835 逐码：5绿其余不绿", overlayHits(buildStatHitOverlay("1835", {}, ["5", "6", "7"], null)),
  [{ code: "1", hit: false }, { code: "8", hit: false }, { code: "3", hit: false }, { code: "5", hit: true }]);

// ---- 3D：kill-span 口径，开奖 159 → 跨度 9-1=8 ----
check("kill-span 8 绿", statDigitHit("8", "kill-span", ["1", "5", "9"]), true);
check("kill-span 1 不绿", statDigitHit("1", "kill-span", ["1", "5", "9"]), false);
check("kill-span 58 逐码：8绿", overlayHits(buildStatHitOverlay("58", { id: "跨尾系列/跨1.docx" }, ["1", "5", "9"], null)),
  [{ code: "5", hit: false }, { code: "8", hit: true }]);

// ---- 3D：kill-tail 口径，开奖 159 → 和尾 (1+5+9)%10=5 ----
check("kill-tail 5 绿", statDigitHit("5", "kill-tail", ["1", "5", "9"]), true);
check("kill-tail 1 不绿", statDigitHit("1", "kill-tail", ["1", "5", "9"]), false);

// ---- 3D：kill-one 口径，开奖 567 → 5/6/7 出现即命中（杀错） ----
check("kill-one 5 绿", statDigitHit("5", "kill-one", ["5", "6", "7"]), true);
check("kill-one 9 不绿", statDigitHit("9", "kill-one", ["5", "6", "7"]), false);

// ---- 3D：杀百十个按位，开奖 567 ----
check("杀百 5 绿", statDigitHit("5", "kill-hundreds", ["5", "6", "7"]), true);
check("杀十 5 不绿（十位=6）", statDigitHit("5", "kill-tens", ["5", "6", "7"]), false);
check("杀个 7 绿", statDigitHit("7", "kill-ones", ["5", "6", "7"]), true);
// 百十个分列页：statEntry.position 决定用哪一位
check("分列页 position=1 按十位", overlayHits(buildStatHitOverlay("56", {}, ["5", "6", "7"], { position: 1 })),
  [{ code: "5", hit: false }, { code: "6", hit: true }]);

// ---- 双色球：两位号码逐球绿，开奖红球 05 12 26 ----
const ssqDoc = { id: "导入/S14-1.docx", category: "导入" };
check("双色球 05 26 11 逐球：05/26绿,11不绿",
  overlayHits(buildStatHitOverlay("05 26 11", ssqDoc, ["05", "12", "26"], null)),
  [{ code: "05", hit: true }, { code: "26", hit: true }, { code: "11", hit: false }]);
check("双色球无命中不返回覆盖层", buildStatHitOverlay("03 07", ssqDoc, ["05", "12", "26"], null), null);
check("双色球兼容 ×次数：05×2 命中", overlayHits(buildStatHitOverlay("05×2 11", ssqDoc, ["05", "12"], null)),
  [{ code: "05×2", hit: true }, { code: "11", hit: false }]);

// ---- 空值/异常 ----
check("空文本不生成覆盖层", buildStatHitOverlay("", ssqDoc, ["05", "12"], null), null);
check("无开奖号不生成覆盖层", buildStatHitOverlay("05", ssqDoc, [], null), null);

console.log(failed ? `\n${failed}/${total} 项失败` : `\n统计项逐码绿字 ${total} 项全通过`);
process.exit(failed ? 1 : 0);
