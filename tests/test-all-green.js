// 全站中奖数字标绿闸门（2026-12-26 曲扬定「排查所有数据，中奖数字显示绿色」+「绿色再醒目一点」）
// 直接执行 app.js 源码切片，锁住全站 3D 作者格标绿口径与醒目 CSS。
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "styles.css"), "utf8");

function makeNode() {
  const node = { className: "", attrs: {}, children: [], textContent: "", _classes: new Set() };
  node.classList = {
    add(c) { node._classes.add(c); node.className = `${node.className} ${c}`.trim(); },
    contains(c) { return node._classes.has(c); },
  };
  node.setAttribute = (k, v) => { node.attrs[k] = v; };
  node.append = (c) => { node.children.push(c); };
  return node;
}
const context = { console, document: { createElement: () => makeNode() } };
vm.createContext(context);
const start = source.indexOf("const RECOMMEND_HIGHLIGHT_DOCS = new Set([");
const end = source.indexOf("const elements = {");
if (start < 0 || end < 0) throw new Error("找不到标绿函数切片");
vm.runInContext(source.slice(start, end), context);
// 双色球绿字切片（isSsqImportDocument + isSsqDanDoc..statDigitHit 含 buildSsqHitOverlay / ssqGreenScope）
const ssqImportStart = source.indexOf("function isSsqImportDocument(");
const ssqImportEnd = source.indexOf("\n// ===== 2026-12-18", ssqImportStart);
const ssqFnStart = source.indexOf("function isSsqDanDoc(");
const ssqFnEnd = source.indexOf("function statDigitHit(", ssqFnStart);
if (ssqImportStart < 0 || ssqImportEnd < 0 || ssqFnStart < 0 || ssqFnEnd < 0) {
  throw new Error("找不到双色球标绿函数切片");
}
vm.runInContext(source.slice(ssqImportStart, ssqImportEnd), context);
vm.runInContext(source.slice(ssqFnStart, ssqFnEnd), context);
const G = {
  ssqGreenScope: vm.runInContext("ssqGreenScope", context),
  buildSsqHitOverlay: vm.runInContext("buildSsqHitOverlay", context),
  RECOMMEND_HIGHLIGHT_DOCS: vm.runInContext("RECOMMEND_HIGHLIGHT_DOCS", context),
  GREEN_KIND_BY_DOC: vm.runInContext("GREEN_KIND_BY_DOC", context),
  GREEN_KIND_BY_COLUMN: vm.runInContext("GREEN_KIND_BY_COLUMN", context),
  GREEN_EXCLUDE_DOCS: vm.runInContext("GREEN_EXCLUDE_DOCS", context),
  recommendDigitHits: vm.runInContext("recommendDigitHits", context),
  greenDigitHits: vm.runInContext("greenDigitHits", context),
  greenPairHit: vm.runInContext("greenPairHit", context),
  buildGreenOverlay: vm.runInContext("buildGreenOverlay", context),
  greenKindForColumn: vm.runInContext("greenKindForColumn", context),
};

let failed = 0, total = 0;
function check(name, actual, expected) {
  total += 1;
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { failed += 1; console.error(`  ✗ ${name}: 实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`); }
}
function hits(value, draw, kind) {
  const ov = G.buildGreenOverlay(value, draw, kind);
  return ov ? ov.children.filter((c) => c.classList.contains("is-hit")).map((c) => c.textContent) : [];
}

const D = ["3", "5", "3"]; // 跨度 2、和尾 1
check("跨度命中：kill-span 只绿跨度码 2", hits("2 8 5", D, "kill-span"), ["2"]);
check("跨度命中：pick-span 只绿跨度码 2", hits("12467", D, "pick-span"), ["2"]);
check("和尾命中：kill-tail 只绿和尾码 1", hits("0 1 9", D, "kill-tail"), ["1"]);
check("和尾命中：pick-tail 只绿和尾码 1", hits("01358", D, "pick-tail"), ["1"]);
check("杀百位：kill-hundreds 只绿百位 3", hits("3 5 8", D, "kill-hundreds"), ["3"]);
check("杀十位：kill-tens 只绿十位 5", hits("3 5 8", D, "kill-tens"), ["5"]);
check("杀个位：kill-ones 只绿个位 3", hits("1 3 8", D, "kill-ones"), ["3"]);
check("杀一码：kill-one 绿开奖三位出现的数字", hits("353", D, "kill-one"), ["3", "5", "3"]);
check("两胆：danz 两位按数字命中", hits("53", D, "danz"), ["5", "3"]);
check("三位推荐：danz 三位逐位对标", hits("353", D, "danz"), ["3", "5", "3"]);
check("三位推荐：danz 逐位不对应则不绿", hits("533", D, "danz"), ["3"]);
check("四位以上：danz 按数字命中", hits("1568", D, "danz"), ["5"]);
check("两位对子：pick-pair 命中开奖两位无序对", hits("15,23,35", D, "pick-pair"), ["3", "5"]);
check("两位对子：kill-paird 按有序直选判定", hits("35,53", D, "kill-paird"), ["3", "5", "5", "3"]);
check("两位对子：kill-paird 逆序不绿", hits("34,53", D, "kill-paird"), ["5", "3"]);
check("形态串：kill-prime 不标绿", hits("质合质", D, "kill-prime"), []);
check("标点分段不造成绿字偏移", hits("15,32", D, "kill-tens"), ["5"]);
check("未开奖期不标绿", G.buildGreenOverlay("353", null, "danz"), null);
check("逐位对标优先（三位逐位命中）", hits("353", D, "danz"), ["3", "5", "3"]);
check("判定✅但逐位0命中→不定位兜底绿字", hits("518", D, "danz"), ["5"]);
check("判定✅但逐位0命中→空格分段兜底", hits("1 5 8 9", D, "danz"), ["5"]);
check("判定✕空格分段→0绿字", hits("1 8 7 9", D, "danz"), []);
check("判定✕（无任何数字命中开奖三位）→0绿字", hits("187", D, "danz"), []);

// 列口径映射：原有 13 页 + 全站新页
const doc = (id, cols) => ({ id, columns: ["编号", ...cols, "统计"] });
check("第1页 danz 口径仍在", G.greenKindForColumn(doc("01-10数字系列/01.docx", ["陈华"]), 1), "danz");
check("第9页两胆 danz", G.greenKindForColumn(doc("数字两胆/两胆1.docx", ["凉山"]), 1), "danz");
check("第11页跨1 kill-span", G.greenKindForColumn(doc("跨尾系列/跨1.docx", ["大"]), 1), "kill-span");
check("第17页彩SW kill-tail（v160 覆盖）", G.greenKindForColumn(doc("跨尾系列/彩SW.docx", ["丹青"]), 1), "kill-tail");
check("第18页彩SK kill-span（v160 覆盖）", G.greenKindForColumn(doc("跨尾系列/彩SK.docx", ["丹青"]), 1), "kill-span");
check("第19页澳SW kill-tail", G.greenKindForColumn(doc("跨尾系列/澳SW.docx", ["泰恒"]), 1), "kill-tail");
check("第20页澳SK kill-span", G.greenKindForColumn(doc("跨尾系列/澳SK.docx", ["上善"]), 1), "kill-span");
check("第23页 SH kill-one", G.greenKindForColumn(doc("字母系列/SH.docx", ["盘古"]), 1), "kill-one");
check("第24页百十个SH 按列名末字定位", G.greenKindForColumn({ id: "字母系列/百十个SH.docx", columns: ["编号", "金海百", "金海十", "金海个"] }, 3), "kill-ones");
check("第26页连连按列名混合口径", G.greenKindForColumn({ id: "其他/连连.docx", columns: ["编号", "兰姐百", "大地主"] }, 2), "kill-pair");
check("第27页五组胆码列 danz", G.greenKindForColumn({ id: "其他/五组.docx", columns: ["编号", "胆码", "03469"] }, 1), "danz");
check("第27页五组组号列排除", G.greenKindForColumn({ id: "其他/五组.docx", columns: ["编号", "胆码", "03469"] }, 2), null);
const KILL36 = { id: "智能推荐/智杀.docx", columns: ["期号", "杀跨·3码", "杀3跨", "杀跨·4码", "和尾·3码", "杀3尾", "和尾·4码", "50大底"] };
check("第36页杀跨·3码 kill-span", G.greenKindForColumn(KILL36, 1), "kill-span");
check("第36页杀3跨 kill-span", G.greenKindForColumn(KILL36, 2), "kill-span");
check("第36页杀跨·4码 kill-span", G.greenKindForColumn(KILL36, 3), "kill-span");
check("第36页和尾·3码 kill-tail", G.greenKindForColumn(KILL36, 4), "kill-tail");
check("第36页杀3尾 kill-tail", G.greenKindForColumn(KILL36, 5), "kill-tail");
check("第36页和尾·4码 kill-tail", G.greenKindForColumn(KILL36, 6), "kill-tail");
check("第36页50大底不叠逐字符覆盖层", G.greenKindForColumn(KILL36, 7), null);
check("第34页质合排除", G.greenKindForColumn(doc("其他/质合.docx", ["质"]), 1), null);
check("统计列不标绿", G.greenKindForColumn(doc("跨尾系列/跨1.docx", ["大"]), 2), null);

// 与 predictions feed 的 kind 一致性（含图带页 v160 覆盖）
const feed = JSON.parse(fs.readFileSync(path.join(ROOT, "data/predictions/latest.json"), "utf8"));
const override = {
  "跨尾系列/彩SW.docx": "kill-tail", "跨尾系列/彩SK.docx": "kill-span",
  "跨尾系列/澳SW.docx": "kill-tail", "跨尾系列/澳SK.docx": "kill-span",
};
const docs = JSON.parse(fs.readFileSync(path.join(ROOT, "data/documents.json"), "utf8"));
let mismatch = 0, checkedCols = 0;
for (const page of docs.slice(0, 36)) {
  const cells = (feed.documents[page.id] || {}).cells || {};
  for (let ci = 1; ci < page.columns.length; ci += 1) {
    const cname = String(page.columns[ci] ?? "").trim();
    const cell = cells[cname];
    if (!cell || !cell.kind) continue;
    const expected = override[page.id] || (["table", "pos"].includes(cell.kind) ? "danz" : cell.kind);
    const actual = G.greenKindForColumn(page, ci);
    checkedCols += 1;
    if (actual !== expected) {
      mismatch += 1;
      console.error(`  ✗ kind 不一致 ${page.id} ${cname}: ${actual} != ${expected}`);
    }
  }
}
check(`feed 口径一致（${checkedCols} 列）`, mismatch, 0);

// 全库逐格审计：凡口径命中开奖结果者，覆盖层必须含绿字
const index = JSON.parse(fs.readFileSync(path.join(ROOT, "data/daily/index.json"), "utf8"));
const draw3 = new Map();
for (const r of index.records || []) {
  const d = (r.numbers || []).map(String);
  if (d.length !== 3) continue;
  const tail3 = String(r.issue).replace(/\D/g, "").slice(-3).padStart(3, "0");
  draw3.set(tail3, d);
  draw3.set(String(Number(tail3)), d);
}
// 历史手工 marks 与当期开奖口径无交集的例外（号码保真铁律：不假绿、不回改 marks）
// v130：键用「期号|列名」不绑页码，作者跨页搬移后仍稳定命中
const KNOWN_MARK_EXCEPTIONS = new Set([
  "332|胆码", "314|猪八戒", "336|猪八戒",
]);
let expectedGreen = 0, actualGreen = 0, errors = 0, rightDanz = 0, rightDanzNoGreen = 0;
for (const page of docs.slice(0, 36)) {
  for (let ri = 0; ri < page.rows.length; ri += 1) {
    const row = page.rows[ri];
    const tail = String(row[0] ?? "").replace(/\D/g, "").slice(-3);
    const draw = draw3.get(tail) || draw3.get(String(Number(tail)));
    if (!draw) continue;
    for (let ci = 1; ci < page.columns.length; ci += 1) {
      const kind = G.greenKindForColumn(page, ci);
      if (!kind) continue;
      const value = String(row[ci] ?? "").trim();
      if (!value) continue;
      const want = G.greenDigitHits(value, draw, kind).filter(Boolean).length;
      const ov = G.buildGreenOverlay(value, draw, kind);
      const got = ov ? ov.children.filter((c) => c.classList.contains("is-hit")).length : 0;
      expectedGreen += want; actualGreen += got;
      if (want !== got) { errors += 1; console.error(`  ✗ 全库遗漏 ${page.id} 行${tail} 列${page.columns[ci]}`); }
      if ((kind === "danz" || kind === "pick-sumtail")
        && (page.marks?.[ri] || [])[ci] === "right") {
        rightDanz += 1;
        if (!got && !KNOWN_MARK_EXCEPTIONS.has(`${tail}|${page.columns[ci]}`)) {
          rightDanzNoGreen += 1;
          console.error(`  ✗ 判定✅但无绿字 ${page.id} 行${tail} 列${page.columns[ci]} 值${value}`);
        }
      }
    }
  }
}
check("全库 3D 作者格应绿 = 实绿", actualGreen, expectedGreen);
check("全库 3D 作者格标绿遗漏数", errors, 0);
check(`推荐号类判定✅必有绿字（${rightDanz} 格）`, rightDanzNoGreen, 0);
if (expectedGreen < 4900) { failed += 1; console.error(`  ✗ 全库应绿码数异常偏低：${expectedGreen}`); }
total += 1;

// 第36页智杀专项：6 列杀跨/杀尾逐码标绿 +「50大底」命中组选整格绿字
const kill36Page = docs[35];
let kill36Green = 0, bottom50Hit = 0;
for (let ri = 0; ri < kill36Page.rows.length; ri += 1) {
  const row = kill36Page.rows[ri];
  const tail = String(row[0] ?? "").replace(/\D/g, "").slice(-3);
  const draw = draw3.get(tail) || draw3.get(String(Number(tail)));
  if (!draw) continue;
  for (let ci = 1; ci <= 6; ci += 1) {
    const value = String(row[ci] ?? "").trim();
    if (!value) continue;
    const ov = G.buildGreenOverlay(value, draw, G.greenKindForColumn(kill36Page, ci));
    kill36Green += ov ? ov.children.filter((c) => c.classList.contains("is-hit")).length : 0;
  }
  const b50 = String(row[7] ?? "").trim();
  if (!b50) continue;
  const drawSet = [...new Set(draw.map(String))].sort().join("");
  if (/[,，、]/.test(b50)) {
    const list = b50.split(/[,，、\s]+/).filter(Boolean)
      .map((item) => [...new Set(String(item).padStart(3, "0").split(""))].sort().join(""));
    if (list.includes(drawSet)) bottom50Hit += 1;
  } else {
    const hitSet = [...new Set(b50.replace(/\D/g, "").split(""))].sort().join("");
    if (hitSet && hitSet === drawSet) bottom50Hit += 1;
  }
}
check("第36页杀跨/杀尾逐码标绿生效", kill36Green > 0, true);
check("第36页50大底命中组选可绿", bottom50Hit > 0, true);
check("第36页50大底整格绿字样式", /\.cell-input\.is-bottom50-hit\s*\{[^}]*color:\s*var\(--hit-green,\s*#0f7b3f\)/.test(css), true);

// 双色球全站胆码预测页 + 多码杀号页逐格审计（2026-12-26 曲扬定「均采用绿码显示，规则同上」）
const ssqHistory = JSON.parse(fs.readFileSync(path.join(ROOT, "data/daily/ssq-history.json"), "utf8"));
const ssqRedByTail = new Map(), ssqBlueByTail = new Map();
for (const d of ssqHistory.draws || []) {
  const tail = String(Number(String(d.tail || d.issue).slice(-3)));
  ssqRedByTail.set(tail, (d.red || []).map((x) => String(Number(x)).padStart(2, "0")));
  ssqBlueByTail.set(tail, String(Number(d.blue)).padStart(2, "0"));
}
let ssqExpectedGreen = 0, ssqActualGreen = 0, ssqMissing = 0, ssqPages = new Set();
let ssqScopePages = new Set();
let ssqDanRight = 0, ssqDanRightNoGreen = 0;
for (let pi = 36; pi < docs.length; pi += 1) {
  const page = docs[pi];
  for (let ri = 0; ri < page.rows.length; ri += 1) {
    const row = page.rows[ri];
    const tail = String(Number(String(row[0] ?? "").replace(/\D/g, "").slice(-3)));
    for (let ci = 1; ci < page.columns.length; ci += 1) {
      const scope = G.ssqGreenScope(page, ci);
      if (!scope) continue;
      ssqScopePages.add(page.id);
      const value = String(row[ci] ?? "").trim();
      if (!value) continue;
      const drawn = scope === "blue"
        ? (ssqBlueByTail.has(tail) ? [ssqBlueByTail.get(tail)] : null)
        : (ssqRedByTail.get(tail) || null);
      const ov = G.buildSsqHitOverlay(value, drawn);
      const got = ov ? ov.children.filter((c) => c.classList.contains("is-hit")).length : 0;
      const drawSet = new Set((drawn || []).map((b) => String(Number(b)).padStart(2, "0")));
      const want = value.split(/\s+/).filter(Boolean)
        .filter((seg) => drawSet.has(String(Number(seg.match(/\d{1,2}/)?.[0] ?? 0)).padStart(2, "0"))).length;
      ssqExpectedGreen += want; ssqActualGreen += got;
      if (want !== got) { ssqMissing += 1; console.error(`  ✗ 双色球遗漏 ${page.id} 行${tail} 列${page.columns[ci]}`); }
      if (got) ssqPages.add(page.id);
      const isDan = page.ssqKillAuthors?.kind === "dan" || page.ssqSection?.kind === "dan3"
        || !!page.ssqExperts || !!page.ssqRedDan || !!page.ssqGroup;
      if (isDan && (page.marks?.[ri] || [])[ci] === "right") {
        ssqDanRight += 1;
        if (!got) { ssqDanRightNoGreen += 1; console.error(`  ✗ 双色球胆码判✅无绿字 ${page.id} 行${tail} 列${page.columns[ci]}`); }
      }
    }
  }
}
check("双色球全站逐格应绿 = 实绿", ssqActualGreen, ssqExpectedGreen);
check("双色球全站标绿遗漏数", ssqMissing, 0);
check("双色球胆码判✅必有绿字", ssqDanRightNoGreen, 0);
// 动态结构校验：全部纳入 ssqGreenScope 的页都应有绿码，不写死页数（页数随删页/开奖分布变化）
check("双色球绿码覆盖全部胆码/多码杀号页",
  ssqScopePages.size >= 40 && ssqPages.size === ssqScopePages.size, true);
if (ssqExpectedGreen < 5000) { failed += 1; console.error(`  ✗ 双色球应绿码数异常偏低：${ssqExpectedGreen}`); }
total += 1;

// 中奖数字显示方案（2026-12-26 定案：同色系翠绿 + 800 加粗，纯字色无框无底）
check("中奖绿字主题变量 #0f7b3f", /--hit-green:\s*#0f7b3f/.test(css), true);
check("中奖绿字同色系翠绿", /\.chenhua-hit-digit\.is-hit\s*\{[^}]*color:\s*var\(--hit-green,\s*#0f7b3f\)/.test(css), true);
check("中奖绿字加粗 800", /\.chenhua-hit-digit\.is-hit\s*\{[^}]*font-weight:\s*800/.test(css), true);
check("中奖绿字无框无底无阴影", !/\.chenhua-hit-digit\.is-hit\s*\{[^}]*(background|box-shadow|border|text-shadow)/.test(css), true);
check("全站命中绿三处统一色值", (css.match(/color:\s*var\(--hit-green,\s*#0f7b3f\)/g) || []).length >= 3, true);
check("覆盖层允许长串折行", /\.chenhua-hit-overlay\s*\{[^}]*flex-wrap:\s*wrap/.test(css), true);

// 双色球视觉收口（2026-12-26 曲扬定「中奖号码显示绿色即可，数字字号不变，
// 其余同组号码不必特殊显示，保持页面和谐，杀号列的号码也只显示绿色即可，不必改变字体字号」）
const ssqOv = G.buildSsqHitOverlay("22 33 04 09 11", ["22", "09", "33"]);
check("双色球覆盖层带 ssq-hit-overlay 类", ssqOv.className.includes("ssq-hit-overlay"), true);
check("双色球保留原空格片段", ssqOv.children.filter((c) => !c.className && /^\s+$/.test(c.textContent)).length, 4);
check("双色球只绿命中号码", ssqOv.children.filter((c) => c.classList.contains("is-hit")).map((c) => c.textContent), ["22", "33", "09"]);
check("双色球同组非命中号码不特殊显示", ssqOv.children.filter((c) => c.className === "chenhua-hit-digit" && !c.classList.contains("is-hit")).map((c) => c.textContent), ["04", "11"]);
check("双色球绿字命中只改颜色", /td \.chenhua-hit-overlay\.ssq-hit-overlay \.chenhua-hit-digit\.is-hit\s*\{[^}]*color:\s*var\(--hit-green,\s*#0f7b3f\)/.test(css), true);
check("双色球绿字继承字体字号字重", /\.ssq-hit-overlay \.chenhua-hit-digit(?:\.is-hit)?\s*\{[^}]*font:\s*inherit/.test(css), true);
check("双色球绿字不改字重", !/td \.chenhua-hit-overlay\.ssq-hit-overlay \.chenhua-hit-digit\.is-hit\s*\{[^}]*font-weight/.test(css), true);
check("双色球绿字无框无底无阴影", !/td \.chenhua-hit-overlay\.ssq-hit-overlay \.chenhua-hit-digit\.is-hit\s*\{[^}]*(background|box-shadow|border|text-shadow)/.test(css), true);
check("双色球覆盖层继承 input 原排版", source.includes("function inheritSsqOverlayTypography(overlay, input)"), true);
check("双色球挂载先继承后隐藏原文", source.includes("appendGreenOverlay(cell, input, ssqOverlay);"), true);
check("双色球统计格同样只改颜色", source.includes('overlay.classList.add("ssq-hit-overlay");'), true);

console.log(`\n全站中奖数字标绿 ${total - failed}/${total} 项全通过（3D 作者格应绿 ${expectedGreen} 码，0 遗漏，核对 ${checkedCols} 列口径）`);
process.exit(failed ? 1 : 0);
