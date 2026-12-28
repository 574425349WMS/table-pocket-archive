const STORAGE_KEY = "table-archive-reader-v1";
const NUMBERING_MIGRATION_KEY = "table-archive-reader-shared-row-numbering-v1";
const BACKUP_FORMAT = "table-archive-reader-backup";
const MAX_ROWS_PER_DOCUMENT = 200;
const MAX_SEARCH_RESULTS = 80;
const STATISTICS_COLUMN = "统计";
// v48 起默认只保留前 25 行，其余折叠；换 key 是为了让旧版「显示全部」的偏好
// 不覆盖新的日常规则，用户仍可用表格右上角的按钮切回全量。
const COMPACT_MODE_KEY = "table-archive-reader-compact-v2";
const COMPACT_VISIBLE_ROWS = 25;
const SAVE_DEBOUNCE_MS = 350;
const STATE_DB = "table-archive-reader-state";
const STATE_STORE = "state";
const STATE_KEY = "documents";
const PREDICTION_FEED_URL = "./data/predictions/latest.json";
const PREDICTION_STATE_KEY = "table-archive-reader-predictions-v1";

// 统计列：整行数字按出现次数汇总。
// 尾跨/杀号页保留 1 个、并列时最多 2 个；胆码页保留前 3 个、并列时最多 4 个。
const KILL_STAT_DOCUMENTS = new Set([
  "跨尾系列/跨1.docx", "跨尾系列/跨2.docx", "跨尾系列/尾1.docx", "跨尾系列/尾2.docx",
  "跨尾系列/二跨1.docx", "跨尾系列/二跨2.docx", "跨尾系列/二尾1.docx", "跨尾系列/二尾2.docx",
  "跨尾系列/二尾3.docx", "跨尾系列/定跨.docx", "跨尾系列/定尾.docx",
  "字母系列/SH.docx", "字母系列/百十个SH.docx",
  "其他/西.docx", "其他/果.docx", "其他/果2.docx",
  "跨尾系列/彩SW.docx", "跨尾系列/澳SW.docx",
  "跨尾系列/彩SK.docx", "跨尾系列/澳SK.docx",
]);
const STAT_BASE_COUNT = { kill: 1, dan: 3, dan2: 2, pick: 4 };
const STAT_MAX_COUNT = { kill: 2, dan: 4, dan2: 3, pick: 5 };
// S10-1 专用：按「球」而不是按「位」统计，取本行出现 ≥2 次的重复号最多 3 个，
// 再与当期双色球红球比对，对得上就是对。编号 → 红球由 ssq-history 灌进来。
const SSQ_REPEAT_MODE = "ssq-repeat";
const SSQ_REPEAT_LIMIT = 3;
// S14 胆码页（2026-12-14 用户定）：重复胆码次数排序，单元格显示「号码×次数」。
// 2026-12-18 起 S14 页随停更沉底重排（页 id 会重编），限额改按页元数据
// ssqKillAuthors.danCount 动态取（三胆3、五/七胆5），不再按页 id 写死。
const SSQ_REPEAT_LIMIT_BY_DAN_COUNT = { 3: 3, 5: 5, 7: 5 };
function ssqRepeatLimit(archiveDocument) {
  const danCount = Number(archiveDocument?.ssqKillAuthors?.danCount ?? 0);
  return SSQ_REPEAT_LIMIT_BY_DAN_COUNT[danCount] || SSQ_REPEAT_LIMIT;
}
const ssqDrawsByTail = new Map();
const ssqBlueByTail = new Map(); // S8 杀号公式要用上期蓝球（兰 / 兰尾）
let ssqLatestTail = ""; // 最新一期对应的行号（编号），只有这一行做「前 5 期重号」标红
// 定跨/定尾页：作者给的是 4-5 个「看好」的号码，汇总也保留 4-5 个
const PICK_STAT_DOCUMENTS = new Set(["跨尾系列/定跨.docx", "跨尾系列/定尾.docx"]);
// 形态页（22 页）：录的是「合质合」「偶奇偶」「03,06」这类形态串，按数字频次汇总会失真，
// 这一页的统计列只留空并给出说明，不参与汇总。
const FORM_STAT_DOCUMENTS = new Set(["其他/连连.docx", "其他/质合.docx"]);
// 数字两胆页（2026-12-18 曲扬定）：统计口径 2-3 胆、2 胆为主（基 2、平手扩 3）
const DAN2_STAT_DOCUMENTS = new Set(["数字两胆/两胆1.docx", "数字两胆/两胆2.docx"]);
// 第 31 页「质合」：15 组两字状态（大小 / 大奇 / … / 质合），每组两格，共 30 个状态格。
// 状态字表示三位开奖号的「全形态」；命中就在该格打对号 ✓，不命中留空。
// 大 = 56789 全大，小 = 01234 全小；质 = {1,2,3,5,7}，合 = {0,4,6,8,9}，1 算质。
// 表头分组照 WPS「质合表.docx」：15 个两字组名，每组跨两列，下面再分两格（组名的两个字）。
// 组名只用于显示，不进入 documents.json，避免改动数据结构、云端同步和备份校验。
const SHAPE_GROUP_LABELS = [
  "大小", "大奇", "大偶", "大质", "大合",
  "小奇", "小偶", "小质", "小合",
  "奇偶", "奇质", "奇合", "偶质", "偶合", "质合",
];
const SHAPE_DOCUMENT_ID = "其他/质合.docx";
const SHAPE_CHECK = "✓";
// v53 写过「√」；升到对号后仍把它当作自动值，才能在用户浏览器里平滑替换，不误判为手工录入。
const SHAPE_LEGACY_CHECKS = new Set(["√"]);
const SHAPE_STATE_SETS = {
  大: "56789",
  小: "01234",
  奇: "13579",
  偶: "02468",
  质: "12357",
  合: "04689",
};
// v56 起 S 系列页（导入/目录第二段）用双色球开奖号；按 id 属性判定，不绑页码。红球从左到右六位，
// 每一位都有两种等价叫法：字母 A–F 与序号 1–6。
// **以后所有计算公式都必须通过 SSQ_SLOT_INDEX 把这两种写法归一到同一位序（0–5）**，
// 不允许再另起一套位置编号；蓝球固定叫「蓝」，不进红球位序。
const SSQ_RED_SLOTS = [
  { letter: "A", number: "1" },
  { letter: "B", number: "2" },
  { letter: "C", number: "3" },
  { letter: "D", number: "4" },
  { letter: "E", number: "5" },
  { letter: "F", number: "6" },
];
const SSQ_SLOT_INDEX = new Map(
  SSQ_RED_SLOTS.flatMap((slot, index) => [
    [slot.letter, index], [slot.number, index],
    [slot.letter.toLowerCase(), index],
  ]),
);
const SSQ_BLUE_LABEL = "蓝";

// S1（第 32 页）历史开奖表：编号 105 起 = 2026105 期。
// 数据由 scripts/fetch_ssq_history.py 从新浪走势图抓取、scripts/import_ssq_s1.py 写入
// documents.json；网页端再按同一份 data/daily/ssq-history.json 增量同步，
// 只覆盖「空格」或「上次自动写入值」，手工录入永远优先（SSQ_HISTORY_STATE_KEY 记账）。
const SSQ_S1_ID = "导入/S1.docx";
const SSQ_HISTORY_URL = "./data/daily/ssq-history.json";
const SSQ_HISTORY_STATE_KEY = "table-archive-reader-ssq-history-v1";
const SSQ_HISTORY_COLUMNS = [
  { key: "open", column: 1, value: (draw) => draw.red.join(" ") },
  { key: "blue", column: 4, value: (draw) => draw.blue },
  { key: "span", column: 5, value: (draw) => draw.span },
  { key: "sum", column: 6, value: (draw) => draw.sum },
];
// S9-1/2/3（第 44–46 页）与 S10-1/2（第 47–48 页）走同一套增量同步：
// 号码和开奖号都在 JSON 里，网页端补号码的同时把对错标记一起补上。
const SSQ_S9_URL = "./data/daily/ssq-s9.json";
const SSQ_S9_STATE_KEY = "table-archive-reader-ssq-s9-v1";
const SSQ_EXPERTS_URL = "./data/daily/ssq-experts.json";
const SSQ_EXPERTS_STATE_KEY = "table-archive-reader-ssq-experts-v1";
// S2（分组计数）/ S3（跨度预测）：全部由开奖号派生，跟 S1 历史同步一起跑
const SSQ_DERIVED_STATE_KEY = "table-archive-reader-ssq-derived-v1";
let drawRecords = new Map();

// ---------------------------------------------------------------- 网页改动回写（维护端可见）
// 用户在电脑/手机浏览器里的手工录入，除了照常存 localStorage + IndexedDB 之外，
// 再往云端写一条「格子级变更流水」，维护端随时可查、可据此继续加工表格。
// 云端只是旁路：CDN 不可达、断网、写失败都不影响录入，失败批次留到下次重试。
const CLOUD_PUBLIC_CONFIG = {
  endpoint: "https://table-pocket.app.workbuddy.host",
  oauthRelayBaseUrl: "https://www.workbuddy.cn/v2/as/genie-baas/oauth",
  publishableKey: "wbpk_nof8jvZtoh8P9QLi5jiniu_DlKL2PLbQ87l0IZv7gie5UofXHC8lfnr",
};
const CLOUD_EDITS_TABLE = "browser_edits";
let archiveSource = "static"; // cloud = 读的是云端快照（免发版通道），static = 退回静态文件
const CLOUD_CLIENT_KEY = "table-archive-reader-cloud-client-v1";
const CLOUD_FLUSH_MS = 1200;
let cloudDatabase = null;
let cloudPending = [];
let cloudFlushTimer = null;
let cloudSentCount = 0;
let cloudStatus = "idle"; // idle = 未连上；ok = 已同步；error = 上报失败待重试
let cloudInitTimer = null;
let cloudInitAttempts = 0;
let cloudRetryTimer = null;
const cloudColumnTimers = new Map(); // 列名逐字输入时按列去抖，只上报最终值
const CLOUD_MAX_PENDING = 500; // 断网时先攒着，连上后补发，避免录了却没上报

function cloudClientId() {
  try {
    let id = window.localStorage.getItem(CLOUD_CLIENT_KEY);
    if (!id) {
      id = window.crypto?.randomUUID?.()
        || `c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      window.localStorage.setItem(CLOUD_CLIENT_KEY, id);
    }
    return id;
  } catch (error) {
    return "unknown-device";
  }
}

function initCloudSync() {
  const factory = window.WorkBuddyCloud?.createWorkBuddyCloud;
  if (typeof factory !== "function") {
    // SDK 还没到（CDN 慢或首次加载）：本地录入照常，稍后重试直到连上
    cloudStatus = "idle";
    if (cloudInitAttempts < 20) {
      cloudInitAttempts += 1;
      window.clearTimeout(cloudInitTimer);
      cloudInitTimer = window.setTimeout(initCloudSync, Math.min(400 * cloudInitAttempts, 3000));
    }
    return;
  }
  try {
    const client = factory({
      endpoint: CLOUD_PUBLIC_CONFIG.endpoint,
      oauthRelayBaseUrl: CLOUD_PUBLIC_CONFIG.oauthRelayBaseUrl,
      publishableKey: CLOUD_PUBLIC_CONFIG.publishableKey,
    });
    cloudDatabase = client.database;
    cloudStatus = cloudPending.length ? "idle" : "ok";
    if (cloudPending.length) {
      flushCloudEdits();
    }
  } catch (error) {
    cloudDatabase = null;
    cloudStatus = "error";
  }
  updateSaveStatus();
}

/** 一条变更：kind = cell / column / mark；note 记期号或说明，便于维护端定位。 */
function queueCloudEdit(change) {
  cloudPending.push({
    client_id: cloudClientId(),
    page_id: String(change.pageId ?? ""),
    row_index: Number.isInteger(change.rowIndex) ? change.rowIndex : -1,
    column_index: Number.isInteger(change.columnIndex) ? change.columnIndex : -1,
    value: String(change.value ?? ""),
    kind: String(change.kind ?? "cell"),
    note: String(change.note ?? ""),
  });
  if (cloudPending.length > CLOUD_MAX_PENDING) {
    cloudPending.splice(0, cloudPending.length - CLOUD_MAX_PENDING);
  }
  if (cloudDatabase) {
    window.clearTimeout(cloudFlushTimer);
    cloudFlushTimer = window.setTimeout(flushCloudEdits, CLOUD_FLUSH_MS);
  } else {
    initCloudSync();
  }
}

/** 列名逐字输入：按「页 + 列」去抖 600ms，只把最终值上报一次。 */
function queueCloudColumnEdit(archiveDocument, columnIndex) {
  const key = `${archiveDocument.id}#${columnIndex}`;
  window.clearTimeout(cloudColumnTimers.get(key));
  cloudColumnTimers.set(key, window.setTimeout(() => {
    cloudColumnTimers.delete(key);
    recordColumnEdit(archiveDocument, columnIndex);
    queueCloudEdit({
      pageId: archiveDocument.id,
      rowIndex: -1,
      columnIndex,
      value: archiveDocument.columns[columnIndex] ?? "",
      kind: "column",
      note: "列名",
    });
  }, 600));
}

/**
 * 本机列名改动账本：云同步（mergeWithCloud）默认以云端列名为准，
 * 用户亲手改过的列名会被每次发布后的「一键同步」冲掉
 * （2026-11-09 用户反馈「S6/S7 改名又是没存上」）。
 * 账本记下用户改过的「页|列」最终值，同步时这些列本机优先；
 * 维护端按 browser_edits 把同样的值并回云端后，两边自然一致。
 */
const COLUMN_EDITS_KEY = "table-archive-reader-column-edits-v1";

function loadColumnEdits() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(COLUMN_EDITS_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    return {};
  }
}

function recordColumnEdit(archiveDocument, columnIndex) {
  if (!archiveDocument || !Number.isInteger(columnIndex) || columnIndex < 0) {
    return;
  }
  const edits = loadColumnEdits();
  edits[`${archiveDocument.id}|${columnIndex}`] =
    String(archiveDocument.columns[columnIndex] ?? "");
  try {
    window.localStorage.setItem(COLUMN_EDITS_KEY, JSON.stringify(edits));
  } catch (error) {
    // 存不进就算了，只是少一层本机保护
  }
}

async function flushCloudEdits() {
  window.clearTimeout(cloudFlushTimer);
  cloudFlushTimer = null;
  if (!cloudDatabase || !cloudPending.length) {
    return;
  }
  const batch = cloudPending.splice(0, 100);
  try {
    const { error } = await cloudDatabase.from(CLOUD_EDITS_TABLE).insert(batch);
    if (error) {
      cloudPending.unshift(...batch);
      cloudStatus = "error";
      scheduleCloudRetry();
      return;
    }
    const firstBatch = cloudSentCount === 0;
    cloudSentCount += batch.length;
    cloudStatus = cloudPending.length ? "idle" : "ok";
    if (firstBatch) {
      showToast("网页录入已同步给维护端，后续修改会持续同步");
    }
    if (cloudPending.length) {
      window.clearTimeout(cloudFlushTimer);
      cloudFlushTimer = window.setTimeout(flushCloudEdits, 200);
    }
  } catch (error) {
    cloudPending.unshift(...batch);
    cloudStatus = "error";
    scheduleCloudRetry();
  }
  updateSaveStatus();
}

/** 上报失败（断网 / 网关抖动）时 5 秒后重试，录入数据仍留在本地并排队。 */
function scheduleCloudRetry() {
  if (cloudRetryTimer) {
    return;
  }
  cloudRetryTimer = window.setTimeout(() => {
    cloudRetryTimer = null;
    flushCloudEdits();
  }, 5000);
}

// 统计列的对错判定口径：整行汇总值按页面类型换算成对应判定方式，
// 与单元格里的 ✓/✕ 保持同一套规则（尾跨比跨度/和值尾，杀号看是否杀中）。
const STAT_JUDGE_KINDS = new Map([
  ["跨尾系列/跨1.docx", "kill-span"],
  ["跨尾系列/跨2.docx", "kill-span"],
  ["跨尾系列/二跨1.docx", "kill-span"],
  ["跨尾系列/二跨2.docx", "kill-span"],
  ["跨尾系列/定跨.docx", "pick-span"],
  ["跨尾系列/尾1.docx", "kill-tail"],
  ["跨尾系列/尾2.docx", "kill-tail"],
  ["跨尾系列/二尾1.docx", "kill-tail"],
  ["跨尾系列/二尾2.docx", "kill-tail"],
  ["跨尾系列/二尾3.docx", "kill-tail"],
  ["跨尾系列/定尾.docx", "pick-tail"],
  ["字母系列/SH.docx", "kill-one"],
  // 21 页每格是「百/十/个」三段，汇总后只剩数字，按「三位都不在汇总号里」判对
  ["字母系列/百十个SH.docx", "kill-one"],
  ["其他/西.docx", "kill-tens"],
  ["其他/果.docx", "kill-ones"],
  ["其他/果2.docx", "kill-hundreds"],
]);
// 百十个分列页（21 页）：每个作者拆成 百/十/个 三列，逐位判定「杀中该位即错」。
// 判定口径由 positionKinds 给出，顺序与 positionLabels 一一对应。
const POSITION_KINDS = ["kill-hundreds", "kill-tens", "kill-ones"];

let currentDraw = { issue: "", numbers: [] };
// 2026-12-01：3D 试机号 + 组三判定（牛彩网源，后端脚本落盘）。
// 试机号按「期号尾三位」建索引，供顶部开奖号卡片小字显示；
// 组三判定按第27页行编号索引，纯展示派生列，不写 documents.json。
const testNumbersByIssue = new Map();
let currentTestNumber = "";
const group3ByIssue = new Map();
const GROUP3_DOC_ID = "其他/五组.docx";

// 第 3 页作者「陈华」：三位推荐码逐位标绿，独胆命中两个指定位置中任一即绿。
// 规则与 scripts/chenhua_rebuild.py 完全同源，标绿与对错判定共用一次计算。
const CHENHUA_DOC_ID = "01-10数字系列/03.docx";
const CHENHUA_COLUMN = "陈华";

// 第 1—8 页、第 31—35 页（用户最初第 3 条点名的 13 页）：作者推荐号按开奖号
// 百/十/个逐位标绿。三位码逐位对标；四位及以上按数字命中标绿，不对应位置。
const RECOMMEND_HIGHLIGHT_DOCS = new Set([
  "01-10数字系列/01.docx", "01-10数字系列/02.docx", "01-10数字系列/03.docx",
  "01-10数字系列/04.docx", "01-10数字系列/05.docx", "01-10数字系列/06.docx",
  "01-10数字系列/07.docx", "01-10数字系列/08.docx",
  "字母系列/SD1.docx", "字母系列/SD2.docx",
  "其他/天外.docx", "其他/神话.docx", "其他/大丰.docx",
  // 第45页智能胆码（2026-12-18 曲扬定）：六组胆码中奖数字逐码标绿，
  // 4/5 位数字串按数字命中开奖三位即绿，与 danz 判定同源。
  "智能推荐/智胆.docx",
]);

// 全站作者连错规则（2026-11-29 定案）：1 段黄、2 段红、3 段清退。
let authorStreakMap = {};   // { docId: { author: {level, segments} } }
let authorRetiredMap = {};  // { docId: [author, ...] }

function authorLevel(docId, authorName) {
  if (authorName === "陈华") {
    // 用户单独定案：所有作为作者名的「陈华」一律红字，优先于连错黄字
    return "chenhua";
  }
  const entry = authorStreakMap?.[docId]?.[String(authorName).trim()];
  return entry ? entry.level : "";
}

function isAuthorRetired(docId, authorName) {
  return (authorRetiredMap?.[docId] || []).includes(String(authorName).trim());
}

function isRetiredColumn(archiveDocument, columnIndex) {
  return isAuthorRetired(archiveDocument.id, archiveDocument.columns[columnIndex]);
}

/**
 * 陈华格子逐位命中：返回与每一位对应的布尔数组。
 * 三位码：首位独胆按 archiveDocument.chenhuaPositions 给的两个位置命中任一即绿，
 * 其余两位按对应位数逐位比对；四位及以上只按数字命中标绿，不对应位置。
 */
function chenhuaDigitHits(archiveDocument, issueTailValue, value, draw) {
  const digits = String(value ?? "").replace(/\D/g, "").split("").filter(Boolean);
  if (!digits.length || !Array.isArray(draw) || draw.length !== 3) {
    return [];
  }
  const positions = archiveDocument?.chenhuaPositions?.[String(issueTailValue).padStart(3, "0")];
  if (digits.length === 3 && Array.isArray(positions) && positions.length === 2) {
    const hits = [false, false, false];
    for (const pos of positions) {
      if (Number.isInteger(pos) && pos >= 0 && pos < 3 && digits[0] === String(draw[pos]).trim()) {
        hits[0] = true;
      }
    }
    for (const index of [1, 2]) {
      if (digits[index] === String(draw[index]).trim()) {
        hits[index] = true;
      }
    }
    return hits;
  }
  const present = new Set(draw.map((digit) => String(digit).trim()));
  return digits.map((digit) => present.has(digit));
}

/** 陈华判定与标绿同源：任一位标绿 = 对，全不绿 = 错。 */
function judgeChenhua(archiveDocument, issueTailValue, value, draw) {
  if (!Array.isArray(draw) || draw.length !== 3 || !String(value ?? "").replace(/\D/g, "")) {
    return "";
  }
  return chenhuaDigitHits(archiveDocument, issueTailValue, value, draw).some(Boolean)
    ? MARK_RIGHT
    : MARK_WRONG;
}

/**
 * 通用推荐号逐位命中：返回与每一位对应的布尔数组，与 chenhuaDigitHits 的区别是
 * 不读 chenhuaPositions —— 纯按开奖号百/十/个位对标。
 * 三位码逐位对标；四位及以上按数字命中（不对应位置）；位数不足按数字命中兜底。
 */
function recommendDigitHits(value, draw) {
  const digits = String(value ?? "").replace(/\D/g, "").split("").filter(Boolean);
  if (!digits.length || !Array.isArray(draw) || draw.length !== 3) {
    return [];
  }
  if (digits.length === 3) {
    return digits.map((digit, index) => digit === String(draw[index]).trim());
  }
  const present = new Set(draw.map((digit) => String(digit).trim()));
  return digits.map((digit) => present.has(digit));
}

/* ===== 2026-12-26 曲扬定「排查所有数据，中奖数字显示绿色」：3D 全站作者格逐码标绿 =====
 * 口径与 data/predictions/latest.json 的 cells[列].kind + 图带页 KIND_OVERRIDE 一致，
 * 与 judgePrediction / statDigitHit 同源；只做展示覆盖层，不改号码、不改判定、不写数据。
 * 原 RECOMMEND_HIGHLIGHT_DOCS（1–8、31–35、智胆）行为保持不变。 */
const GREEN_KIND_BY_DOC = {
  "数字两胆/两胆1.docx": "danz",
  "数字两胆/两胆2.docx": "danz",
  "跨尾系列/跨1.docx": "kill-span",
  "跨尾系列/跨2.docx": "kill-span",
  "跨尾系列/二跨1.docx": "kill-span",
  "跨尾系列/彩SK.docx": "kill-span",
  "跨尾系列/澳SK.docx": "kill-span",
  "跨尾系列/定跨.docx": "pick-span",
  "跨尾系列/尾1.docx": "kill-tail",
  "跨尾系列/尾2.docx": "kill-tail",
  "跨尾系列/二尾1.docx": "kill-tail",
  "跨尾系列/彩SW.docx": "kill-tail",
  "跨尾系列/澳SW.docx": "kill-tail",
  "跨尾系列/定尾.docx": "pick-tail",
  "字母系列/SH.docx": "kill-one",
  "字母系列/BX.docx": "danz",
  "字母系列/SD1.docx": "danz",
  "字母系列/SD2.docx": "danz",
  "其他/西.docx": "kill-tens",
  "其他/果.docx": "kill-ones",
  "其他/果2.docx": "kill-hundreds",
  "其他/神话.docx": "danz",
  "智能推荐/智胆.docx": "danz",
};
// 列内混合口径（feed cells[列].kind 精确映射）
const GREEN_KIND_BY_COLUMN = {
  "其他/连连.docx": {
    "兰姐百": "kill-hundreds", "左岸百": "kill-hundreds",
    "兰姐十": "kill-tens", "左岸十": "kill-tens",
    "兰姐个": "kill-ones", "左岸个": "kill-ones",
    "大地主": "kill-pair", "光明(S)": "kill-pair",
    "园园": "kill-paird", "不良": "pick-pair",
    "连": "kill-prime", "飞越": "kill-prime",
    "留连": "kill-parity", "旗开": "kill-parity",
    "标哥": "kill-road",
  },
  "其他/五组.docx": { "胆码": "danz", "枸杞": "kill-tens", "老牛": "kill-hundreds" },
  // 猪八戒=[猪八戒]单挑两码和：任两位之和的个位落在候选里即中，与 sync_800820_zhubajie.py:judge_sumtail 同源
  "字母系列/SD2.docx": { "猪八戒": "pick-sumtail" },
  "其他/神话.docx": { "猪八戒": "pick-sumtail" },
  // 第36页智杀：杀跨/和尾候选码按开奖跨度/和值尾逐码标绿；「50大底」为单行长串，整格命中绿字另行处理
  "智能推荐/智杀.docx": {
    "杀跨·3码": "kill-span", "杀3跨": "kill-span", "杀跨·4码": "kill-span",
    "和尾·3码": "kill-tail", "杀3尾": "kill-tail", "和尾·4码": "kill-tail",
  },
};
// 非中奖数字展示区：质合页（✓ 形态）；第36页智杀自 2026-12-26 起纳入绿字机制（见 GREEN_KIND_BY_COLUMN）
const GREEN_EXCLUDE_DOCS = new Set(["其他/质合.docx"]);
const GREEN_EXCLUDE_COLUMNS = {
  "其他/五组.docx": new Set(["03469", "12589", "12450", "36789"]),
};

/** 两位组合是否命中开奖两位对（kill-paird 有序直选，其余无序）。 */
function greenPairHit(draw, kind, seg) {
  if (seg.length !== 2) return false;
  const nums = draw.map((item) => Number(String(item).trim()));
  const key = String(Number(seg)).padStart(2, "0");
  if (kind === "kill-paird") {
    for (let a = 0; a < 3; a += 1) {
      for (let b = 0; b < 3; b += 1) {
        if (a !== b && `${nums[a]}${nums[b]}` === key) return true;
      }
    }
    return false;
  }
  for (let a = 0; a < 3; a += 1) {
    for (let b = a + 1; b < 3; b += 1) {
      if ([nums[a], nums[b]].sort((x, y) => x - y).join("") === key) return true;
    }
  }
  return false;
}

/** 按列判定口径算出该格每个数字字符是否命中当期开奖结果。 */
function greenDigitHits(value, draw, kind) {
  const text = String(value ?? "");
  const digits = text.replace(/\D/g, "").split("").filter(Boolean);
  if (!digits.length || !Array.isArray(draw) || draw.length !== 3) {
    return [];
  }
  const nums = draw.map((item) => Number(String(item).trim()));
  if (nums.some((item) => !Number.isFinite(item))) {
    return [];
  }
  if (kind === "kill-prime" || kind === "kill-parity" || kind === "kill-road") {
    return digits.map(() => false);   // 形态 / 路数串没有可标绿的单个中奖数字
  }
  if (kind === "pick-pair" || kind === "pick-pair-anyorder" || kind === "kill-pair" || kind === "kill-paird") {
    const hits = [];
    for (const seg of text.split(/(\D+)/)) {
      const hit = /^\d+$/.test(seg) && greenPairHit(draw, kind, seg);
      for (let i = 0; i < seg.length; i += 1) if (/\d/.test(seg[i])) hits.push(hit);
    }
    return hits;
  }
  const span = Math.max(...nums) - Math.min(...nums);
  const tail = (nums[0] + nums[1] + nums[2]) % 10;
  const target = {
    "kill-span": span, "pick-span": span,
    "kill-tail": tail, "pick-tail": tail,
    "kill-hundreds": nums[0], "kill-tens": nums[1], "kill-ones": nums[2],
  }[kind];
  if (target !== undefined) {
    const t = String(target);
    return digits.map((digit) => digit === t);
  }
  if (kind === "kill-one") {
    const present = new Set(nums.map(String));
    return digits.map((digit) => present.has(digit));
  }
  // pick-sumtail：开奖三位任两位之和的个位集合，与 sync_800820_zhubajie.py:judge_sumtail 同源
  if (kind === "pick-sumtail") {
    const tails = new Set();
    for (let a = 0; a < 3; a += 1) {
      for (let b = a + 1; b < 3; b += 1) tails.add(String((nums[a] + nums[b]) % 10));
    }
    return digits.map((digit) => tails.has(digit));
  }
  // danz / table / pos / pick-bottom50 / pick-zuxuan：逐位对标优先（§16 百十个位口径），
  // 若整格判定 ✅（不定位命中开奖三位）却逐位 0 命中，则兜底按数字命中开奖三位标绿，
  // 保证「判定 ✅ 必有中奖数字绿字」，与 judgePrediction 同源（2026-12-26 纠正）。
  const positional = recommendDigitHits(digits.join(""), draw);
  if (positional.some(Boolean)) return positional;
  const present = new Set(nums.map(String));
  return digits.map((digit) => present.has(digit));
}

/** 与格内每个字符一一对应的标绿覆盖层，兼容两位对子与标点分段。 */
function buildGreenOverlay(value, draw, kind) {
  const text = String(value ?? "");
  if (!text.trim() || !Array.isArray(draw) || draw.length !== 3) {
    return null;
  }
  const isPair = kind === "pick-pair" || kind === "pick-pair-anyorder" || kind === "kill-pair" || kind === "kill-paird";
  const hits = greenDigitHits(value, draw, kind);
  if (!hits.length) return null;
  const overlay = document.createElement("div");
  overlay.className = "chenhua-hit-overlay";
  overlay.setAttribute("aria-hidden", "true");
  let anyHit = false;
  let di = 0;
  if (isPair) {
    for (const seg of text.split(/(\D+)/)) {
      const hit = /^\d+$/.test(seg) && greenPairHit(draw, kind, seg);
      for (const ch of seg) {
        const item = document.createElement("span");
        item.className = "chenhua-hit-digit";
        if (/\d/.test(ch) && hit) { item.classList.add("is-hit"); anyHit = true; }
        item.textContent = ch;
        overlay.append(item);
      }
    }
    return anyHit ? overlay : null;
  }
  for (const ch of text) {
    const item = document.createElement("span");
    item.className = "chenhua-hit-digit";
    const hit = /\d/.test(ch) ? !!hits[di++] : false;
    if (hit) { item.classList.add("is-hit"); anyHit = true; }
    item.textContent = ch;
    overlay.append(item);
  }
  return anyHit ? overlay : null;
}

/** 取 3D 作者格的标绿口径 kind；返回 null 表示该列不标绿。 */
function greenKindForColumn(archiveDocument, columnIndex) {
  const docId = String(archiveDocument?.id ?? "");
  if (GREEN_EXCLUDE_DOCS.has(docId)) return null;
  const columnName = String(archiveDocument?.columns?.[columnIndex] ?? "").trim();
  if (!columnName || columnName === "编号" || /^统计/.test(columnName)) return null;
  if ((GREEN_EXCLUDE_COLUMNS[docId] || new Set()).has(columnName)) return null;
  const byColumn = GREEN_KIND_BY_COLUMN[docId];
  if (byColumn && byColumn[columnName]) return byColumn[columnName];
  if (docId === "字母系列/百十个SH.docx") {
    if (columnName.endsWith("百")) return "kill-hundreds";
    if (columnName.endsWith("十")) return "kill-tens";
    if (columnName.endsWith("个")) return "kill-ones";
  }
  return GREEN_KIND_BY_DOC[docId] || (RECOMMEND_HIGHLIGHT_DOCS.has(docId) ? "danz" : null);
}

/** 给陈华格叠一层逐位标绿的只读覆盖层，编辑/存储仍走同一个 input。 */
function buildChenhuaOverlay(value, hits) {
  if (!String(value ?? "").trim() || hits.length === 0) {
    return null;
  }
  const overlay = document.createElement("div");
  overlay.className = "chenhua-hit-overlay";
  overlay.setAttribute("aria-hidden", "true");
  for (const [index, char] of String(value).split("").entries()) {
    const item = document.createElement("span");
    item.className = "chenhua-hit-digit";
    if (hits[index]) {
      item.classList.add("is-hit");
    }
    item.textContent = char;
    overlay.append(item);
  }
  return overlay;
}

const elements = {
  alertBanner: document.querySelector("#alertBanner"),
  alertText: document.querySelector("#alertText"),
  alertAction: document.querySelector("#alertAction"),
  addRowButton: document.querySelector("#addRowButton"),
  backupFile: document.querySelector("#backupFile"),
  cellTip: document.querySelector("#cellTip"),
  cellTipLabel: document.querySelector("#cellTipLabel"),
  cellTipValue: document.querySelector("#cellTipValue"),
  compactNote: document.querySelector("#compactNote"),
  compactToggle: document.querySelector("#compactToggle"),
  currentCategory: document.querySelector("#currentCategory"),
  currentDocument: document.querySelector("#currentDocument"),
  dataTable: document.querySelector("#dataTable"),
  directory: document.querySelector("#directory"),
  directoryCount: document.querySelector("#directoryCount"),
  dirSdBtn: document.querySelector("#dirSdBtn"),
  dirSsqBtn: document.querySelector("#dirSsqBtn"),
  floatDirectory: document.querySelector("#floatDirectory"),
  floatPageBadge: document.querySelector("#floatPageBadge"),
  floatCollapse: document.querySelector("#floatCollapse"),
  sidebarBackdrop: document.querySelector("#sidebarBackdrop"),
  sidebarPanel: document.querySelector("#sidebarPanel"),
  sidebarToggle: document.querySelector("#sidebarToggle"),
  toolToggle: document.querySelector("#toolToggle"),
  toolPanel: document.querySelector("#toolPanel"),
  toolBackdrop: document.querySelector("#toolBackdrop"),
  toolClose: document.querySelector("#toolClose"),
  documentPage: document.querySelector("#documentPage"),
  exportButton: document.querySelector("#exportButton"),
  fullscreenButton: document.querySelector("#fullscreenButton"),
  globalSearch: document.querySelector("#globalSearch"),
  importButton: document.querySelector("#importButton"),
  restoreSnapshotButton: document.querySelector("#restoreSnapshotButton"),
  floatNextPage: document.querySelector("#floatNextPage"),
  floatPrevPage: document.querySelector("#floatPrevPage"),
  nextPage: document.querySelector("#nextPage"),
  pageInput: document.querySelector("#pageInput"),
  pageMeta: document.querySelector("#pageMeta"),
  pageTitle: document.querySelector("#pageTitle"),
  pageTotal: document.querySelector("#pageTotal"),
  previousPage: document.querySelector("#previousPage"),
  rowCount: document.querySelector("#rowCount"),
  saveStatus: document.querySelector("#saveStatus"),
  syncChip: document.querySelector("#syncChip"),
  tableNextPage: document.querySelector("#tableNextPage"),
  tablePagerPosition: document.querySelector("#tablePagerPosition"),
  tablePrevPage: document.querySelector("#tablePrevPage"),
  searchCount: document.querySelector("#searchCount"),
  searchPanel: document.querySelector("#searchPanel"),
  searchResults: document.querySelector("#searchResults"),
  todayCard: document.querySelector("#todayCard"),
  todayHundred: document.querySelector("#todayHundred"),
  todayIssue: document.querySelector("#todayIssue"),
  todaySync: document.querySelector("#todaySync"),
  todayNote: document.querySelector("#todayNote"),
  todayDigits: document.querySelector("#todayCard .today-digits"),
  todayTestLine: document.querySelector("#todayTestLine"),
  todayTen: document.querySelector("#todayTen"),
  todayUnit: document.querySelector("#todayUnit"),
  ssqCard: document.querySelector("#ssqCard"),
  ssqBalls: document.querySelector("#ssqBalls"),
  ssqIssue: document.querySelector("#ssqIssue"),
  ssqNote: document.querySelector("#ssqNote"),
  ssqSync: document.querySelector("#ssqSync"),
  startNumber: document.querySelector("#startNumber"),
  tableBody: document.querySelector("#tableBody"),
  tableHead: document.querySelector("#tableHead"),
  tableHint: document.querySelector("#tableHint"),
  tableScroll: document.querySelector("#tableScroll"),
  tableTitle: document.querySelector("#tableTitle"),
  toast: document.querySelector("#toast"),
  zoomInButton: document.querySelector("#zoomInButton"),
  zoomOutButton: document.querySelector("#zoomOutButton"),
  zoomResetButton: document.querySelector("#zoomResetButton"),
};

let originalDocuments = [];
let documents = [];
let currentIndex = 0;
let dirty = false;
let numberingMigrationPerformed = false;
let toastTimer;
let pageZoom = 1;
let statisticsColumnMigrationPerformed = false;
// 百十个页版式升级（一位作者一格 → 百/十/个 三列）
let layoutMigrationPerformed = false;
let compactMode = true;
// v129 临时展开：点折叠条 / 搜索跳转后本次会话显示全部行，不改用户保存的 25 行偏好；
// 收起走表格下方的折叠浮窗，切页或刷新后自动回到日常 25 行。
let tempExpanded = false;
let renderedDocumentId = null;
let persistTimer;
let persistQueue = Promise.resolve();
let stateSavedAt = 0;
let storageAvailable = true;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// 同步提示是「常驻」的：保存状态之类的临时提示不能把它冲掉，
// 只有带 action 的调用（同步提示本身）或显式清除才会改写它。
let bannerLocked = false;

function setBanner(message, action = null) {
  if (bannerLocked && !action) {
    return;
  }
  bannerLocked = Boolean(action && action.label);
  const text = message || "";
  if (elements.alertText) {
    elements.alertText.textContent = text;
  } else {
    elements.alertBanner.textContent = text;
  }
  elements.alertBanner.hidden = !text;
  const button = elements.alertAction;
  if (!button) {
    return;
  }
  if (action && action.label) {
    button.textContent = action.label;
    button.hidden = false;
    button.onclick = (event) => {
      event.preventDefault();
      action.onClick();
    };
  } else {
    button.hidden = true;
    button.onclick = null;
  }
}

function showToast(message) {
  window.clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.add("is-visible");
  toastTimer = window.setTimeout(() => {
    elements.toast.classList.remove("is-visible");
  }, 3000);
}

function updateFullscreenButton() {
  const installedFullscreen = window.matchMedia("(display-mode: fullscreen)").matches;
  const isInstalledFullscreen = installedFullscreen && !document.fullscreenElement;
  const isFullscreen = Boolean(document.fullscreenElement) || installedFullscreen;
  elements.fullscreenButton.disabled = isInstalledFullscreen;
  elements.fullscreenButton.setAttribute("aria-pressed", String(isFullscreen));
  elements.fullscreenButton.setAttribute("aria-label", isFullscreen ? "当前为全屏模式" : "进入全屏");
  elements.fullscreenButton.title = isInstalledFullscreen
    ? "已通过全屏应用模式打开"
    : isFullscreen
      ? "退出全屏"
      : "进入全屏";
  elements.fullscreenButton.querySelector("span").textContent = isInstalledFullscreen
    ? "全屏模式"
    : isFullscreen
      ? "退出全屏"
      : "全屏";
}

function updatePageZoom() {
  document.documentElement.style.zoom = String(pageZoom);
  elements.zoomResetButton.textContent = `${Math.round(pageZoom * 100)}%`;
  elements.zoomOutButton.disabled = pageZoom <= 0.7;
  elements.zoomInButton.disabled = pageZoom >= 1.5;
  hideCellTip();
  const archiveDocument = documents[currentIndex];
  if (archiveDocument && isSplitPositionDocument(archiveDocument)) {
    applySplitColumnSizing(archiveDocument, statisticsColumns(archiveDocument).length);
  }
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return;
    }
    if (!document.documentElement.requestFullscreen) {
      showToast("当前浏览器不支持全屏，请使用浏览器的全屏菜单。");
      return;
    }
    await document.documentElement.requestFullscreen();
  } catch (error) {
    showToast(`无法切换全屏：${error.message}`);
  }
}

function documentIndexById(list, id) {
  return list.findIndex((document) => document.id === id);
}

function validateRows(rows, sourceDocument, allowGrowth = false) {
  return Array.isArray(rows)
    && (allowGrowth
      ? rows.length > 0 && rows.length <= MAX_ROWS_PER_DOCUMENT
      : rows.length === sourceDocument.rows.length)
    && rows.every((row) => (
      Array.isArray(row)
      && row.length === sourceDocument.columns.length
      && row.every((cell) => typeof cell === "string")
    ));
}

/**
 * 百十个页版式迁移（老数据存在用户浏览器里，不迁移就会整页报「结构与归档不一致」）：
 * - 最早版：一位作者一格 `158/027/148` → 拆成 百/十/个 三列；
 * - 中间版：末尾还带 统计百/统计十/统计个 三列 → 按新表去掉这三列。
 */
function migrateSplitPositionRows(savedDocument, sourceDocument) {
  const width = sourceDocument.columns.length;
  const statCount = statisticsColumns(sourceDocument).length;
  const authorCount = Math.max(0, Math.round((width - 1 - statCount) / 3));
  const legacyWidth = authorCount + 2;
  const rows = Array.isArray(savedDocument?.rows) ? savedDocument.rows : [];
  return rows.map((row) => {
    if (!Array.isArray(row) || row.length === width) {
      return row;
    }
    if (row.length === legacyWidth) {
      const upgraded = [String(row[0] ?? "")];
      for (let index = 1; index < row.length - 1; index += 1) {
        const parts = String(row[index] ?? "").split("/").map((part) => part.trim());
        upgraded.push(parts[0] ?? "", parts[1] ?? "", parts[2] ?? "");
      }
      while (upgraded.length < width) {
        upgraded.push("");
      }
      return upgraded.slice(0, width);
    }
    if (row.length === width + 3 && statCount === 0) {
      return row.slice(0, width);
    }
    // 兜底：其他任何宽度（比如老版本强加过「统计」列的 32 列）都按新表截断/补齐，
    // 不再报「结构与归档不一致」，用户录入的数据尽量保留
    if (row.length > width) {
      return row.slice(0, width);
    }
    return [...row, ...Array(width - row.length).fill("")];
  });
}

function validateBackup(payload, sourceDocuments) {
  if (
    !payload
    || payload.format !== BACKUP_FORMAT
    || payload.version !== 1
    || !Array.isArray(payload.documents)
    || payload.documents.length === 0
  ) {
    throw new Error("备份格式无效。");
  }

  const savedById = new Map();
  for (const savedDocument of payload.documents) {
    if (
      !savedDocument
      || typeof savedDocument.id !== "string"
      || savedById.has(savedDocument.id)
    ) {
      throw new Error("备份中包含重复或无效的文档标识。");
    }
    savedById.set(savedDocument.id, savedDocument);
  }

  let migratedStatisticsColumn = false;
  let migratedLayout = false;
  let resetPages = 0;
  const documents = sourceDocuments.map((sourceDocument) => {
    const savedDocument = savedById.get(sourceDocument.id);
    if (!savedDocument) {
      // 归档新增的文档（或调整顺序后新增的空表）没有本机录入，按归档给的空白内容初始化。
      // 判定保留云端预算结果（v97：此前清空导致新页全设备显示「未标记」）
      return {
        ...clone(sourceDocument),
        marks: normalizeMarks(
          sourceDocument.marks,
          sourceDocument.rows.length,
          sourceDocument.columns.length,
        ),
      };
    }
    // 百十个页换了版式：一格三段 → 一位作者三列；再后来去掉了末尾统计三列。
    // 列数对不上也按版式过期处理，老备份自动迁移，不再报「结构与归档不一致」。
    const layoutStale = sourceDocument.layout === "btg3"
      && (savedDocument?.layout !== "btg3"
        || savedDocument?.structureVersion !== sourceDocument.structureVersion
        || (Array.isArray(savedDocument?.columns)
          && savedDocument.columns.length !== sourceDocument.columns.length));
    let savedRows = savedDocument?.rows;
    if (layoutStale) {
      migratedLayout = true;
      savedRows = migrateSplitPositionRows(savedDocument, sourceDocument);
    }
    const layoutUpgraded = layoutStale
      && Array.isArray(savedDocument?.rows)
      && savedDocument.rows.some((row) => (
        !Array.isArray(row) || row.length !== sourceDocument.columns.length
      ));
    let hasLegacyRows = false;
    const rows = Array.isArray(savedRows)
      ? savedRows.map((row) => {
        if (
          Array.isArray(row)
          && row.length === sourceDocument.columns.length - 1
          && row.every((cell) => typeof cell === "string")
        ) {
          hasLegacyRows = true;
          return [...row, ""];
        }
        return row;
      })
      : savedRows;
    if (!validateRows(rows, sourceDocument, true)) {
      // 结构升级（改列名 / 删列 / 合列）后老备份对不上：只放弃这一页的本机数据、
      // 按云端结构重新初始化，其余页不受影响。（此前直接拒绝整个备份，太狠）
      // 判定同样采用云端结果，本机旧判定已对不上新列位（v97）
      resetPages += 1;
      return {
        ...clone(sourceDocument),
        marks: normalizeMarks(
          sourceDocument.marks,
          sourceDocument.rows.length,
          sourceDocument.columns.length,
        ),
      };
    }
    migratedStatisticsColumn ||= hasLegacyRows;
    return {
      ...clone(sourceDocument),
      // v202：headerWrap 公式页的表头就是公式本体，只认服务端源文档——本机存档里
      // 可能躺着早期被 20 字截断的残式（((兰+(3.14))*(尾和+(1.6 → 54.48→21），
      // 恢复它会让前端算错号；非公式页仍走原列名归一。
      columns: sourceDocument.layout?.headerWrap
        ? [...sourceDocument.columns]
        : normalizeColumns(savedDocument?.columns, sourceDocument.columns),
      rows: clone(rows),
      // 版式变了，旧的整格标记对不上新的列，清掉按开奖号重算
      marks: normalizeMarks(
        layoutUpgraded ? null : savedDocument?.marks,
        rows.length,
        sourceDocument.columns.length,
      ),
    };
  });
  return { documents, migratedStatisticsColumn, migratedLayout, resetPages };
}

const MAX_COLUMN_NAME_LENGTH = 20;

function normalizeColumns(savedColumns, sourceColumns, maxLength = MAX_COLUMN_NAME_LENGTH) {
  if (!Array.isArray(savedColumns) || savedColumns.length !== sourceColumns.length) {
    return [...sourceColumns];
  }
  const limit = Number.isFinite(maxLength) ? maxLength : Number.POSITIVE_INFINITY;
  return savedColumns.map((value, index) => {
    const text = typeof value === "string"
      ? value.replace(/\s+/g, " ").trim().slice(0, limit)
      : "";
    return text || sourceColumns[index];
  });
}

const MARK_RIGHT = "right";
const MARK_WRONG = "wrong";
const MARK_ORDER = ["", MARK_RIGHT, MARK_WRONG];
// v289：第 36 页「50大底」一键复制（牛人说彩 3D组选参考大底50+）
const BOTTOM50_DOC_ID = "智能推荐/智杀.docx";
const BOTTOM50_COLUMN = "50大底";
// v103 第 20 页（百十个SH）：某一列「连错」达到 4 个（含）即整串红字提示（2026-11-14 用户定案）
const STREAK_LOST_MIN = 4;
// 表格列宽系数：CSS 里 56px → 73px，这里的基准值同样乘 1.3 保持一致
const COLUMN_WIDTH_SCALE = 1.3;

function markStateLabel(state) {
  return state === MARK_RIGHT ? "对" : state === MARK_WRONG ? "错" : "未标记";
}

/**
 * 生成单元格右上角的对错按钮。
 * 统计列的按钮额外带 auto（自动判定结果）：没有手动标记时跟随自动判定，
 * 点一下变成手动「对」，再点「错」，第三次回到自动。
 */
function buildMarkButton(options) {
  const { rowIndex, columnIndex, columnName, state, manual = "", auto = null } = options;
  const isStatistics = auto !== null;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "cell-mark";
  if (isStatistics) {
    button.classList.add("is-stat-mark");
    button.classList.toggle("is-auto", Boolean(auto) && !manual);
  }
  button.dataset.rowIndex = String(rowIndex);
  button.dataset.columnIndex = String(columnIndex);
  button.dataset.state = state;
  button.dataset.manual = manual;
  if (isStatistics) {
    button.dataset.auto = auto || "";
  }
  button.textContent = state === MARK_RIGHT ? "✓" : state === MARK_WRONG ? "✕" : "";
  button.title = isStatistics
    ? `统计项对错：${markStateLabel(state)}${auto ? `（自动判定 ${markStateLabel(auto)}）` : ""}；点击切换：对 → 错 → 自动`
    : "点击切换：对 → 错 → 未标记";
  button.setAttribute(
    "aria-label",
    `第 ${rowIndex + 1} 行「${columnName}」对错标记，当前${markStateLabel(state)}`,
  );
  return button;
}

/** 兼容本地 http、Safari 与内嵌浏览器的剪贴板写入；同步优先、零延迟反馈。 */
function copyTextToClipboard(text) {
  const content = String(text ?? "");
  if (!content) {
    return Promise.resolve(false);
  }
  // 同步 execCommand 优先：本地 http / Safari / 内嵌浏览器均可用，
  // 避免未授权时 navigator.clipboard.writeText 挂起导致点击无反馈。
  const textarea = document.createElement("textarea");
  textarea.value = content;
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "0";
  document.body.append(textarea);
  textarea.focus();
  textarea.select();
  try {
    textarea.setSelectionRange(0, content.length);
  } catch (_) {
    // 某些浏览器不支持，忽略
  }
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (_) {
    ok = false;
  }
  textarea.remove();
  if (ok) {
    return Promise.resolve(true);
  }
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(content)
      .then(() => true)
      .catch(() => false);
  }
  return Promise.resolve(false);
}

/** 第 36 页 50大底「一键复制」按钮：表头复制当期大底，单元格复制该期原文。 */
function buildBottom50CopyButton({ rowIndex = -1, columnIndex = -1, value = "" } = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = rowIndex >= 0 ? "bottom50-copy" : "bottom50-copy-head";
  button.textContent = rowIndex >= 0 ? "复制" : "一键复制50大底";
  button.title = rowIndex >= 0
    ? "一键复制这一期的 50大底全部号码"
    : "一键复制最新一期 50大底全部号码（3D组选参考大底50+）";
  button.dataset.rowIndex = String(rowIndex);
  button.dataset.columnIndex = String(columnIndex);
  button.setAttribute(
    "aria-label",
    rowIndex >= 0 ? `复制第 ${rowIndex + 1} 行 50大底号码` : "一键复制最新一期 50大底号码",
  );
  return button;
}

/** 取第 36 页 50大底列最新一期（行号最大且非空）的原文。 */
function latestBottom50Value(archiveDocument) {
  const columnIndex = (archiveDocument?.columns || []).indexOf(BOTTOM50_COLUMN);
  if (columnIndex < 0) {
    return "";
  }
  for (let i = (archiveDocument.rows || []).length - 1; i >= 0; i -= 1) {
    const value = String(archiveDocument.rows[i]?.[columnIndex] ?? "").trim();
    if (value) {
      return value;
    }
  }
  return "";
}

function normalizeMarks(marks, rowCount, columnCount) {
  const result = Array.from({ length: rowCount }, () => Array(columnCount).fill(""));
  if (!Array.isArray(marks)) {
    return result;
  }
  for (let rowIndex = 0; rowIndex < Math.min(rowCount, marks.length); rowIndex += 1) {
    if (!Array.isArray(marks[rowIndex])) {
      continue;
    }
    for (let columnIndex = 0; columnIndex < Math.min(columnCount, marks[rowIndex].length); columnIndex += 1) {
      const value = marks[rowIndex][columnIndex];
      if (value === MARK_RIGHT || value === MARK_WRONG) {
        result[rowIndex][columnIndex] = value;
      }
    }
  }
  return result;
}

function ensureMarks(archiveDocument) {
  archiveDocument.marks = normalizeMarks(
    archiveDocument.marks,
    archiveDocument.rows.length,
    archiveDocument.columns.length,
  );
  return archiveDocument.marks;
}

function sharedStartingNumber(sourceDocuments) {
  const savedStartingValue = sourceDocuments[0]?.rows[0]?.[0]?.trim();
  const savedStartingNumber = Number(savedStartingValue);
  if (savedStartingValue && Number.isSafeInteger(savedStartingNumber) && savedStartingNumber >= 0) {
    return savedStartingNumber;
  }
  const archiveStartingValue = originalDocuments[0]?.rows[0]?.[0]?.trim();
  const archiveStartingNumber = Number(archiveStartingValue);
  return archiveStartingValue
    && Number.isSafeInteger(archiveStartingNumber)
    && archiveStartingNumber >= 0
    ? archiveStartingNumber
    : 0;
}

function synchronizeRowNumbers(sourceDocuments, startingNumber) {
  for (const archiveDocument of sourceDocuments) {
    archiveDocument.rows.forEach((row, rowIndex) => {
      row[0] = String(startingNumber + rowIndex);
    });
  }
}

function backupPayload(sourceDocuments) {
  return {
    format: BACKUP_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    savedAt: Date.now(),
    // 记下「这份存档是基于云端哪个结构版本改的」，下次打开才能判断云端有没有新版本
    baseVersion: localBaseVersion || (cloudVersion ? cloudVersion.contentVersion : ""),
    documents: sourceDocuments.map((document) => ({
      id: document.id,
      columns: document.columns,
      rows: document.rows,
      marks: normalizeMarks(document.marks, document.rows.length, document.columns.length),
      // 版式指纹必须一起存：validateBackup 靠 layout / structureVersion 判断
      // 「本机存档的版式是不是过期了」。此前只存 id/columns/rows/marks，
      // 这两个字段每次读回来都是 undefined → 每打开一次都重判一次「版式过期」，
      // 于是每刷新一次就重做一次迁移、并在右下角弹一次旧提示（2026-11-17 用户报障）。
      ...(document.layout ? { layout: document.layout } : {}),
      ...(document.structureVersion !== undefined && document.structureVersion !== null
        ? { structureVersion: document.structureVersion }
        : {}),
    })),
  };
}

function payloadSavedAt(payload) {
  if (!payload) {
    return 0;
  }
  const explicit = Number(payload.savedAt);
  if (Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  const exported = Date.parse(payload.exportedAt);
  return Number.isFinite(exported) ? exported : 0;
}

function openStateDatabase() {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(STATE_DB, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STATE_STORE)) {
        database.createObjectStore(STATE_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("无法打开本机数据库。"));
  });
}

async function readStoredState() {
  if (!("indexedDB" in window)) {
    return null;
  }
  const database = await openStateDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STATE_STORE, "readonly");
    const request = transaction.objectStore(STATE_STORE).get(STATE_KEY);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error("无法读取本机数据库。"));
    transaction.oncomplete = () => database.close();
    transaction.onerror = () => {
      database.close();
      reject(transaction.error || new Error("无法读取本机数据库。"));
    };
  });
}

async function writeStoredState(payload) {
  if (!("indexedDB" in window)) {
    throw new Error("当前浏览器不支持大容量本机存储。");
  }
  const database = await openStateDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STATE_STORE, "readwrite");
    transaction.objectStore(STATE_STORE).put(payload, STATE_KEY);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error || new Error("无法写入本机数据库。"));
    };
  });
}

async function persistDocumentsNow(list) {
  const payload = backupPayload(list);
  const serialized = JSON.stringify(payload);
  let mirrorOk = true;
  let databaseOk = true;
  try {
    window.localStorage.setItem(STORAGE_KEY, serialized);
  } catch (error) {
    mirrorOk = false;
  }
  try {
    await writeStoredState(payload);
  } catch (error) {
    databaseOk = false;
    if (!mirrorOk) {
      setBanner(`保存失败，录入内容仍在当前页面中。请立即导出备份并检查浏览器存储空间。原因：${error.message}`);
    }
  }
  stateSavedAt = payload.savedAt;
  return mirrorOk || databaseOk;
}

function schedulePersist() {
  dirty = true;
  updateSaveStatus();
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    persistTimer = undefined;
    persistNow();
  }, SAVE_DEBOUNCE_MS);
}

function persistNow() {
  window.clearTimeout(persistTimer);
  persistTimer = undefined;
  const payload = backupPayload(documents);
  const serialized = JSON.stringify(payload);
  stateSavedAt = payload.savedAt;
  persistQueue = persistQueue.then(async () => {
    let mirrorOk = true;
    try {
      window.localStorage.setItem(STORAGE_KEY, serialized);
    } catch (error) {
      mirrorOk = false;
    }
    let databaseOk = true;
    try {
      await writeStoredState(payload);
    } catch (error) {
      databaseOk = false;
    }
    dirty = !(mirrorOk || databaseOk);
    if (!mirrorOk && !databaseOk) {
      setBanner("保存失败，录入内容仍在当前页面中。请立即导出备份并检查浏览器存储空间。");
    } else if (!databaseOk) {
      setBanner("本机数据库不可用，已改用浏览器本地缓存保存；容量有限，请及时导出备份。");
    } else if (mirrorOk) {
      setBanner("");
    }
    updateSaveStatus();
  }).catch(() => {
    dirty = true;
    updateSaveStatus();
  });
  return persistQueue;
}

async function loadSavedDocuments(sourceDocuments) {
  // v275 一次性强制云端：网址带 ?cloud=1 时，本次启动跳过本机整页旧存档，
  // 直接以云端 documents.json 为准重新落盘。用于修复浏览器里存着的旧版全库
  // （例如第69页旧编号 320 起盖住云端 105 起）。手工录入账本在后续
  // restoreSystemVerdicts / restoreCloudVerdicts 阶段照常恢复，不丢录入。
  // 参数只在带它的这一次访问生效，之后正常走本机存档。
  try {
    if (new URLSearchParams(window.location.search).get("cloud") === "1") {
      window.localStorage.removeItem(NUMBERING_MIGRATION_KEY);
      const fresh = clone(sourceDocuments);
      await persistDocumentsNow(fresh);
      window.localStorage.setItem(NUMBERING_MIGRATION_KEY, "complete");
      return fresh;
    }
  } catch (error) {
    // 落盘失败就退回正常流程，不让一次性开关把页面弄坏
  }
  let stored = null;
  try {
    stored = await readStoredState();
  } catch (error) {
    setBanner(`无法读取本机数据库，仍可浏览原始归档。原因：${error.message}`);
  }

  let mirrored = null;
  try {
    const serialized = window.localStorage.getItem(STORAGE_KEY);
    if (serialized) {
      mirrored = JSON.parse(serialized);
    }
  } catch (error) {
    mirrored = null;
  }

  const candidates = [stored, mirrored].filter(Boolean);
  if (!candidates.length) {
    return clone(sourceDocuments);
  }
  candidates.sort((first, second) => payloadSavedAt(second) - payloadSavedAt(first));
  const payload = candidates[0];
  stateSavedAt = payloadSavedAt(payload);
  localBaseVersion = typeof payload.baseVersion === "string" ? payload.baseVersion : "";

  try {
    const { documents: savedDocuments, migratedStatisticsColumn, migratedLayout, resetPages } = validateBackup(
      payload,
      sourceDocuments,
    );
    const numberingMigrationComplete = window.localStorage.getItem(NUMBERING_MIGRATION_KEY) === "complete";
    if (numberingMigrationComplete && !migratedStatisticsColumn && !migratedLayout && !resetPages) {
      return savedDocuments;
    }

    const startingNumber = sharedStartingNumber(savedDocuments);
    const numberingChanged = !numberingMigrationComplete && savedDocuments.some((archiveDocument) => (
      archiveDocument.rows.some((row, rowIndex) => row[0] !== String(startingNumber + rowIndex))
    ));
    const migratedDocuments = numberingChanged
      ? savedDocuments.map((archiveDocument) => ({
        ...archiveDocument,
        rows: archiveDocument.rows.map((row, rowIndex) => [
          String(startingNumber + rowIndex),
          ...row.slice(1),
        ]),
      }))
      : savedDocuments;
    if (numberingChanged || migratedStatisticsColumn || migratedLayout || resetPages) {
      const saved = await persistDocumentsNow(migratedDocuments);
      if (!saved) {
        dirty = true;
        return savedDocuments;
      }
    }

    if (!numberingMigrationComplete) {
      try {
        window.localStorage.setItem(NUMBERING_MIGRATION_KEY, "complete");
      } catch (error) {
        setBanner(`编号已统一保存，但无法记录迁移状态；下次打开时会再次检查。原因：${error.message}`);
      }
    }
    if (numberingChanged) {
      numberingMigrationPerformed = true;
    }
    statisticsColumnMigrationPerformed = migratedStatisticsColumn;
    layoutMigrationPerformed = migratedLayout;
    if (resetPages) {
      setBanner(`云端结构已更新，${resetPages} 页的本机旧数据与新版式对不上，已按云端重新初始化（其余页录入不受影响）。`);
    }
    return migratedDocuments;
  } catch (error) {
    setBanner(`本机保存的数据无法读取，原始归档仍可浏览。请先导出其他设备上的有效备份后再导入；当前数据未被覆盖。原因：${error.message}`);
    return clone(sourceDocuments);
  }
}

// ---------------------------------------------------------------- 云端结构同步
// 本机存档保存的是号码和列名，页面结构（有哪些页、每页几列）以云端归档为准。
// 云端一改，浏览器以前是永远看不到的（本地存档更新时间更晚就一路用旧的），
// 这里用 data/version.json 的结构指纹做比对，不一致就提示一次「立即同步」。
let cloudVersion = null;
let localBaseVersion = "";

async function fetchCloudVersion() {
  try {
    const payload = await loadDailyData("./data/version.json", "version");
    return payload && typeof payload.contentVersion === "string" ? payload : null;
  } catch (error) {
    return null;
  }
}

async function fetchArchiveDocuments(options = {}) {
  // v181 静态化：documents 本体已移出云库，云快照只留「指针」（checksum 仍真实）。
  // 数组 payload = 旧格式兜底（线上前端已升级但云库尚未切指针的过渡期）；
  // 指针 payload / 读不到云库 = 一律走静态 data/documents.json（带 sharecode）。
  // 静态文件随开奖联动发版更新；每 15 分钟的号码/判定增量由 draws 小快照的 feeds 补齐。
  // options.fresh：跳过缓存，版本一变就去拿最新的（自动同步用）
  const maxAgeMs = options.fresh ? 0 : 5 * 60 * 1000;
  const snapshot = await loadCloudSnapshot("documents", { maxAgeMs });
  if (snapshot && Array.isArray(snapshot.payload) && snapshot.payload.length) {
    archiveSource = "cloud";
    return prepareArchive(snapshot.payload);
  }
  // 静态资源必须带 sharecode（裸请求 403），统一走 dataFetchUrl；cache-buster 防 SW 陈旧缓存。
  const response = await fetch(dataFetchUrl(`./data/documents.json?t=${Date.now()}`), { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`归档索引加载失败（HTTP ${response.status}）。`);
  }
  archiveSource = "static";
  return prepareArchive(await response.json());
}

function prepareArchive(list) {
  validateArchive(list);
  return list.map((archiveDocument) => (
    // 百十个分列页（btg3）每位作者自带 百/十/个 三列、没有整页统计列；
    // S 系列 WPS 导入页 statistics:"none" 全格可编辑、列宽/合并照 WPS 原件。
    // 这两类都不能按老规则给末尾强加「统计」列：多一列会挤乱布局，
    // 还会让 isWpsLayoutDocument 的列数校验失败、整页退回等宽渲染。
    archiveDocument.layout === "btg3"
      || archiveDocument.statistics === "none"
      || archiveDocument.layout?.mode === "wps"
      || archiveDocument.columns[archiveDocument.columns.length - 1] === STATISTICS_COLUMN
      ? archiveDocument
      : {
        ...archiveDocument,
        columns: [...archiveDocument.columns, STATISTICS_COLUMN],
        rows: archiveDocument.rows.map((row) => [...row, ""]),
      }
  ));
}

function structureSignature(list) {
  return (list || [])
    .map((doc) => `${doc.id}|${doc.title}|${(doc.columns || []).join(",")}`)
    .join(";");
}

function cloudNeedsSync(localList, cloudList) {
  if (!cloudVersion) {
    return false;
  }
  if (localBaseVersion) {
    return localBaseVersion !== cloudVersion.contentVersion;
  }
  // 老存档（v43 之前的备份）没有版本号，无法判断是否落后，先提示一次；
  // 用户点过同步后会把 baseVersion 写进存档，之后按版本号判断，不会反复打扰。
  return true;
}

// ---------------------------------------------------------------- 手工录入账本 + 云端基线对账（v168）
// 根治浏览器数据残留：本机存档（localStorage + IndexedDB）把「系统数据」和「手工录入」
// 混在一份整页快照里，旧合并规则「云端空 → 保留本机」让任何写进过浏览器的系统数据
// （旧判定、未来期占位号、远期幽灵行、开奖号…）永久存活。此前每出一种残留就加一个
// 专用清理函数（restoreCloudVerdicts / purgeFutureVerdicts / activeCeiling），属于打地鼠。
//
// 根治做法：用独立账本明确标出「哪些格子是用户亲手改的」。加载后无条件执行云端基线
// 对账——账本没记、云端也没有的格子，只可能是过期的系统数据，一律清空。从此任何新
// 类型的残留都会在加载瞬间被统一清掉，不再依赖补丁清单。
const MANUAL_EDITS_KEY = "table-archive-reader-manual-edits-v2";
const MANUAL_EDITS_KEY_V1 = "table-archive-reader-manual-edits-v1";
const MANUAL_EDITS_VERSION = 2;

// 2026-12-17：账本第三维由「列下标」改为「作者名」——插页/跨页重排后列下标会变，
// 按作者名绑定才能让手改格子始终跟着作者走。
// v1→v2 一次性迁移表：从重组前 documents 快照算出，键 = docId|旧列号，值 = 作者名。
const LEDGER_V1_TO_AUTHOR = {"01-10数字系列/01.docx|1":"滕元","01-10数字系列/01.docx|2":"山河","01-10数字系列/01.docx|3":"百胜","01-10数字系列/01.docx|4":"茶树","01-10数字系列/01.docx|5":"活出","01-10数字系列/01.docx|6":"传说","01-10数字系列/01.docx|7":"南充","01-10数字系列/01.docx|8":"心跳","01-10数字系列/01.docx|9":"诸葛","01-10数字系列/01.docx|10":"紫枫","01-10数字系列/02.docx|1":"盐都","01-10数字系列/02.docx|2":"威尔","01-10数字系列/02.docx|3":"江百","01-10数字系列/02.docx|4":"秋碧","01-10数字系列/02.docx|5":"墨鱼","01-10数字系列/02.docx|6":"农村","01-10数字系列/02.docx|7":"成功","01-10数字系列/02.docx|8":"老翁","01-10数字系列/02.docx|9":"画龙","01-10数字系列/02.docx|10":"孤山","01-10数字系列/03.docx|1":"卧龙","01-10数字系列/03.docx|2":"风火","01-10数字系列/03.docx|3":"妖僧","01-10数字系列/03.docx|4":"琅琊","01-10数字系列/03.docx|5":"预测","01-10数字系列/03.docx|6":"天下","01-10数字系列/03.docx|7":"剑心","01-10数字系列/03.docx|8":"定音","01-10数字系列/03.docx|9":"乐海","01-10数字系列/03.docx|10":"沙雕","01-10数字系列/04.docx|1":"有码","01-10数字系列/04.docx|2":"瞎蒙","01-10数字系列/04.docx|3":"鸡西","01-10数字系列/04.docx|4":"易师","01-10数字系列/04.docx|5":"喝茶","01-10数字系列/04.docx|6":"陈华","01-10数字系列/04.docx|7":"天福","01-10数字系列/04.docx|8":"终结","01-10数字系列/04.docx|9":"梦想","01-10数字系列/04.docx|10":"惠州","01-10数字系列/05.docx|1":"奋发","01-10数字系列/05.docx|2":"花绫","01-10数字系列/05.docx|3":"地下","01-10数字系列/05.docx|4":"钱老","01-10数字系列/05.docx|5":"晨曦","01-10数字系列/05.docx|6":"指日","01-10数字系列/05.docx|7":"吉多","01-10数字系列/05.docx|8":"火星","01-10数字系列/05.docx|9":"冰哥","01-10数字系列/05.docx|10":"独胆","01-10数字系列/06.docx|1":"齐鲁","01-10数字系列/06.docx|2":"瑞士","01-10数字系列/06.docx|3":"武艺","01-10数字系列/06.docx|4":"少年","01-10数字系列/06.docx|5":"虹吉","01-10数字系列/06.docx|6":"吉人","01-10数字系列/06.docx|7":"一战","01-10数字系列/06.docx|8":"彩王","01-10数字系列/06.docx|9":"晃悠","01-10数字系列/06.docx|10":"帅飞","01-10数字系列/07.docx|1":"活宝","01-10数字系列/07.docx|2":"鸡蛋","01-10数字系列/07.docx|3":"行酒","01-10数字系列/07.docx|4":"堇","01-10数字系列/07.docx|5":"王子","01-10数字系列/07.docx|6":"一鸣","01-10数字系列/07.docx|7":"六月","01-10数字系列/07.docx|8":"吉木","01-10数字系列/07.docx|9":"一定","01-10数字系列/07.docx|10":"哔哩","01-10数字系列/08.docx|1":"好粥","01-10数字系列/08.docx|2":"聚财","01-10数字系列/08.docx|3":"陈华","01-10数字系列/08.docx|4":"落霞","01-10数字系列/08.docx|5":"青峰","01-10数字系列/08.docx|6":"碧落","01-10数字系列/08.docx|7":"清辉","01-10数字系列/08.docx|8":"凌风","01-10数字系列/08.docx|9":"孤鸿","01-10数字系列/08.docx|10":"长空","跨尾系列/跨1.docx|1":"蝶","跨尾系列/跨1.docx|2":"大","跨尾系列/跨1.docx|3":"萧","跨尾系列/跨1.docx|4":"仙","跨尾系列/跨1.docx|5":"维","跨尾系列/跨1.docx|6":"温","跨尾系列/跨1.docx|7":"实","跨尾系列/跨1.docx|8":"愿","跨尾系列/跨1.docx|9":"半","跨尾系列/跨1.docx|10":"钱","跨尾系列/跨1.docx|11":"百","跨尾系列/跨1.docx|12":"初","跨尾系列/跨2.docx|1":"红","跨尾系列/跨2.docx|2":"一","跨尾系列/跨2.docx|3":"奈","跨尾系列/跨2.docx|4":"引","跨尾系列/跨2.docx|5":"末","跨尾系列/跨2.docx|6":"晨","跨尾系列/跨2.docx|7":"翠","跨尾系列/跨2.docx|8":"杨","跨尾系列/跨2.docx|9":"疯","跨尾系列/跨2.docx|10":"堇","跨尾系列/跨2.docx|11":"余","跨尾系列/跨2.docx|12":"曲","跨尾系列/尾1.docx|1":"西","跨尾系列/尾1.docx|2":"狂","跨尾系列/尾1.docx|3":"堇","跨尾系列/尾1.docx|4":"孤","跨尾系列/尾1.docx|5":"杨","跨尾系列/尾1.docx|6":"江","跨尾系列/尾1.docx|7":"独","跨尾系列/尾1.docx|8":"蝶","跨尾系列/尾1.docx|9":"哈","跨尾系列/尾1.docx|10":"晨","跨尾系列/尾1.docx|11":"组","跨尾系列/尾1.docx|12":"吉","跨尾系列/尾2.docx|1":"末","跨尾系列/尾2.docx|2":"萧","跨尾系列/尾2.docx|3":"初","跨尾系列/尾2.docx|4":"温","跨尾系列/尾2.docx|5":"冬","跨尾系列/尾2.docx|6":"毒","跨尾系列/尾2.docx|7":"月","跨尾系列/尾2.docx|8":"巧","跨尾系列/尾2.docx|9":"钱","跨尾系列/尾2.docx|10":"彩","跨尾系列/尾2.docx|11":"北","跨尾系列/尾2.docx|12":"曲","跨尾系列/二跨1.docx|1":"喜","跨尾系列/二跨1.docx|2":"易","跨尾系列/二跨1.docx|3":"独","跨尾系列/二跨1.docx|4":"华","跨尾系列/二跨1.docx|5":"星河","跨尾系列/二跨1.docx|6":"长征","跨尾系列/二跨1.docx|7":"鱿鱼","跨尾系列/二跨1.docx|8":"龙葵","跨尾系列/二跨1.docx|9":"鬼谋","跨尾系列/二跨1.docx|10":"形势","跨尾系列/二跨1.docx|11":"拼喜","跨尾系列/二跨1.docx|12":"点点","跨尾系列/二跨2.docx|1":"老李","跨尾系列/二跨2.docx|2":"祝融","跨尾系列/二跨2.docx|3":"天","跨尾系列/二跨2.docx|4":"草上","跨尾系列/二跨2.docx|5":"故人","跨尾系列/二跨2.docx|6":"于淼","跨尾系列/二跨2.docx|7":"游仙","跨尾系列/二跨2.docx|8":"凤凰","跨尾系列/二跨2.docx|9":"就要","跨尾系列/二跨2.docx|10":"郁金","跨尾系列/二跨2.docx|11":"太","跨尾系列/二尾1.docx|1":"红","跨尾系列/二尾1.docx|2":"江","跨尾系列/二尾1.docx|3":"百","跨尾系列/二尾1.docx|4":"金刀","跨尾系列/二尾1.docx|5":"如","跨尾系列/二尾1.docx|6":"易","跨尾系列/二尾1.docx|7":"紫霞","跨尾系列/二尾1.docx|8":"锦","跨尾系列/二尾1.docx|9":"五","跨尾系列/二尾1.docx|10":"定军","跨尾系列/二尾1.docx|11":"彩花","跨尾系列/二尾1.docx|12":"阳光","跨尾系列/彩SW.docx|1":"鸿雁","跨尾系列/彩SW.docx|2":"采薇","跨尾系列/彩SW.docx|3":"谷风","跨尾系列/彩SW.docx|4":"薜露","跨尾系列/彩SW.docx|5":"苯苢","跨尾系列/彩SW.docx|6":"荡之","跨尾系列/彩SW.docx|7":"丹青","跨尾系列/彩SW.docx|8":"小昊","跨尾系列/彩SW.docx|9":"浮萍","跨尾系列/彩SW.docx|10":"周南","跨尾系列/彩SK.docx|1":"谷风","跨尾系列/彩SK.docx|2":"丹青","跨尾系列/彩SK.docx|3":"浮萍","跨尾系列/彩SK.docx|4":"小昊","跨尾系列/彩SK.docx|5":"鸿雁","跨尾系列/彩SK.docx|6":"周南","跨尾系列/彩SK.docx|7":"薜露","跨尾系列/彩SK.docx|8":"采薇","跨尾系列/彩SK.docx|9":"苯苢","跨尾系列/彩SK.docx|10":"荡之","跨尾系列/澳SW.docx|1":"正茂","跨尾系列/澳SW.docx|2":"尼诺","跨尾系列/澳SW.docx|3":"上善","跨尾系列/澳SW.docx|4":"如墨","跨尾系列/澳SW.docx|5":"沧浪","跨尾系列/澳SW.docx|6":"夕风","跨尾系列/澳SW.docx|7":"趣峰","跨尾系列/澳SW.docx|8":"万安","跨尾系列/澳SW.docx|9":"天齐","跨尾系列/澳SW.docx|10":"泰恒","跨尾系列/澳SK.docx|1":"天齐","跨尾系列/澳SK.docx|2":"上善","跨尾系列/澳SK.docx|3":"正茂","跨尾系列/澳SK.docx|4":"夕风","跨尾系列/澳SK.docx|5":"万安","跨尾系列/澳SK.docx|6":"如墨","跨尾系列/澳SK.docx|7":"泰恒","跨尾系列/澳SK.docx|8":"沧浪","跨尾系列/澳SK.docx|9":"趣峰","跨尾系列/澳SK.docx|10":"尼诺","跨尾系列/二尾2.docx|1":"一起","跨尾系列/二尾2.docx|2":"七","跨尾系列/二尾2.docx|3":"福","跨尾系列/二尾2.docx|4":"玉衡","跨尾系列/二尾2.docx|5":"南","跨尾系列/二尾2.docx|6":"天","跨尾系列/二尾2.docx|7":"多","跨尾系列/二尾2.docx|8":"余","跨尾系列/二尾2.docx|9":"有","跨尾系列/二尾2.docx|10":"陈","跨尾系列/二尾2.docx|11":"西格","跨尾系列/定跨.docx|1":"七彩","跨尾系列/定跨.docx|2":"神采","跨尾系列/定跨.docx|3":"福彩","跨尾系列/定跨.docx|4":"星云","跨尾系列/定跨.docx|5":"咖啡","跨尾系列/定跨.docx|6":"流光","跨尾系列/定跨.docx|7":"包租","跨尾系列/定尾.docx|1":"战狼","跨尾系列/定尾.docx|2":"奇光","跨尾系列/定尾.docx|3":"好日子","跨尾系列/定尾.docx|4":"福彩","跨尾系列/定尾.docx|5":"神算","跨尾系列/定尾.docx|6":"越野","字母系列/SH.docx|1":"不悔","字母系列/SH.docx|2":"江","字母系列/SH.docx|3":"盘古","字母系列/SH.docx|4":"丽","字母系列/SH.docx|5":"丹","字母系列/SH.docx|6":"林","字母系列/SH.docx|7":"袁","字母系列/SH.docx|8":"金龙","字母系列/SH.docx|9":"蠹鱼","字母系列/SH.docx|10":"财运","字母系列/百十个SH.docx|1":"钢铁百","字母系列/百十个SH.docx|2":"钢铁十","字母系列/百十个SH.docx|3":"金海个","字母系列/百十个SH.docx|4":"老头十","字母系列/百十个SH.docx|5":"神采个","字母系列/百十个SH.docx|6":"十拿十","字母系列/百十个SH.docx|7":"钢铁个","字母系列/百十个SH.docx|8":"无间个","字母系列/百十个SH.docx|9":"金海百","字母系列/百十个SH.docx|10":"老头百","字母系列/百十个SH.docx|11":"梅花十","字母系列/百十个SH.docx|12":"无间十","字母系列/百十个SH.docx|13":"玩世十","字母系列/百十个SH.docx|14":"金龙十","字母系列/百十个SH.docx|15":"梅花百","字母系列/百十个SH.docx|16":"十拿百","字母系列/百十个SH.docx|17":"十拿个","字母系列/百十个SH.docx|18":"神采十","字母系列/百十个SH.docx|19":"金海十","字母系列/百十个SH.docx|20":"铁人十","字母系列/百十个SH.docx|21":"玩世个","字母系列/百十个SH.docx|22":"铁人百","字母系列/百十个SH.docx|23":"梅花个","字母系列/百十个SH.docx|24":"金龙个","字母系列/百十个SH.docx|25":"金龙百","字母系列/百十个SH.docx|26":"玩世百","字母系列/百十个SH.docx|27":"神采百","字母系列/百十个SH.docx|28":"铁人个","字母系列/百十个SH.docx|29":"老头个","字母系列/百十个SH.docx|30":"无间百","字母系列/BX.docx|1":"TY","字母系列/BX.docx|2":"SJ","字母系列/BX.docx|3":"GL","字母系列/BX.docx|4":"MD","字母系列/BX.docx|5":"RX","字母系列/BX.docx|6":"BY","字母系列/BX.docx|7":"BX","字母系列/BX.docx|8":"JJ","字母系列/BX.docx|9":"DD","字母系列/BX.docx|10":"TR","字母系列/BX.docx|11":"XC","其他/连连.docx|1":"标哥","其他/连连.docx|2":"光明(S)","其他/连连.docx|3":"园园","其他/连连.docx|4":"大地主","其他/连连.docx|5":"不良","其他/连连.docx|6":"兰姐十","其他/连连.docx|7":"兰姐百","其他/连连.docx|8":"左岸个","其他/连连.docx|9":"左岸百","其他/连连.docx|10":"兰姐个","其他/连连.docx|11":"左岸十","其他/连连.docx|12":"飞越","其他/连连.docx|13":"留连","其他/连连.docx|14":"连","其他/连连.docx|15":"旗开","其他/五组.docx|1":"胆码","其他/五组.docx|2":"枸杞","其他/五组.docx|3":"老牛","其他/五组.docx|4":"","其他/五组.docx|5":"","其他/五组.docx|6":"","其他/五组.docx|7":"","其他/五组.docx|8":"03469","其他/五组.docx|9":"12589","其他/五组.docx|10":"12450","其他/五组.docx|11":"36789","其他/西.docx|1":"西","其他/西.docx|2":"开","其他/西.docx|3":"豆","其他/西.docx|4":"娘","其他/西.docx|5":"仙","其他/西.docx|6":"嘚","其他/西.docx|7":"彩","其他/西.docx|8":"西","其他/果.docx|1":"神","其他/果.docx|2":"乐","其他/果.docx|3":"金","其他/果.docx|4":"麦","其他/果.docx|5":"传","其他/果.docx|6":"果","其他/果.docx|7":"宝","其他/果.docx|8":"皇","其他/果2.docx|1":"雨","其他/果2.docx|2":"如","其他/果2.docx|3":"美","其他/果2.docx|4":"低","其他/果2.docx|5":"晕","其他/果2.docx|6":"蛙","其他/果2.docx|7":"花","其他/果2.docx|8":"金","字母系列/SD1.docx|1":"半城","字母系列/SD1.docx|2":"抑郁","字母系列/SD1.docx|3":"天天","字母系列/SD1.docx|4":"聆风","字母系列/SD1.docx|5":"新立","字母系列/SD1.docx|6":"随意","字母系列/SD1.docx|7":"云中","字母系列/SD1.docx|8":"白月","字母系列/SD1.docx|9":"枫无","字母系列/SD1.docx|10":"秀才","字母系列/SD1.docx|11":"蓝琪","字母系列/SD2.docx|1":"稳定","字母系列/SD2.docx|2":"美不","字母系列/SD2.docx|3":"星驰","字母系列/SD2.docx|4":"紫衣","字母系列/SD2.docx|5":"紫霞","字母系列/SD2.docx|6":"天外","字母系列/SD2.docx|7":"神仙","字母系列/SD2.docx|8":"猪八戒","字母系列/SD2.docx|9":"独胆","字母系列/SD2.docx|10":"大丰","字母系列/SD2.docx|11":"兰姐","其他/天外.docx|1":"好运来","其他/天外.docx|2":"单调","其他/天外.docx|3":"彩神通","其他/天外.docx|4":"公益","其他/天外.docx|5":"囚徒","其他/天外.docx|6":"豆腐","其他/天外.docx|7":"过客","其他/天外.docx|8":"乔木","其他/天外.docx|9":"鲜克","其他/天外.docx|10":"狙击","其他/天外.docx|11":"傲气","其他/神话.docx|1":"星海","其他/神话.docx|2":"福星","其他/神话.docx|3":"风云","其他/神话.docx|4":"瞬息","其他/神话.docx|5":"幸运","其他/神话.docx|6":"流芳","其他/神话.docx|7":"福星","其他/神话.docx|8":"飞虹","其他/神话.docx|9":"马上","其他/神话.docx|10":"金手","其他/神话.docx|11":"好运","其他/大丰.docx|1":"彩云","其他/大丰.docx|2":"独门","其他/大丰.docx|3":"精准","其他/大丰.docx|4":"稳赢","其他/大丰.docx|5":"山河","其他/大丰.docx|6":"福报","其他/大丰.docx|7":"玉帝","其他/大丰.docx|8":"姥姥","其他/大丰.docx|9":"数据","其他/大丰.docx|10":"幸运","其他/大丰.docx|11":"晨光","其他/质合.docx|1":"大","其他/质合.docx|2":"小","其他/质合.docx|3":"大","其他/质合.docx|4":"奇","其他/质合.docx|5":"大","其他/质合.docx|6":"偶","其他/质合.docx|7":"大","其他/质合.docx|8":"质","其他/质合.docx|9":"大","其他/质合.docx|10":"合","其他/质合.docx|11":"小","其他/质合.docx|12":"奇","其他/质合.docx|13":"小","其他/质合.docx|14":"偶","其他/质合.docx|15":"小","其他/质合.docx|16":"质","其他/质合.docx|17":"小","其他/质合.docx|18":"合","其他/质合.docx|19":"奇","其他/质合.docx|20":"偶","其他/质合.docx|21":"奇","其他/质合.docx|22":"质","其他/质合.docx|23":"奇","其他/质合.docx|24":"合","其他/质合.docx|25":"偶","其他/质合.docx|26":"质","其他/质合.docx|27":"偶","其他/质合.docx|28":"合","其他/质合.docx|29":"质","其他/质合.docx|30":"合","智能推荐/智胆.docx|1":"①共识4","智能推荐/智胆.docx|2":"②精英4","智能推荐/智胆.docx|3":"③长期4","智能推荐/智胆.docx|4":"④近期4","智能推荐/智胆.docx|5":"⑤对冲4","智能推荐/智胆.docx|6":"⑥保底6","智能推荐/智杀.docx|1":"杀跨·3码","智能推荐/智杀.docx|2":"杀3跨","智能推荐/智杀.docx|3":"杀跨·4码","智能推荐/智杀.docx|4":"和尾·3码","智能推荐/智杀.docx|5":"杀3尾","智能推荐/智杀.docx|6":"和尾·4码","智能推荐/智杀.docx|7":"采用作者","导入/S1.docx|1":"开奖号","导入/S1.docx|2":"","导入/S1.docx|3":"","导入/S1.docx|4":"蓝号","导入/S1.docx|5":"跨度","导入/S1.docx|6":"和值","导入/S1.docx|7":"","导入/S1.docx|8":"","导入/S2.docx|1":"","导入/S2.docx|2":"","导入/S2.docx|3":"","导入/S2.docx|4":"","导入/S2.docx|5":"","导入/S3.docx|1":"","导入/S3.docx|2":"","导入/S3.docx|3":"","导入/S3.docx|4":"","导入/S3.docx|5":"","导入/S3.docx|6":"","导入/S4.docx|1":"","导入/S4.docx|2":"","导入/S4.docx|3":"","导入/S4.docx|4":"","导入/S4.docx|5":"","导入/S4.docx|6":"","导入/S4.docx|7":"","导入/S4.docx|8":"","导入/S4.docx|9":"","导入/S4.docx|10":"","导入/S4.docx|11":"","导入/S4.docx|12":"","导入/S4.docx|13":"","导入/S4.docx|14":"","导入/S4.docx|15":"","导入/S4.docx|16":"","导入/S5.docx|1":"12","导入/S5.docx|2":"23","导入/S5.docx|3":"34","导入/S5.docx|4":"45","导入/S5.docx|5":"56","导入/S5.docx|6":"","导入/S5.docx|7":"1","导入/S5.docx|8":"2","导入/S5.docx|9":"3","导入/S5.docx|10":"4","导入/S5.docx|11":"","导入/S6.docx|1":"","导入/S6.docx|2":"","导入/S6.docx|3":"","导入/S6.docx|4":"","导入/S6.docx|5":"","导入/S6.docx|6":"","导入/S6.docx|7":"","导入/S6.docx|8":"","导入/S6.docx|9":"","导入/S6.docx|10":"","导入/S6.docx|11":"","导入/S6.docx|12":"","导入/S6.docx|13":"","导入/S6.docx|14":"","导入/S6.docx|15":"","导入/S6.docx|16":"","导入/S6.docx|17":"","导入/S6.docx|18":"","导入/S6.docx|19":"","导入/S6.docx|20":"","导入/S6.docx|21":"","导入/S6.docx|22":"","导入/S6.docx|23":"","导入/S6.docx|24":"","导入/S6.docx|25":"","导入/S6.docx|26":"","导入/S6.docx|27":"","导入/S6.docx|28":"","导入/S7.docx|1":"","导入/S7.docx|2":"","导入/S7.docx|3":"","导入/S7.docx|4":"","导入/S7.docx|5":"","导入/S7.docx|6":"","导入/S7.docx|7":"","导入/S7.docx|8":"","导入/S7.docx|9":"","导入/S7.docx|10":"","导入/S7.docx|11":"","导入/S7.docx|12":"","导入/S7.docx|13":"","导入/S7.docx|14":"","导入/S7.docx|15":"","导入/S7.docx|16":"","导入/S7.docx|17":"","导入/S7.docx|18":"","导入/S7.docx|19":"","导入/S7.docx|20":"","导入/S7.docx|21":"","导入/S7.docx|22":"","导入/S7.docx|23":"","导入/S7.docx|24":"","导入/S7.docx|25":"","导入/S7.docx|26":"","导入/S7.docx|27":"","导入/S7.docx|28":"","导入/S7.docx|29":"","导入/S7.docx|30":"","导入/S7.docx|31":"","导入/S7.docx|32":"","导入/S7.docx|33":"","导入/S7.docx|34":"","导入/S7.docx|35":"","导入/S7.docx|36":"","导入/S7.docx|37":"","导入/S7.docx|38":"","导入/S7.docx|39":"","导入/S7.docx|40":"","导入/S7.docx|41":"","导入/S7.docx|42":"","导入/S8-1.docx|1":"B+5","导入/S8-1.docx|2":"CDEF/4","导入/S8-1.docx|3":"A+2","导入/S8-1.docx|4":"","导入/S8-1.docx|5":"A+B+1","导入/S8-1.docx|6":"F−B+1","导入/S8-1.docx|7":"ABC/3","导入/S8-1.docx|8":"","导入/S8-1.docx|9":"F+A","导入/S8-1.docx|10":"F−A+1","导入/S8-1.docx|11":"(F−E)+(D−C)","导入/S8-1.docx|12":"","导入/S8-1.docx|13":"F−B+10","导入/S8-1.docx|14":"E−B","导入/S8-1.docx|15":"E−C","导入/S8-2.docx|1":"(F−E)−(D−C)","导入/S8-2.docx|2":"D−A+7","导入/S8-2.docx|3":"F−A","导入/S8-2.docx|4":"","导入/S8-2.docx|5":"B+C","导入/S8-2.docx|6":"B+F+1","导入/S8-2.docx|7":"红6+2","导入/S8-2.docx|8":"","导入/S8-2.docx|9":"F+兰","导入/S8-2.docx|10":"大红−兰","导入/S8-2.docx|11":"(大奇+小奇)÷2","导入/S8-2.docx|12":"","导入/S8-2.docx|13":"F−B+7","导入/S8-2.docx|14":"平均+1","导入/S8-2.docx|15":"B−A","导入/S8-2.docx|16":"","导入/S8-2.docx|17":"F−C","导入/S8-2.docx|18":"A+B","导入/S8-3.docx|1":"兰−B+1","导入/S8-3.docx|2":"红5×5","导入/S8-3.docx|3":"兰×4","导入/S8-3.docx|4":"","导入/S8-3.docx|5":"F+兰","导入/S8-3.docx|6":"尾和+B","导入/S8-3.docx|7":"C+3","导入/S8-3.docx|8":"","导入/S8-3.docx|9":"C+4","导入/S8-3.docx|10":"A+C","导入/S8-3.docx|11":"D−A","导入/S8-3.docx|12":"","导入/S8-3.docx|13":"18−A","导入/S8-3.docx|14":"两期一位","导入/S8-3.docx|15":"F+A尾胆","导入/S8-3.docx|16":"","导入/S8-3.docx|17":"连号0.1","导入/S8-3.docx|18":"F−A+2","导入/S8-3.docx|19":"F−A−2","导入/S8-3.docx|20":"","导入/S8-3.docx|21":"B−A","导入/S8-3.docx|22":"跨度和+B","导入/S8-3.docx|23":"兰尾+20","导入/S8-3.docx|24":"","导入/S8-3.docx|25":"B×3.14","导入/S8-3.docx|26":"B×0.618","导入/S8-3优化.docx|1":"C-B+D","导入/S8-3优化.docx|2":"F+兰-B","导入/S8-3优化.docx|3":"大奇-4","导入/S8-3优化.docx|4":"0.618*F+10","导入/S8-3优化.docx|5":"F-A+1","导入/S8-3优化.docx|6":"F-A+2","导入/S8-3优化.docx|7":"E+F-C","导入/S8-3优化.docx|8":"大奇-5","导入/S8-3优化.docx|9":"F-1","导入/S8-3优化.docx|10":"F+兰","导入/S8-3优化.docx|11":"跨度+A","导入/S8-3优化.docx|12":"F-B+D","导入/S8-3优化.docx|13":"","导入/S8-3优化.docx|14":"命中/12","导入/S8-3优化.docx|15":"当期红球","导入/S8-3优化.docx|16":"共识三胆","导入/S8-3优化.docx|17":"判定","导入/S8-4.docx|1":"15.16.21.22","导入/S8-4.docx|2":"01.06/30.31","导入/S8-4.docx|3":"12450","导入/S8-4.docx|4":"","导入/S8-4.docx|5":"36789","导入/S8-4.docx|6":"1.5.9.13.17.21.25.29.33","导入/S8-4.docx|7":"2.6.10.14.18.22.26.30","导入/S8-4.docx|8":"","导入/S8-4.docx|9":"3.7.11.15.19.23.27.31","导入/S8-4.docx|10":"4.8.12.16.20.24.28.32","导入/S8-5.docx|1":"猪八戒","导入/S8-5.docx|2":"野茫茫","导入/S8-5.docx|3":"亲子","导入/S8-5.docx|4":"","导入/S8-5.docx|5":"红玉","导入/S8-5.docx|6":"人品","导入/S8-5.docx|7":"小宋","导入/S8-5.docx|8":"","导入/S8-5.docx|9":"海路","导入/S8-5.docx|10":"左飞","导入/S8-5.docx|11":"雪月","导入/S8-5.docx|12":"","导入/S8-5.docx|13":"","导入/S8-5.docx|14":"中华王","导入/S8-5.docx|15":"富贵鸟","导入/S8-5.docx|16":"程远","导入/S8-5.docx|17":"","导入/S8-5.docx|18":"喜悦","导入/S8-5.docx|19":"委婉","导入/S8-5.docx|20":"点点红","导入/S8-5.docx|21":"","导入/S8-5.docx|22":"花蝴蝶","导入/S8-5.docx|23":"鸭舌帽","导入/S8-5.docx|24":"七彩虹","导入/S8-5.docx|25":"","导入/S9-1.docx|1":"余辉","导入/S9-1.docx|2":"愫暮","导入/S9-1.docx|3":"牵绊","导入/S9-1.docx|4":"蓝颜","导入/S9-1.docx|5":"怡然","导入/S9-1.docx|6":"","导入/S9-1.docx|7":"尘封","导入/S9-1.docx|8":"刺心","导入/S9-1.docx|9":"魅眸","导入/S9-1.docx|10":"开岸","导入/S9-1.docx|11":"昔颜","导入/S9-1.docx|12":"","导入/S9-2.docx|1":"余辉","导入/S9-2.docx|2":"愫暮","导入/S9-2.docx|3":"牵绊","导入/S9-2.docx|4":"蓝颜","导入/S9-2.docx|5":"怡然","导入/S9-2.docx|6":"","导入/S9-2.docx|7":"尘封","导入/S9-2.docx|8":"刺心","导入/S9-2.docx|9":"魅眸","导入/S9-2.docx|10":"开岸","导入/S9-2.docx|11":"昔颜","导入/S9-2.docx|12":"","导入/S9-3.docx|1":"余辉","导入/S9-3.docx|2":"愫暮","导入/S9-3.docx|3":"牵绊","导入/S9-3.docx|4":"蓝颜","导入/S9-3.docx|5":"怡然","导入/S9-3.docx|6":"","导入/S9-3.docx|7":"尘封","导入/S9-3.docx|8":"刺心","导入/S9-3.docx|9":"魅眸","导入/S9-3.docx|10":"开岸","导入/S9-3.docx|11":"昔颜","导入/S9-3.docx|12":"","导入/S10-1.docx|1":"维迪","导入/S10-1.docx|2":"演绎","导入/S10-1.docx|3":"幽冉","导入/S10-1.docx|4":"李寒","导入/S10-1.docx|5":"新生","导入/S10-1.docx|6":"阿伦","导入/S10-1.docx|7":"克敌","导入/S10-1.docx|8":"流水","导入/S10-2.docx|1":"石门","导入/S10-2.docx|2":"连连","导入/S10-2.docx|3":"精益","导入/S10-2.docx|4":"万花","导入/S10-2.docx|5":"杀和王","导入/S10-2.docx|6":"虹桥客","导入/S10-2.docx|7":"胆拖","导入/S10-2.docx|8":"字段 9","导入/S8-6.docx|1":"微笑","导入/S8-6.docx|2":"绿色草原","导入/S8-6.docx|3":"蝴蝶飞飞","导入/S8-6.docx|4":"","导入/S8-6.docx|5":"秋风","导入/S8-6.docx|6":"码王","导入/S8-6.docx|7":"闹钟响起","导入/S8-6.docx|8":"","导入/S8-6.docx|9":"逍客","导入/S8-6.docx|10":"大虎","导入/S8-6.docx|11":"三毛流浪","导入/S8-6.docx|12":"","导入/S8-6.docx|13":"","导入/S8-6.docx|14":"彩民之光","导入/S8-6.docx|15":"断情公子","导入/S8-6.docx|16":"欢乐彩","导入/S8-6.docx|17":"","导入/S8-6.docx|18":"空空道人","导入/S8-6.docx|19":"谎言","导入/S8-6.docx|20":"大军","导入/S8-6.docx|21":"","导入/S8-6.docx|22":"小花花","导入/S8-6.docx|23":"独彩者","导入/S8-6.docx|24":"何仙姑","导入/S8-6.docx|25":"","导入/S8-7.docx|1":"叁红","导入/S8-7.docx|2":"彩神通","导入/S8-7.docx|3":"过江龙","导入/S8-7.docx|4":"","导入/S8-7.docx|5":"小试牛刀","导入/S8-7.docx|6":"玄天绝","导入/S8-7.docx|7":"东风破","导入/S8-7.docx|8":"","导入/S8-7.docx|9":"菊花开","导入/S8-7.docx|10":"鸿运当头","导入/S8-7.docx|11":"研究","导入/S8-7.docx|12":"","导入/S8-7.docx|13":"","导入/S8-7.docx|14":"好事情","导入/S8-7.docx|15":"主动权","导入/S8-7.docx|16":"大鲜","导入/S8-7.docx|17":"","导入/S8-7.docx|18":"彩王","导入/S8-7.docx|19":"桂东","导入/S8-7.docx|20":"烧仙草","导入/S8-7.docx|21":"","导入/S8-7.docx|22":"大圣弟","导入/S8-7.docx|23":"","导入/S8-7.docx|24":"","导入/S8-7.docx|25":"","导入/S8-8.docx|1":"代王","导入/S8-8.docx|2":"姑娘","导入/S8-8.docx|3":"扫地僧","导入/S8-8.docx|4":"","导入/S8-8.docx|5":"玉兔","导入/S8-8.docx|6":"百花","导入/S8-8.docx|7":"秋冬","导入/S8-8.docx|8":"","导入/S8-8.docx|9":"绿色","导入/S8-8.docx|10":"黑锋","导入/S8-8.docx|11":"太阳雨","导入/S8-8.docx|12":"","导入/S8-8.docx|13":"","导入/S8-8.docx|14":"鬼知道","导入/S8-8.docx|15":"张国栋","导入/S8-8.docx|16":"杏树","导入/S8-8.docx|17":"","导入/S8-8.docx|18":"诚实","导入/S8-8.docx|19":"黄昏","导入/S8-8.docx|20":"卧龙岗","导入/S8-8.docx|21":"","导入/S8-8.docx|22":"流星锤","导入/S8-8.docx|23":"清明节","导入/S8-8.docx|24":"老鬼","导入/S8-8.docx|25":"","导入/S8-9.docx|1":"豆豆","导入/S8-9.docx|2":"野心人","导入/S8-9.docx|3":"黑瞎子","导入/S8-9.docx|4":"","导入/S8-9.docx|5":"天仙配","导入/S8-9.docx|6":"天地","导入/S8-9.docx|7":"武则天","导入/S8-9.docx|8":"","导入/S8-9.docx|9":"爱彩人","导入/S8-9.docx|10":"飞花","导入/S8-9.docx|11":"丘壑","导入/S8-9.docx|12":"","导入/S8-9.docx|13":"","导入/S8-9.docx|14":"晚风吹","导入/S8-9.docx|15":"斌哥","导入/S8-9.docx|16":"","导入/S8-9.docx|17":"","导入/S8-9.docx|18":"","导入/S8-9.docx|19":"","导入/S8-9.docx|20":"","导入/S8-9.docx|21":"","导入/S8-9.docx|22":"","导入/S8-9.docx|23":"","导入/S8-9.docx|24":"","导入/S8-9.docx|25":"","导入/SL1.docx|1":"中神通","导入/SL1.docx|2":"太阳花","导入/SL1.docx|3":"流星雨","导入/SL1.docx|4":"","导入/SL1.docx|5":"金手指","导入/SL1.docx|6":"一刀流","导入/SL1.docx|7":"九宫格","导入/SL1.docx|8":"","导入/SL1.docx|9":"双橘颗粒","导入/SL1.docx|10":"四方赏晴","导入/SL1.docx|11":"大个子","导入/SL1.docx|12":"","导入/SL1.docx|13":"","导入/SL1.docx|14":"天干八卦","导入/SL1.docx|15":"天道酬勤","导入/SL1.docx|16":"威名","导入/SL1.docx|17":"","导入/SL1.docx|18":"小吴","导入/SL1.docx|19":"推手","导入/SL1.docx|20":"效率","导入/SL1.docx|21":"","导入/SL1.docx|22":"明明","导入/SL1.docx|23":"海尔兄弟","导入/SL1.docx|24":"瓷娃娃","导入/SL1.docx|25":"","导入/SL2.docx|1":"程远","导入/SL2.docx|2":"绿毛龟","导入/SL2.docx|3":"老夫子","导入/SL2.docx|4":"","导入/SL2.docx|5":"萌萌","导入/SL2.docx|6":"藏机","导入/SL2.docx|7":"西塘村","导入/SL2.docx|8":"","导入/SL2.docx|9":"采茶娘","导入/SL2.docx|10":"金钥匙","导入/SL2.docx|11":"黄家兄弟光","导入/SL2.docx|12":"","导入/SL2.docx|13":"","导入/SL2.docx|14":"姑妈","导入/SL2.docx|15":"小玄子","导入/SL2.docx|16":"海带丝","导入/SL2.docx|17":"","导入/SL2.docx|18":"睡不醒","导入/SL2.docx|19":"葡萄粒","导入/SL2.docx|20":"过江","导入/SL2.docx|21":"","导入/SL2.docx|22":"锦绣","导入/SL2.docx|23":"闯关东","导入/SL2.docx|24":"天机居士","导入/SL2.docx|25":"","导入/SL3.docx|1":"白斗星","导入/SL3.docx|2":"佛老怪","导入/SL3.docx|3":"冷笑","导入/SL3.docx|4":"","导入/SL3.docx|5":"大乱斗","导入/SL3.docx|6":"太行山","导入/SL3.docx|7":"安贝特","导入/SL3.docx|8":"","导入/SL3.docx|9":"小孔明","导入/SL3.docx|10":"招摇星","导入/SL3.docx|11":"有点歇顶","导入/SL3.docx|12":"","导入/SL3.docx|13":"","导入/SL3.docx|14":"瓷器活","导入/SL3.docx|15":"神笔马良","导入/SL3.docx|16":"笨鸡蛋","导入/SL3.docx|17":"","导入/SL3.docx|18":"蛋蛋","导入/SL3.docx|19":"贼王","导入/SL3.docx|20":"金丝猴","导入/SL3.docx|21":"","导入/SL3.docx|22":"陈龙翔","导入/SL3.docx|23":"不负众望","导入/SL3.docx|24":"二狗","导入/SL3.docx|25":"","导入/SL4.docx|1":"过眼云烟","导入/SL4.docx|2":"貂蝉公式","导入/SL4.docx|3":"大漠","导入/SL4.docx|4":"","导入/SL4.docx|5":"小鱼板","导入/SL4.docx|6":"红海蓝海","导入/SL4.docx|7":"老司机","导入/SL4.docx|8":"","导入/SL4.docx|9":"坏小子","导入/SL4.docx|10":"大长腿","导入/SL4.docx|11":"天天彩","导入/SL4.docx|12":"","导入/SL4.docx|13":"","导入/SL4.docx|14":"奇门遁甲","导入/SL4.docx|15":"安河桥","导入/SL4.docx|16":"片刻辰光","导入/SL4.docx|17":"","导入/SL4.docx|18":"花旗参","导入/SL4.docx|19":"山阴居士","导入/SL4.docx|20":"雨神","导入/SL4.docx|21":"","导入/SL4.docx|22":"大棉袄","导入/SL4.docx|23":"金刚钻","导入/SL4.docx|24":"故事书","导入/SL4.docx|25":"","导入/SL5.docx|1":"小姨妈","导入/SL5.docx|2":"文文","导入/SL5.docx|3":"蒙面人","导入/SL5.docx|4":"","导入/SL5.docx|5":"围桌","导入/SL5.docx|6":"琴声","导入/SL5.docx|7":"饺子皮","导入/SL5.docx|8":"","导入/SL5.docx|9":"","导入/SL5.docx|10":"","导入/SL5.docx|11":"","导入/SL5.docx|12":"","导入/SL5.docx|13":"","导入/SL5.docx|14":"","导入/SL5.docx|15":"","导入/SL5.docx|16":"","导入/SL5.docx|17":"","导入/SL5.docx|18":"","导入/SL5.docx|19":"","导入/SL5.docx|20":"","导入/SL5.docx|21":"","导入/SL5.docx|22":"","导入/SL5.docx|23":"","导入/SL5.docx|24":"","导入/SL5.docx|25":"","导入/SHD1.docx|1":"A","导入/SHD1.docx|2":"B","导入/SHD1.docx|3":"C","导入/SHD1.docx|4":"D","导入/SHD1.docx|6":"","导入/SHD1.docx|7":"E","导入/SHD1.docx|8":"F","导入/SHD1.docx|9":"G","导入/SHD1.docx|10":"H","导入/SHD1.docx|12":"","导入/SHD1.docx|13":"B·H·K·M","导入/SHD1.docx|14":"","导入/SHD1.docx|15":"A·G·L·N","导入/SHD1.docx|16":"","导入/SHD2.docx|1":"I","导入/SHD2.docx|2":"J","导入/SHD2.docx|3":"K","导入/SHD2.docx|4":"L","导入/SHD2.docx|6":"","导入/SHD2.docx|7":"M","导入/SHD2.docx|8":"N","导入/SHD2.docx|9":"O","导入/SHD2.docx|10":"P","导入/SHD2.docx|12":"","导入/SHD2.docx|13":"D·G·J·M","导入/SHD2.docx|14":"","导入/SHD2.docx|15":"A·H·J·O","导入/SHD2.docx|16":"","导入/SHG1.docx|1":"A·F·K·P","导入/SHG1.docx|2":"","导入/SHG1.docx|3":"A·B·C·D","导入/SHG1.docx|4":"","导入/SHG1.docx|5":"C·H·I·N","导入/SHG1.docx|6":"","导入/SHG1.docx|7":"I·J·K·L","导入/SHG1.docx|8":"","导入/SHG1.docx|9":"B·G·I·P","导入/SHG1.docx|10":"","导入/S8-杀红三档.docx|1":"杀10·推荐码","导入/S8-杀红三档.docx|2":"杀10·判定(容错≤1)","导入/S8-杀红三档.docx|3":"杀码策略1·推荐码","导入/S8-杀红三档.docx|4":"杀码策略1·判定(容错≤1)","导入/S8-杀红三档.docx|5":"杀码策略2·推荐码","导入/S8-杀红三档.docx|6":"杀码策略2·判定(容错≤1)","导入/S8-杀红三档.docx|7":"当期红球","导入/S8-杀红三档.docx|8":"错杀10/策略1/策略2","导入/S8-杀红三档.docx|9":"参与信号","导入/S8-杀红三档.docx|10":"口径备注","导入/S8-杀蓝5-10.docx|1":"杀5·推荐码","导入/S8-杀蓝5-10.docx|2":"杀5·判定","导入/S8-杀蓝5-10.docx|3":"杀10·推荐码①","导入/S8-杀蓝5-10.docx|4":"杀10·推荐码②","导入/S8-杀蓝5-10.docx|5":"杀10·判定","导入/S8-杀蓝5-10.docx|6":"当期蓝球","导入/S8-杀蓝5-10.docx|7":"错杀5/10","导入/S8-杀蓝5-10.docx|8":"补位来源","导入/S8-杀蓝5-10.docx|9":"口径备注","导入/S8-1R.docx|1":"C-1","导入/S8-1R.docx|2":"B+5","导入/S8-1R.docx|3":"A+2","导入/S8-1R.docx|4":"","导入/S8-1R.docx|5":"E-2","导入/S8-1R.docx|6":"A+B+1","导入/S8-1R.docx|7":"F+兰-B","导入/S8-1R.docx|8":"","导入/S8-1R.docx|9":"C+1","导入/S8-1R.docx|10":"F+1","导入/S8-1R.docx|11":"(F-E)-(D-C)","导入/S8-1R.docx|12":"","导入/S8-1R.docx|13":"兰尾+F","导入/S8-1R.docx|14":"B*3.14","导入/S8-1R.docx|15":"E+2","导入/S8-2R.docx|1":"兰尾+20","导入/S8-2R.docx|2":"平均+B","导入/S8-2R.docx|3":"34-跨度和","导入/S8-2R.docx|4":"","导入/S8-2R.docx|5":"B-A","导入/S8-2R.docx|6":"跨度和+C","导入/S8-2R.docx|7":"F-1","导入/S8-2R.docx|8":"","导入/S8-2R.docx|9":"1.5*D+10","导入/S8-2R.docx|10":"跨度-B","导入/S8-2R.docx|11":"34-A","导入/S8-2R.docx|12":"","导入/S8-2R.docx|13":"C-B+D","导入/S8-2R.docx|14":"D+1","导入/S8-2R.docx|15":"(C+D+E+F)/4","导入/S8-2R.docx|16":"","导入/S8-2R.docx|17":"兰+C","导入/S8-2R.docx|18":"E−B","导入/S8-1F.docx|1":"((A+(-8))*(兰尾+(2.5)))","导入/S8-1F.docx|2":"((C+(0.618))*(兰尾+(12)))","导入/S8-1F.docx|3":"((D+(6))*(E+(5)))","导入/S8-1F.docx|4":"","导入/S8-1F.docx|5":"((D+(6))*(红5+(5)))","导入/S8-1F.docx|6":"((E+(5))*(D+(6)))","导入/S8-1F.docx|7":"((E+(5))*(红4+(6)))","导入/S8-1F.docx|8":"","导入/S8-1F.docx|9":"((兰尾+(12))*(C+(0.618)))","导入/S8-1F.docx|10":"((兰尾+(12))*(红3+(0.618)))","导入/S8-1F.docx|11":"((兰尾+(2.5))*(A+(-8)))","导入/S8-1F.docx|12":"","导入/S8-1F.docx|13":"((兰尾+(2.5))*(红1+(-8)))","导入/S8-1F.docx|14":"((红1+(-8))*(兰尾+(2.5)))","导入/S8-1F.docx|15":"((红3+(0.618))*(兰尾+(12)))","导入/S8-2F.docx|1":"((A+(1.618))*(尾和+(12)))","导入/S8-2F.docx|2":"((兰+(3.14))*(尾和+(1.618)))","导入/S8-2F.docx|3":"((尾和+(1.618))*(兰+(3.14)))","导入/S8-2F.docx|4":"","导入/S8-2F.docx|5":"((尾和+(12))*(A+(1.618)))","导入/S8-2F.docx|6":"((尾和+(12))*(红1+(1.618)))","导入/S8-2F.docx|7":"((红1+(1.618))*(尾和+(12)))","导入/S8-2F.docx|8":"","导入/S8-2F.docx|9":"((A+(8))*(兰尾+(12)))","导入/S8-2F.docx|10":"((B+(-12))*(兰+(-10)))","导入/S8-2F.docx|11":"((B+(-12))*(兰尾+(-10)))","导入/S8-2F.docx|12":"","导入/S8-2F.docx|13":"((B+(0.5))*(C+(0.5)))","导入/S8-2F.docx|14":"((B+(0.5))*(红3+(0.5)))","导入/S8-2F.docx|15":"((C+(0.5))*(B+(0.5)))","导入/S8-2F.docx|16":"","导入/S8-2F.docx|17":"((C+(0.5))*(红2+(0.5)))","导入/S8-2F.docx|18":"((C+(2.718))*(F+(-16)))","导入/S13-1.docx|1":"十里温柔","导入/S13-1.docx|2":"三叉戟","导入/S13-1.docx|3":"爬雪山","导入/S13-1.docx|4":"詹天华","导入/S13-1.docx|5":"幸运星666","导入/S13-1.docx|6":"戏子","导入/S13-1.docx|7":"花胆","导入/S13-1.docx|8":"山丘","导入/S13-2.docx|1":"月千熙丽","导入/S13-2.docx|2":"天下第一","导入/S13-2.docx|3":"儒战小样","导入/S13-2.docx|4":"丐帮长老","导入/S13-2.docx|5":"仙道真人","导入/S13-2.docx|6":"罗同友","导入/S13-2.docx|7":"老鹰眼","导入/S13-2.docx|8":"隆中龙","导入/S13-3.docx|1":"三红封杀令","导入/S13-3.docx|2":"三红必杀","导入/S13-3.docx|3":"范小青","导入/S13-3.docx|4":"三枪毙红","导入/S13-3.docx|5":"老槐树","导入/S13-3.docx|6":"彩姐领航","导入/S13-3.docx|7":"三绝斩红","导入/S13-3.docx|8":"心意如水","导入/S13-4.docx|1":"刺槐树","导入/S13-4.docx|2":"大生意","导入/S13-4.docx|3":"倾城妃","导入/S13-4.docx|4":"猎户三红","导入/S13-4.docx|5":"布衣天下","导入/S13-4.docx|6":"林青璇","导入/S13-4.docx|7":"三叉绝红","导入/S13-4.docx|8":"木婉清","导入/S13-5.docx|1":"夏雨","导入/S13-5.docx|2":"银杏花","导入/S13-5.docx|3":"轩辕逸萧","导入/S13-5.docx|4":"胜者无招","导入/S13-5.docx|5":"不期而遇","导入/S13-5.docx|6":"喜鹊叫","导入/S13-5.docx|7":"前无古人","导入/S13-5.docx|8":"三弹穿杨","导入/S13-6.docx|1":"霍青桐","导入/S13-6.docx|2":"农村小军","导入/S13-6.docx|3":"桃李春风","导入/S13-6.docx|4":"公交车","导入/S13-6.docx|5":"倾城慕理","导入/S13-6.docx|6":"彩通双赢王","导入/S13-6.docx|7":"惊天动地","导入/S13-6.docx|8":"阳光2020","导入/S13-7.docx|1":"彩坛王子","导入/S13-7.docx|2":"步步登高","导入/S13-8.docx|1":"司徒龙晟","导入/S13-8.docx|2":"高手杀号","导入/S13-8.docx|3":"语兰","导入/S13-8.docx|4":"南宫越甲","导入/S13-8.docx|5":"紫馨蓝","导入/S13-8.docx|6":"四象诛红","导入/S13-8.docx|7":"紫霞仙子","导入/S13-8.docx|8":"四面楚歌","导入/S13-9.docx|1":"蝎子王者","导入/S13-9.docx|2":"封杀四红","导入/S13-9.docx|3":"红太狼","导入/S13-9.docx|4":"海安","导入/S13-9.docx|5":"七界武神","导入/S13-9.docx|6":"老古董","导入/S13-9.docx|7":"忧烟殇往","导入/S13-9.docx|8":"樱雪婷","导入/S13-10.docx|1":"泰山","导入/S13-10.docx|2":"老夫妻","导入/S13-10.docx|3":"郁雨君","导入/S13-10.docx|4":"四面包抄","导入/S13-10.docx|5":"康师傅","导入/S13-10.docx|6":"四红绝迹","导入/S13-10.docx|7":"苏仙大哥","导入/S13-10.docx|8":"清风暮雨","导入/S13-11.docx|1":"四大皆空","导入/S13-11.docx|2":"寒江雪柳","导入/S13-11.docx|3":"一码千金","导入/S13-11.docx|4":"四红禁区","导入/S13-11.docx|5":"蝴蝶蓝","导入/S13-11.docx|6":"四方绝红","导入/S13-11.docx|7":"萌到哭了","导入/S13-11.docx|8":"陕西彩仙","导入/S13-12.docx|1":"鲍伯玩彩","导入/S13-12.docx|2":"藏茗山","导入/S13-12.docx|3":"赤脚大伽","导入/S13-12.docx|4":"笨鸟先飞","导入/S13-12.docx|5":"瓮中鳖","导入/S13-12.docx|6":"小马哥","导入/S13-12.docx|7":"风生水起","导入/S13-13.docx|1":"零零發","导入/S13-13.docx|2":"土豆番薯","导入/S13-13.docx|3":"秦空","导入/S13-13.docx|4":"冰糖雪梨","导入/S13-13.docx|5":"五红归西","导入/S13-13.docx|6":"五绝封红","导入/S13-13.docx|7":"铁布衫","导入/S13-13.docx|8":"五雷轰红","导入/S13-14.docx|1":"谷上走","导入/S13-14.docx|2":"五行散红","导入/S13-14.docx|3":"沈璎璎","导入/S13-14.docx|4":"五指遮红","导入/S13-14.docx|5":"南丁格尔","导入/S13-14.docx|6":"五虎断红","导入/S13-14.docx|7":"晨曦骄阳","导入/S13-14.docx|8":"五煞围剿","导入/S13-15.docx|1":"五岳压顶","导入/S13-15.docx|2":"太白金星","导入/S13-15.docx|3":"金手指","导入/S13-16.docx|1":"马戏团","导入/S13-16.docx|2":"鑫无旁骛","导入/S13-16.docx|3":"忠诚彩神","导入/S14-1.docx|1":"赵云","导入/S14-1.docx|2":"长蛇阵","导入/S14-1.docx|3":"三原色","导入/S14-1.docx|4":"天空","导入/S14-1.docx|5":"大笑","导入/S14-1.docx|6":"矿泉水","导入/S14-2.docx|1":"大眼贼","导入/S14-2.docx|2":"胜券在握","导入/S14-2.docx|3":"刺心","导入/S14-2.docx|4":"尘封","导入/S14-2.docx|5":"开岸","导入/S14-2.docx|6":"愫暮","导入/S14-3.docx|1":"牵绊","导入/S14-3.docx|2":"蓝颜","导入/S14-3.docx|3":"八面玲珑","导入/S14-3.docx|4":"天花板","导入/S14-3.docx|5":"富甲一方","导入/S14-3.docx|6":"浑身是胆","导入/S14-4.docx|1":"金彩彩","导入/S14-5.docx|1":"笑笑肥","导入/S14-5.docx|2":"承影","导入/S14-5.docx|3":"十五代","导入/S14-5.docx|4":"四方兄","导入/S14-5.docx|5":"檀两下","导入/S14-5.docx|6":"民族风","导入/S14-6.docx|1":"老妇人","导入/S14-7.docx|1":"幸运儿","导入/S14-7.docx|2":"天空","导入/S14-7.docx|3":"领头羊","导入/S14-7.docx|4":"矿泉水","导入/S14-7.docx|5":"夏雨","导入/S14-7.docx|6":"六眼","导入/S14-7.docx|7":"喜忧掺半","导入/S14-7.docx|8":"料事如神","导入/S14-7.docx|9":"聪明蛋子","导入/S14-7.docx|10":"二毛毛","导入/S14-8.docx|1":"余运海","导入/S14-8.docx|2":"庐三瓜","导入/S14-8.docx|3":"江西赵四","导入/S14-8.docx|4":"钝墩","导入/S14-8.docx|5":"外星人","导入/S14-8.docx|6":"打铁匠","导入/S14-8.docx|7":"西北人","导入/S14-8.docx|8":"鬼精灵"};

// 2026-12-11：3D 第1-8/9-15/20/31-35页把停更作者移到页末，作者列下标随之变化。
// 手工账本键是 doc|行号|列下标，按下面映射把旧下标换到新下标，避免手工录入/判定错位。
// 数组下标=旧作者列序号（1 起），值=新作者列序号；只在 orderVersion 缺失时迁移一次。
const AUTHOR_ORDER_MIGRATION_20261211 = {"01-10数字系列/05.docx":[1,2,3,10,4,5,6,7,8,9],"01-10数字系列/08.docx":[1,6,7,8,2,3,9,4,10,5],"跨尾系列/跨2.docx":[1,2,3,4,5,6,7,8,11,10,9,12],"跨尾系列/尾1.docx":[4,5,6,1,2,3,7,8,9,10,11,12],"跨尾系列/二跨2.docx":[1,7,8,2,3,9,4,10,5,6,11],"跨尾系列/二尾2.docx":[6,7,8,9,1,10,2,3,4,11,5],"字母系列/SD2.docx":[1,3,4,5,6,7,8,2,9,10,11],"其他/天外.docx":[1,2,3,4,5,9,10,11,6,7,8],"其他/神话.docx":[1,2,3,4,5,6,10,11,7,8,9],"其他/大丰.docx":[1,2,5,6,7,4,8,9,10,11,3]};
const AUTHOR_ORDER_MIGRATION_20261211_FINAL = {"01-10数字系列/01.docx":[2,1,3,5,4,6,9,7,8,10],"01-10数字系列/02.docx":[2,1,3,5,4,7,6,8,9,10],"01-10数字系列/03.docx":[1,3,2,4,7,5,6,8,9,10],"01-10数字系列/04.docx":[1,2,4,5,3,6,8,7,9,10],"01-10数字系列/05.docx":[1,2,7,3,4,5,8,6,9,10],"01-10数字系列/06.docx":[2,1,3,4,5,6,7,8,9,10],"01-10数字系列/07.docx":[1,2,3,4,5,7,6,8,9,10],"01-10数字系列/08.docx":[1,3,2,4,5,6,7,8,9,10],"跨尾系列/尾1.docx":[3,1,2,4,5,6,7,8,9,10,11,12],"跨尾系列/尾2.docx":[1,3,2,4,5,6,7,8,9,10,11,12],"跨尾系列/二尾1.docx":[1,2,3,6,4,5,7,8,9,11,10,12],"字母系列/SD1.docx":[1,2,3,5,4,6,7,8,9,11,10],"字母系列/SD2.docx":[2,1,4,8,7,9,6,10,11,5,3],"其他/天外.docx":[3,5,4,6,2,1,8,7,9,10,11],"其他/神话.docx":[9,7,8,3,1,6,5,4,2,10,11],"其他/大丰.docx":[3,2,1,4,10,9,5,11,6,7,8]};

const AUTHOR_ORDER_MIGRATION_20261211_GLOBAL = {"01-10数字系列/04.docx|1":["01-10数字系列/01.docx",1],"01-10数字系列/07.docx|1":["01-10数字系列/01.docx",2],"01-10数字系列/08.docx|1":["01-10数字系列/01.docx",3],"01-10数字系列/05.docx|1":["01-10数字系列/01.docx",4],"01-10数字系列/05.docx|2":["01-10数字系列/01.docx",5],"01-10数字系列/02.docx|1":["01-10数字系列/01.docx",6],"01-10数字系列/03.docx|1":["01-10数字系列/01.docx",7],"01-10数字系列/04.docx|2":["01-10数字系列/01.docx",8],"01-10数字系列/07.docx|2":["01-10数字系列/01.docx",9],"01-10数字系列/03.docx|2":["01-10数字系列/01.docx",10],"01-10数字系列/02.docx|2":["01-10数字系列/02.docx",1],"01-10数字系列/01.docx|1":["01-10数字系列/02.docx",2],"01-10数字系列/01.docx|2":["01-10数字系列/02.docx",3],"01-10数字系列/03.docx|3":["01-10数字系列/02.docx",4],"01-10数字系列/08.docx|2":["01-10数字系列/02.docx",5],"01-10数字系列/06.docx|1":["01-10数字系列/02.docx",6],"01-10数字系列/05.docx|3":["01-10数字系列/02.docx",7],"01-10数字系列/06.docx|2":["01-10数字系列/02.docx",8],"01-10数字系列/06.docx|3":["01-10数字系列/02.docx",9],"01-10数字系列/07.docx|3":["01-10数字系列/02.docx",10],"01-10数字系列/01.docx|3":["01-10数字系列/03.docx",1],"01-10数字系列/04.docx|3":["01-10数字系列/03.docx",2],"01-10数字系列/08.docx|3":["01-10数字系列/03.docx",3],"01-10数字系列/07.docx|4":["01-10数字系列/03.docx",4],"01-10数字系列/05.docx|4":["01-10数字系列/03.docx",5],"01-10数字系列/03.docx|4":["01-10数字系列/03.docx",6],"01-10数字系列/04.docx|4":["01-10数字系列/03.docx",7],"01-10数字系列/02.docx|3":["01-10数字系列/03.docx",8],"01-10数字系列/01.docx|4":["01-10数字系列/03.docx",9],"01-10数字系列/03.docx|5":["01-10数字系列/03.docx",10],"01-10数字系列/02.docx|4":["01-10数字系列/04.docx",1],"01-10数字系列/04.docx|5":["01-10数字系列/04.docx",2],"01-10数字系列/03.docx|6":["01-10数字系列/04.docx",3],"01-10数字系列/04.docx|6":["01-10数字系列/04.docx",4],"01-10数字系列/01.docx|5":["01-10数字系列/04.docx",5],"01-10数字系列/06.docx|4":["01-10数字系列/04.docx",6],"01-10数字系列/03.docx|7":["01-10数字系列/04.docx",7],"01-10数字系列/05.docx|5":["01-10数字系列/04.docx",8],"01-10数字系列/02.docx|5":["01-10数字系列/04.docx",9],"01-10数字系列/06.docx|5":["01-10数字系列/04.docx",10],"01-10数字系列/05.docx|6":["01-10数字系列/05.docx",1],"01-10数字系列/05.docx|7":["01-10数字系列/05.docx",2],"01-10数字系列/02.docx|6":["01-10数字系列/05.docx",3],"01-10数字系列/07.docx|5":["01-10数字系列/05.docx",4],"01-10数字系列/02.docx|7":["01-10数字系列/05.docx",5],"01-10数字系列/01.docx|6":["01-10数字系列/05.docx",6],"01-10数字系列/07.docx|6":["01-10数字系列/05.docx",7],"01-10数字系列/03.docx|8":["01-10数字系列/05.docx",8],"01-10数字系列/04.docx|7":["01-10数字系列/05.docx",9],"01-10数字系列/06.docx|6":["01-10数字系列/05.docx",10],"01-10数字系列/05.docx|8":["01-10数字系列/06.docx",1],"01-10数字系列/01.docx|7":["01-10数字系列/06.docx",2],"01-10数字系列/01.docx|8":["01-10数字系列/06.docx",3],"01-10数字系列/06.docx|7":["01-10数字系列/06.docx",4],"01-10数字系列/07.docx|7":["01-10数字系列/06.docx",5],"01-10数字系列/04.docx|8":["01-10数字系列/06.docx",6],"01-10数字系列/07.docx|8":["01-10数字系列/06.docx",7],"01-10数字系列/08.docx|4":["01-10数字系列/06.docx",8],"01-10数字系列/01.docx|9":["01-10数字系列/06.docx",9],"01-10数字系列/05.docx|9":["01-10数字系列/06.docx",10],"01-10数字系列/07.docx|9":["01-10数字系列/07.docx",1],"01-10数字系列/04.docx|9":["01-10数字系列/07.docx",2],"01-10数字系列/02.docx|8":["01-10数字系列/07.docx",3],"01-10数字系列/07.docx|10":["01-10数字系列/07.docx",4],"01-10数字系列/06.docx|8":["01-10数字系列/07.docx",5],"01-10数字系列/02.docx|9":["01-10数字系列/07.docx",6],"01-10数字系列/06.docx|9":["01-10数字系列/07.docx",7],"01-10数字系列/04.docx|10":["01-10数字系列/07.docx",8],"01-10数字系列/02.docx|10":["01-10数字系列/07.docx",9],"01-10数字系列/03.docx|9":["01-10数字系列/07.docx",10],"01-10数字系列/01.docx|10":["01-10数字系列/08.docx",1],"01-10数字系列/06.docx|10":["01-10数字系列/08.docx",2],"01-10数字系列/03.docx|10":["01-10数字系列/08.docx",3],"01-10数字系列/08.docx|5":["01-10数字系列/08.docx",4],"01-10数字系列/08.docx|6":["01-10数字系列/08.docx",5],"01-10数字系列/08.docx|7":["01-10数字系列/08.docx",6],"01-10数字系列/08.docx|8":["01-10数字系列/08.docx",7],"01-10数字系列/05.docx|10":["01-10数字系列/08.docx",8],"跨尾系列/跨2.docx|1":["跨尾系列/跨1.docx",1],"跨尾系列/跨1.docx|1":["跨尾系列/跨1.docx",2],"跨尾系列/跨1.docx|2":["跨尾系列/跨1.docx",3],"跨尾系列/跨2.docx|2":["跨尾系列/跨1.docx",4],"跨尾系列/跨2.docx|3":["跨尾系列/跨1.docx",5],"跨尾系列/跨1.docx|3":["跨尾系列/跨1.docx",6],"跨尾系列/二跨2.docx|1":["跨尾系列/跨1.docx",7],"跨尾系列/跨1.docx|4":["跨尾系列/跨1.docx",8],"跨尾系列/跨2.docx|4":["跨尾系列/跨1.docx",9],"跨尾系列/跨1.docx|5":["跨尾系列/跨1.docx",10],"跨尾系列/跨1.docx|6":["跨尾系列/跨1.docx",11],"跨尾系列/跨2.docx|5":["跨尾系列/跨1.docx",12],"跨尾系列/跨2.docx|6":["跨尾系列/跨2.docx",1],"跨尾系列/跨2.docx|7":["跨尾系列/跨2.docx",2],"跨尾系列/跨1.docx|7":["跨尾系列/跨2.docx",3],"跨尾系列/跨1.docx|8":["跨尾系列/跨2.docx",4],"跨尾系列/跨1.docx|9":["跨尾系列/跨2.docx",5],"跨尾系列/跨1.docx|10":["跨尾系列/跨2.docx",6],"跨尾系列/跨1.docx|11":["跨尾系列/跨2.docx",7],"跨尾系列/二跨2.docx|2":["跨尾系列/跨2.docx",8],"跨尾系列/跨2.docx|10":["跨尾系列/跨2.docx",9],"跨尾系列/二跨2.docx|3":["跨尾系列/跨2.docx",10],"跨尾系列/二跨2.docx|4":["跨尾系列/跨2.docx",11],"跨尾系列/跨2.docx|8":["跨尾系列/跨2.docx",12],"跨尾系列/二跨2.docx|5":["跨尾系列/二跨1.docx",1],"跨尾系列/跨1.docx|12":["跨尾系列/二跨1.docx",2],"跨尾系列/二跨2.docx|6":["跨尾系列/二跨1.docx",3],"跨尾系列/跨2.docx|9":["跨尾系列/二跨1.docx",4],"跨尾系列/二跨1.docx|1":["跨尾系列/二跨1.docx",5],"跨尾系列/二跨1.docx|2":["跨尾系列/二跨1.docx",6],"跨尾系列/二跨1.docx|3":["跨尾系列/二跨1.docx",7],"跨尾系列/二跨1.docx|5":["跨尾系列/二跨1.docx",8],"跨尾系列/二跨1.docx|4":["跨尾系列/二跨1.docx",9],"跨尾系列/二跨1.docx|6":["跨尾系列/二跨1.docx",10],"跨尾系列/二跨1.docx|7":["跨尾系列/二跨1.docx",11],"跨尾系列/二跨2.docx|7":["跨尾系列/二跨1.docx",12],"跨尾系列/二跨2.docx|8":["跨尾系列/二跨2.docx",1],"跨尾系列/二跨1.docx|8":["跨尾系列/二跨2.docx",2],"跨尾系列/跨2.docx|11":["跨尾系列/二跨2.docx",3],"跨尾系列/二跨1.docx|9":["跨尾系列/二跨2.docx",4],"跨尾系列/二跨2.docx|9":["跨尾系列/二跨2.docx",5],"跨尾系列/二跨2.docx|10":["跨尾系列/二跨2.docx",6],"跨尾系列/二跨1.docx|10":["跨尾系列/二跨2.docx",7],"跨尾系列/二跨1.docx|11":["跨尾系列/二跨2.docx",8],"跨尾系列/二跨1.docx|12":["跨尾系列/二跨2.docx",9],"跨尾系列/二跨2.docx|11":["跨尾系列/二跨2.docx",10],"跨尾系列/跨2.docx|12":["跨尾系列/二跨2.docx",11],"跨尾系列/尾2.docx|1":["跨尾系列/尾1.docx",1],"跨尾系列/二尾1.docx|1":["跨尾系列/尾1.docx",2],"跨尾系列/二尾1.docx|2":["跨尾系列/尾1.docx",3],"跨尾系列/二尾1.docx|3":["跨尾系列/尾1.docx",4],"跨尾系列/尾2.docx|2":["跨尾系列/尾1.docx",5],"跨尾系列/尾2.docx|3":["跨尾系列/尾1.docx",6],"跨尾系列/尾2.docx|4":["跨尾系列/尾1.docx",7],"跨尾系列/二尾1.docx|4":["跨尾系列/尾1.docx",8],"跨尾系列/尾2.docx|5":["跨尾系列/尾1.docx",9],"跨尾系列/二尾1.docx|5":["跨尾系列/尾1.docx",10],"跨尾系列/尾2.docx|6":["跨尾系列/尾1.docx",11],"跨尾系列/二尾2.docx|1":["跨尾系列/尾1.docx",12],"跨尾系列/二尾1.docx|6":["跨尾系列/尾2.docx",1],"跨尾系列/二尾1.docx|7":["跨尾系列/尾2.docx",2],"跨尾系列/尾2.docx|7":["跨尾系列/尾2.docx",3],"跨尾系列/二尾1.docx|8":["跨尾系列/尾2.docx",4],"跨尾系列/二尾1.docx|9":["跨尾系列/尾2.docx",5],"跨尾系列/尾1.docx|1":["跨尾系列/尾2.docx",6],"跨尾系列/尾2.docx|8":["跨尾系列/尾2.docx",7],"跨尾系列/尾1.docx|2":["跨尾系列/尾2.docx",8],"跨尾系列/二尾2.docx|2":["跨尾系列/尾2.docx",9],"跨尾系列/二尾2.docx|3":["跨尾系列/尾2.docx",10],"跨尾系列/尾1.docx|3":["跨尾系列/尾2.docx",11],"跨尾系列/尾2.docx|9":["跨尾系列/尾2.docx",12],"跨尾系列/二尾1.docx|10":["跨尾系列/二尾1.docx",1],"跨尾系列/尾2.docx|10":["跨尾系列/二尾1.docx",2],"跨尾系列/二尾1.docx|11":["跨尾系列/二尾1.docx",3],"跨尾系列/二尾2.docx|4":["跨尾系列/二尾1.docx",4],"跨尾系列/尾2.docx|11":["跨尾系列/二尾1.docx",5],"跨尾系列/尾2.docx|12":["跨尾系列/二尾1.docx",6],"跨尾系列/二尾1.docx|12":["跨尾系列/二尾1.docx",7],"跨尾系列/二尾2.docx|5":["跨尾系列/二尾1.docx",8],"跨尾系列/尾1.docx|4":["跨尾系列/二尾1.docx",9],"跨尾系列/二尾2.docx|6":["跨尾系列/二尾1.docx",10],"跨尾系列/二尾2.docx|7":["跨尾系列/二尾1.docx",11],"跨尾系列/二尾2.docx|8":["跨尾系列/二尾1.docx",12],"跨尾系列/二尾2.docx|9":["跨尾系列/二尾2.docx",1],"跨尾系列/尾1.docx|5":["跨尾系列/二尾2.docx",2],"跨尾系列/尾1.docx|6":["跨尾系列/二尾2.docx",3],"跨尾系列/二尾2.docx|10":["跨尾系列/二尾2.docx",4],"跨尾系列/尾1.docx|7":["跨尾系列/二尾2.docx",5],"跨尾系列/尾1.docx|8":["跨尾系列/二尾2.docx",6],"跨尾系列/尾1.docx|9":["跨尾系列/二尾2.docx",7],"跨尾系列/尾1.docx|10":["跨尾系列/二尾2.docx",8],"跨尾系列/尾1.docx|11":["跨尾系列/二尾2.docx",9],"跨尾系列/尾1.docx|12":["跨尾系列/二尾2.docx",10],"其他/神话.docx|1":["字母系列/SD1.docx",3],"其他/神话.docx|2":["字母系列/SD1.docx",4],"字母系列/SD1.docx|3":["字母系列/SD1.docx",5],"其他/神话.docx|3":["字母系列/SD1.docx",6],"其他/神话.docx|4":["字母系列/SD1.docx",7],"其他/天外.docx|1":["字母系列/SD1.docx",8],"字母系列/SD1.docx|4":["字母系列/SD1.docx",9],"其他/天外.docx|2":["字母系列/SD1.docx",10],"字母系列/SD1.docx|5":["字母系列/SD1.docx",11],"字母系列/SD1.docx|6":["字母系列/SD2.docx",1],"字母系列/SD1.docx|7":["字母系列/SD2.docx",2],"字母系列/SD1.docx|8":["字母系列/SD2.docx",3],"其他/大丰.docx|2":["字母系列/SD2.docx",4],"字母系列/SD1.docx|9":["字母系列/SD2.docx",5],"其他/天外.docx|3":["字母系列/SD2.docx",6],"其他/神话.docx|5":["字母系列/SD2.docx",7],"其他/大丰.docx|3":["字母系列/SD2.docx",8],"字母系列/SD1.docx|10":["字母系列/SD2.docx",9],"字母系列/SD2.docx|1":["字母系列/SD2.docx",10],"字母系列/SD1.docx|11":["字母系列/SD2.docx",11],"字母系列/SD2.docx|2":["其他/天外.docx",1],"其他/天外.docx|4":["其他/天外.docx",2],"其他/天外.docx|5":["其他/天外.docx",3],"其他/神话.docx|6":["其他/天外.docx",4],"其他/神话.docx|7":["其他/天外.docx",5],"其他/神话.docx|8":["其他/天外.docx",6],"其他/神话.docx|9":["其他/天外.docx",7],"其他/天外.docx|6":["其他/天外.docx",8],"其他/天外.docx|7":["其他/天外.docx",9],"其他/大丰.docx|1":["其他/天外.docx",10],"其他/天外.docx|8":["其他/天外.docx",11],"其他/大丰.docx|4":["其他/神话.docx",1],"其他/神话.docx|10":["其他/神话.docx",2],"其他/大丰.docx|5":["其他/神话.docx",3],"字母系列/SD2.docx|3":["其他/神话.docx",4],"其他/大丰.docx|6":["其他/神话.docx",5],"字母系列/SD2.docx|5":["其他/神话.docx",6],"字母系列/SD2.docx|4":["其他/神话.docx",7],"其他/神话.docx|11":["其他/神话.docx",8],"其他/大丰.docx|7":["其他/神话.docx",9],"字母系列/SD2.docx|6":["其他/神话.docx",10],"其他/大丰.docx|8":["其他/神话.docx",11],"字母系列/SD2.docx|7":["其他/大丰.docx",1],"其他/天外.docx|9":["其他/大丰.docx",2],"字母系列/SD2.docx|8":["其他/大丰.docx",3],"其他/大丰.docx|9":["其他/大丰.docx",4],"其他/天外.docx|10":["其他/大丰.docx",5],"其他/天外.docx|11":["其他/大丰.docx",6],"字母系列/SD2.docx|9":["其他/大丰.docx",7],"其他/大丰.docx|10":["其他/大丰.docx",8],"字母系列/SD2.docx|10":["其他/大丰.docx",9],"其他/大丰.docx|11":["其他/大丰.docx",10],"字母系列/SD2.docx|11":["其他/大丰.docx",11]};
const AUTHOR_ORDER_MIGRATION_20261211_BX = {"字母系列/BX.docx":[7,5,11,3,8,1,9,2,6,4,10]};
function manualRowKey(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits ? String(Number(digits)) : "";
}

function emptyManualLedger() {
  return { version: MANUAL_EDITS_VERSION, orderVersion: 5, cells: {}, marks: {} };
}

/** 2026-12-11 列序迁移（两级）：baseline→applied(停更沉底)→final(综合排序)。
 *  两级表串行，已停在 orderVersion=2 的旧账本只补跑第二级；幂等。 */
function migrateManualLedgerColumnOrder(ledger) {
  const start = Number(ledger.orderVersion) || 0;
  if (start >= 5) return ledger;
  const remap = (map, table) => {
    const out = {};
    for (const [key, value] of Object.entries(map || {})) {
      const parts = key.split("|");
      const rule = parts.length === 3 ? table[parts[0]] : null;
      if (rule) {
        const oldIndex = Number(parts[2]);
        const newIndex = rule[oldIndex - 1];
        if (Number.isInteger(newIndex)) {
          out[`${parts[0]}|${parts[1]}|${newIndex}`] = value;
          continue;
        }
      }
      out[key] = value;
    }
    return out;
  };
  if (start < 2) {
    ledger.cells = remap(ledger.cells, AUTHOR_ORDER_MIGRATION_20261211);
    ledger.marks = remap(ledger.marks, AUTHOR_ORDER_MIGRATION_20261211);
  }
  if (start < 3) {
    ledger.cells = remap(ledger.cells, AUTHOR_ORDER_MIGRATION_20261211_FINAL);
    ledger.marks = remap(ledger.marks, AUTHOR_ORDER_MIGRATION_20261211_FINAL);
  }
  const remapGlobal = (map) => {
    const out = {};
    for (const [key, value] of Object.entries(map || {})) {
      const parts = key.split("|");
      const rule = parts.length === 3 ? AUTHOR_ORDER_MIGRATION_20261211_GLOBAL[`${parts[0]}|${parts[2]}`] : null;
      if (rule) out[`${rule[0]}|${parts[1]}|${rule[1]}`] = value;
      else out[key] = value;
    }
    return out;
  };
  if (start < 4) {
    ledger.cells = remapGlobal(ledger.cells);
    ledger.marks = remapGlobal(ledger.marks);
  }
  // 2026-12-11 第25页 11 位字母代号作者列整页排序：旧列位→新列位，账本跟随。
  if (start < 5) {
    ledger.cells = remap(ledger.cells, AUTHOR_ORDER_MIGRATION_20261211_BX);
    ledger.marks = remap(ledger.marks, AUTHOR_ORDER_MIGRATION_20261211_BX);
  }
  ledger.orderVersion = 5;
  return ledger;
}

function loadManualLedger() {
  try {
    const raw = window.localStorage.getItem(MANUAL_EDITS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (
      parsed && parsed.version === MANUAL_EDITS_VERSION
      && parsed.cells && typeof parsed.cells === "object"
      && parsed.marks && typeof parsed.marks === "object"
    ) {
      return migrateManualLedgerColumnOrder(parsed);
    }
  } catch (error) {
    // 账本损坏按空处理：对账只清「账本没记 + 云端也没有」的格子，不会误伤手工录入
  }
  // 2026-12-17 v1→v2 一次性迁移：旧账本仍在 v1 key 下，第三维是列下标。
  // 先补跑历史列序迁移（老账本可能停在 orderVersion<5），再把列下标换成作者名。
  try {
    const rawV1 = window.localStorage.getItem(MANUAL_EDITS_KEY_V1);
    const v1 = rawV1 ? JSON.parse(rawV1) : null;
    if (
      v1 && Number(v1.version) === 1
      && v1.cells && typeof v1.cells === "object"
      && v1.marks && typeof v1.marks === "object"
    ) {
      migrateManualLedgerColumnOrder(v1);
      const remapAuthor = (map) => {
        const out = {};
        for (const [key, value] of Object.entries(map || {})) {
          const parts = key.split("|");
          if (parts.length === 3) {
            const author = LEDGER_V1_TO_AUTHOR[`${parts[0]}|${parts[2]}`];
            const third = author == null ? `列${parts[2]}` : String(author);
            out[`${parts[0]}|${parts[1]}|${third}`] = value;
          } else {
            out[key] = value;
          }
        }
        return out;
      };
      v1.cells = remapAuthor(v1.cells);
      v1.marks = remapAuthor(v1.marks);
      v1.version = MANUAL_EDITS_VERSION;
      saveManualLedger(v1);
      return v1;
    }
  } catch (error) {
    // 旧账本迁移失败按空处理，不影响新账本
  }
  return emptyManualLedger();
}

function saveManualLedger(ledger) {
  try {
    window.localStorage.setItem(MANUAL_EDITS_KEY, JSON.stringify(ledger));
  } catch (error) {
    // 存不下只影响下次会话，不影响本次录入
  }
}

function manualCellKey(docId, rowNo, columnIndex, doc) {
  return `${docId}|${rowNo}|${String(doc?.columns?.[columnIndex] ?? columnIndex)}`;
}

/**
 * 用户改了起始号：所有页编号整体平移，账本的行号键必须跟着平移，
 * 否则手工录入的格子在新编号下找不到账本记录，下次启动会被当残留清掉。
 */
function shiftManualLedgerRowNumbers(delta) {
  if (!Number.isFinite(delta) || delta === 0) return;
  const ledger = loadManualLedger();
  const shifted = (map) => {
    const out = {};
    for (const [key, value] of Object.entries(map || {})) {
      const parts = key.split("|");
      if (parts.length === 3 && /^\d+$/.test(parts[1])) {
        const next = Number(parts[1]) + delta;
        out[`${parts[0]}|${next < 0 ? 0 : next}|${parts[2]}`] = value;
      } else {
        out[key] = value;
      }
    }
    return out;
  };
  ledger.cells = shifted(ledger.cells);
  ledger.marks = shifted(ledger.marks);
  saveManualLedger(ledger);
}

/** 用户手改了格子：记账，之后每次对账都保留这个格子。 */
function recordManualCell(archiveDocument, rowIndex, columnIndex, value) {
  if (!archiveDocument || !Number.isInteger(rowIndex) || !Number.isInteger(columnIndex)) return;
  const rowNo = manualRowKey(archiveDocument.rows?.[rowIndex]?.[0]);
  if (!rowNo) return;
  const ledger = loadManualLedger();
  ledger.cells[manualCellKey(archiveDocument.id, rowNo, columnIndex, archiveDocument)] = String(value ?? "");
  saveManualLedger(ledger);
}

/** 用户手改了对错符号：同样记账。 */
function recordManualMark(archiveDocument, rowIndex, columnIndex, mark) {
  if (!archiveDocument || !Number.isInteger(rowIndex) || !Number.isInteger(columnIndex)) return;
  const rowNo = manualRowKey(archiveDocument.rows?.[rowIndex]?.[0]);
  if (!rowNo) return;
  const ledger = loadManualLedger();
  ledger.marks[manualCellKey(archiveDocument.id, rowNo, columnIndex, archiveDocument)] = String(mark ?? "");
  saveManualLedger(ledger);
}

/**
 * 云端基线对账：清掉「账本没记、云端也没有」的本机格子。
 * 这些格子只可能是过期系统数据（旧判定、占位号、幽灵行值），清掉后任何新类型的残留
 * 都会在加载瞬间统一消失，不必再加专用补丁。
 * 公式页（ssqFormulas / ssqPickGroups）整页跳过：你随时自调公式，我不改写、不锁定，
 * 也不把本机按自定义公式算出的值当残留纠正。
 * 返回被清格数，便于自证。
 */
function enforceCloudBaseline(localList, cloudList, ledger) {
  if (!ledger || !Array.isArray(localList) || !Array.isArray(cloudList)) return 0;
  const cloudById = new Map(cloudList.map((doc) => [doc && doc.id, doc]));
  let cleared = 0;
  for (const doc of localList) {
    if (!doc || !Array.isArray(doc.rows)) continue;
    const cloudDoc = cloudById.get(doc.id);
    if (!cloudDoc || !Array.isArray(cloudDoc.rows)) continue;
    // v169：公式页（S8 系列）豁免「通用逐格对账」——本机按你自调公式重算的值合法，
    // 不能当残留纠正。但「编号超过云端激活窗口 + 1」的远期行一定是幽灵行：
    // 没有开奖号就没有输入，不可能算出预测值。旧版 mergeWithCloud 的 activeCeiling
    // 有「编号 ≥ 200」门槛（为 3D 编号体系设的），双色球页编号 105–140 永远够不着，
    // 所以 139/140 的残留一路 survives 到屏幕（用户报「46–49 页还是老样子」）。
    // 这里按公式页自己的云端激活窗口算上限，超出者整行清空，不查账本（幽灵行不可能
    // 有合法手工录入）；最新期 +1 的下一期预测行保留。
    if (doc.ssqFormulas || doc.ssqPickGroups) {
      const cloudActiveMax = cloudDoc.rows.reduce((max, cloudRow) => {
        const number = Number(manualRowKey(cloudRow?.[0]));
        if (!Number.isFinite(number)) return max;
        const hasValue = cloudRow.some((cell, index) => (
          index > 0 && String(cell ?? "").trim() !== ""
        ));
        return hasValue && number > max ? number : max;
      }, 0);
      if (cloudActiveMax > 0) {
        // 云端激活的最后一期（可能是下一期预测）就是屏幕该显示的最大编号；
        // 超过它的行没有开奖号作输入，一定是幽灵行。
        const ceiling = cloudActiveMax;
        doc.rows.forEach((row, rowIndex) => {
          const number = Number(manualRowKey(row?.[0]));
          if (!Number.isFinite(number)) return;
          const cloudIndex = cloudDoc.rows.findIndex((cr) => (
            manualRowKey(cr?.[0]) === manualRowKey(row?.[0])
          ));
          const cloudRow = cloudDoc.rows[cloudIndex] || [];
          const cloudMarkRow = Array.isArray(cloudDoc.marks) ? cloudDoc.marks[cloudIndex] : null;
          const cloudRowActive = cloudRow.some((cell, i) => (
            i > 0 && String(cell ?? "").trim() !== ""
          ));
          const cloudMarkActive = (cloudMarkRow || []).some((cell) => String(cell ?? "").trim() !== "");
          // 幽灵行：编号超云端激活窗口，整行清；
          // 内部空行：云端 row 与 marks 都空（未开奖/无输入），本机残留值也清。
          // 自调公式算出的下一期预测行（编号 ≤ max 且云端有值）不受影响。
          const ghost = number > ceiling;
          const deadRow = !ghost && !cloudRowActive && !cloudMarkActive;
          if (!ghost && !deadRow) return;
          const rowNo = manualRowKey(row?.[0]);
          for (let c = 1; c < row.length; c += 1) {
            const key = manualCellKey(doc.id, rowNo, c, doc);
            if (Object.prototype.hasOwnProperty.call(ledger.cells, key)) continue;
            if (String(row[c] ?? "").trim()) { row[c] = ""; cleared += 1; }
          }
          const markRow = Array.isArray(doc.marks) ? doc.marks[rowIndex] : null;
          if (markRow) {
            for (let c = 1; c < markRow.length; c += 1) {
              const key = manualCellKey(doc.id, rowNo, c, doc);
              if (Object.prototype.hasOwnProperty.call(ledger.marks, key)) continue;
              if (String(markRow[c] ?? "").trim()) { markRow[c] = ""; cleared += 1; }
            }
          }
        });
      }
      continue;
    }
    const cloudRowIndex = new Map();
    cloudDoc.rows.forEach((row, index) => {
      const key = manualRowKey(row?.[0]);
      if (key && !cloudRowIndex.has(key)) cloudRowIndex.set(key, index);
    });
    doc.rows.forEach((row, rowIndex) => {
      if (!Array.isArray(row)) return;
      const rowNo = manualRowKey(row[0]);
      if (!rowNo) return;
      const cloudIndex = cloudRowIndex.get(rowNo);
      if (cloudIndex === undefined) return;   // 本机独有行（提前录入/新增行）：保守保留
      const cloudRow = cloudDoc.rows[cloudIndex] || [];
      // 整行云端无号码 = 未开奖 / 幽灵行：这一行不可能有合法判定，整行判定都清。
      // 已开奖行即使云端 marks 为空也绝不动判定——很多页的判定是前端渲染时算的
      // overlay（逐位标绿 / judgeSsqPicks），不落进云端 marks，不能当残留清。
      // v169：S6/S7（第 44/45 页）正文全在 marks 里、rows 恒空——只看 rows 会把
      // 合法判定符号当残留清掉，页面随即折叠到只剩一行（用户报「数据看不见」）。
      // 判定行的「激活」判据必须把云端 marks 一起算进来。
      const cloudRowActive = cloudRow.some((cell, index) => (
        index > 0 && String(cell ?? "").trim() !== ""
      ));
      const cloudMarkRow = Array.isArray(cloudDoc.marks) ? cloudDoc.marks[cloudIndex] : null;
      const cloudMarkActive = (cloudMarkRow || []).some((cell) => String(cell ?? "").trim() !== "");
      const localMarkRow = Array.isArray(doc.marks) ? doc.marks[rowIndex] : null;
      const colCount = Math.max(Array.isArray(doc.columns) ? doc.columns.length : 0, row.length);
      for (let c = 1; c < colCount; c += 1) {
        const key = manualCellKey(doc.id, rowNo, c, doc);
        if (
          !Object.prototype.hasOwnProperty.call(ledger.cells, key)
          && String(row[c] ?? "").trim()
          && !String(cloudRow[c] ?? "").trim()
        ) {
          row[c] = "";
          cleared += 1;
        }
        // v264 修复「空号码却有对错判定」残留（2026-12-20）：
        // 旧判据用整行 cloudRowActive——只要本行任意一列有号码，整行判定都不清。
        // 于是「彩笔生花」这类号码早已被清空、判定符号却留在 localStorage 的格子
        // 永远逃过清理（第9/10页 297-300 期线上空号带 ✕ 即此）。改为逐格判断：
        // 该格云端号码为空 且 云端判定也为空 且 本机判定非空 → 判为残留，清掉。
        // 公式页（S2-S7：rows 恒空、判定本体在 marks）由上面的整页 continue 保护，
        // 不进这里；手改账本记过的格子照旧尊重。
        if (
          localMarkRow
          && !String(cloudRow[c] ?? "").trim()
          && !String(cloudMarkRow?.[c] ?? "").trim()
          && !Object.prototype.hasOwnProperty.call(ledger.marks, key)
          && String(localMarkRow[c] ?? "").trim()
        ) {
          localMarkRow[c] = "";
          cleared += 1;
        }
        // v169 补回：旧版对账把 marks-only 页（S6/S7）的合法判定清掉后，本机存档
        // 里已是空的；即使修好判据也不会自己长回来。云端有值、本机空、账本没记
        // 的格子按云端恢复，页面才不会停在「全空 + 折叠」状态。
        if (
          cloudMarkActive && localMarkRow
          && !Object.prototype.hasOwnProperty.call(ledger.marks, key)
          && !String(localMarkRow[c] ?? "").trim()
          && String(cloudMarkRow?.[c] ?? "").trim()
        ) {
          localMarkRow[c] = cloudMarkRow[c];
        }
      }
    });
  }
  return cleared;
}

/**
 * 老用户首次升级：本机快照里有历史手工录入但还没有账本。
 * 把「本机非空且与云端不同」的格子记为手工，保住录入；只记非空值，避免把云端数据
 * 记成手工空值反过来盖掉云端。已知系统残留须先由 restoreCloudVerdicts /
 * purgeFutureVerdicts / activeCeiling 清掉再调用本函数。
 */
function migrateManualLedger(localList, cloudList) {
  const ledger = emptyManualLedger();
  const cloudById = new Map((cloudList || []).map((doc) => [doc && doc.id, doc]));
  for (const doc of (localList || [])) {
    if (!doc || !Array.isArray(doc.rows)) continue;
    if (doc.ssqFormulas || doc.ssqPickGroups) continue;
    const cloudDoc = cloudById.get(doc.id);
    if (!cloudDoc || !Array.isArray(cloudDoc.rows)) continue;
    const cloudRowIndex = new Map();
    cloudDoc.rows.forEach((row, index) => {
      const key = manualRowKey(row?.[0]);
      if (key && !cloudRowIndex.has(key)) cloudRowIndex.set(key, index);
    });
    // 已知系统数据列永不记为手工：S1 的开奖号/蓝号/跨度/和值由 feed 灌入，
    // 历史快照里若残留占位号（01–06 + 蓝 07），记成手工就再也清不掉了。
    const systemColumns = new Set();
    const imp = cloudDoc.ssqImport;
    if (imp) {
      [imp.openColumn, imp.blueColumn, imp.spanColumn, imp.sumColumn]
        .map((v) => Number(v))
        .filter((v) => Number.isInteger(v) && v > 0)
        .forEach((v) => systemColumns.add(v));
    }
    // 超出云端激活窗口的行是远期幽灵行，同样不记为手工。
    const cloudActiveMax = cloudDoc.rows.reduce((max, row) => {
      const number = Number(manualRowKey(row?.[0]));
      if (!number) return max;
      const hasValue = row.some((cell, index) => index > 0 && String(cell ?? "").trim() !== "");
      return hasValue && number > max ? number : max;
    }, 0);
    const activeCeiling = cloudActiveMax >= 200 ? cloudActiveMax + 2 : Number.POSITIVE_INFINITY;
    doc.rows.forEach((row, rowIndex) => {
      const rowNo = manualRowKey(row?.[0]);
      if (!rowNo) return;
      const cloudIndex = cloudRowIndex.get(rowNo);
      if (cloudIndex === undefined) return;
      const cloudRow = cloudDoc.rows[cloudIndex] || [];
      // 整行云端全空（除编号列）= 未激活行；本机的值只可能是残留或旧期幽灵数据，
      // 一律不记为手工，交给对账清掉。已开奖行即使个别格云端空，也照常记手工。
      const cloudRowActive = cloudRow.some((cell, index) => (
        index > 0 && String(cell ?? "").trim() !== ""
      ));
      if (!cloudRowActive) return;
      const beyondWindow = Number(rowNo) > activeCeiling;
      const cloudMarkRow = Array.isArray(cloudDoc.marks) ? cloudDoc.marks[cloudIndex] : null;
      const localMarkRow = Array.isArray(doc.marks) ? doc.marks[rowIndex] : null;
      const colCount = Math.max(Array.isArray(doc.columns) ? doc.columns.length : 0, row.length);
      for (let c = 1; c < colCount; c += 1) {
        const key = manualCellKey(doc.id, rowNo, c, doc);
        const localValue = String(row[c] ?? "").trim();
        if (
          !beyondWindow && !systemColumns.has(c) && localValue
          && localValue !== String(cloudRow[c] ?? "").trim()
        ) {
          ledger.cells[key] = localValue;
        }
        const localMark = String(localMarkRow?.[c] ?? "").trim();
        if (
          !beyondWindow && localMark && cloudMarkRow
          && localMark !== String(cloudMarkRow[c] ?? "").trim()
        ) {
          ledger.marks[key] = localMark;
        }
      }
    });
  }
  ledger.migrated = true;
  saveManualLedger(ledger);
  return ledger;
}

/**
 * 纯服务器判定页（图带页 16–19）的对错判定自愈：
 * 判定来自源站图片、维护端按 judge_kill 统一重算，本机从不手工维护这些格。
 * 但「本机存档优先」的合并规则会让浏览器里存的旧判定一直盖住云端新判定，
 * 用户的表现就是「维护端改了、屏幕没变」。启动时按编号对齐，把云端判定
 * 覆盖回本机文档——只改 marks，不碰号码/列名。
 * 只对 CLOUD_VERDICT_PAGE_IDS 生效，且不写回本机存档（下次仍从云端取）。
 * 2026-11-30 加（219 格判定重判事故）。
 */
/**
 * v178 通用系统判定归一：普通页判定也以云端/静态基线为准。
 * 起因：第23页「财运」12-02 已按 kill-one 重判落盘，线上静态数据也已更新，
 * 但浏览器 localStorage 里旧 marks 被「本机优先」合并规则保住，屏幕一直是旧符号。
 * 只覆盖「基线有值 + 手工账本没记」的格子；账本记过的照旧尊重用户手改。
 * 公式页豁免——用户自调公式算出的判定不能被基线覆盖。
 */
function restoreSystemVerdicts(localList, cloudList, ledger) {
  if (!Array.isArray(localList) || !Array.isArray(cloudList) || !ledger) return 0;
  const cloudById = new Map(cloudList.filter(Boolean).map((doc) => [doc.id, doc]));
  const rowKey = (value) => {
    const digits = String(value ?? "").replace(/\D/g, "");
    return digits ? String(Number(digits)) : "";
  };
  let restored = 0;
  for (const doc of localList) {
    if (!doc || !Array.isArray(doc.rows) || !Array.isArray(doc.marks)) continue;
    if (doc.ssqFormulas || doc.ssqPickGroups) continue;
    const cloudDoc = cloudById.get(doc.id);
    if (!cloudDoc || !Array.isArray(cloudDoc.rows) || !Array.isArray(cloudDoc.marks)) continue;
    const cloudByNumber = new Map();
    cloudDoc.rows.forEach((row, index) => {
      const key = rowKey(row?.[0]);
      if (key && !cloudByNumber.has(key)) cloudByNumber.set(key, index);
    });
    doc.rows.forEach((row, index) => {
      const key = rowKey(row?.[0]);
      const cloudIndex = key ? cloudByNumber.get(key) : undefined;
      if (cloudIndex === undefined) return;
      const localLine = doc.marks[index];
      const cloudLine = cloudDoc.marks[cloudIndex] || [];
      if (!Array.isArray(localLine)) return;
      cloudLine.forEach((mark, columnIndex) => {
        if (columnIndex >= localLine.length) return;
        const cellKey = manualCellKey(doc.id, key, columnIndex, doc);
        if (Object.prototype.hasOwnProperty.call(ledger.marks, cellKey)) return;
        if (!String(mark ?? "").trim()) return;
        if (String(mark) !== String(localLine[columnIndex] ?? "")) {
          localLine[columnIndex] = String(mark);
          restored += 1;
        }
      });
    });
  }
  return restored;
}

function restoreCloudVerdicts(localList, cloudList) {
  const ids = ["跨尾系列/彩SW.docx", "跨尾系列/彩SK.docx",
    "跨尾系列/澳SW.docx", "跨尾系列/澳SK.docx"];
  // 与 mergeWithCloud 内的 rowNumberKey 同口径（此处是独立函数，不能引用其内部定义）
  const rowKey = (value) => {
    const digits = String(value ?? "").replace(/\D/g, "");
    return digits ? String(Number(digits)) : "";
  };
  let restored = 0;
  ids.forEach((id) => {
    const cloud = (cloudList || []).find((doc) => doc && doc.id === id);
    const local = (localList || []).find((doc) => doc && doc.id === id);
    if (!cloud || !local || !Array.isArray(cloud.marks) || !Array.isArray(local.marks)) {
      return;
    }
    const cloudByNumber = new Map();
    (cloud.rows || []).forEach((row, index) => {
      const key = rowKey(row[0]);
      if (key && !cloudByNumber.has(key)) {
        cloudByNumber.set(key, cloud.marks[index] || []);
      }
    });
    (local.rows || []).forEach((row, index) => {
      const key = rowKey(row[0]);
      const source = key ? cloudByNumber.get(key) : null;
      if (!source) {
        return;
      }
      const localLine = local.marks[index];
      if (!Array.isArray(localLine)) {
        return;
      }
      source.forEach((mark, columnIndex) => {
        if (columnIndex < localLine.length && String(mark ?? "") !== String(localLine[columnIndex] ?? "")) {
          localLine[columnIndex] = String(mark ?? "");
          restored += 1;
        }
      });
    });
  });
  return restored;
}

/**
 * 以云端结构为准、按列名 + 行编号把本机号码搬过去。
 * 列名被改过时按同一列位置兜底，尽量不丢录入；
 * 行按编号对齐，本机独有行整行保留，对错符号两端取并集（本机手工优先）。
 */
/**
 * v277 永久根治：启动链路「编号窗口陈旧整页让位」自检。
 * 判定口径与 mergeWithCloud 内的 numberingWindowStale 完全一致：两端编号集合都非空、
 * 且无任何交集（如本机旧存档 310–361、云端 105–147，是改版前后两套编号体系），
 * 说明本机这份存档属于旧版页面，逐格对齐毫无意义，整页采用云端系统数据。
 *
 * 为什么必须单独做：mergeWithCloud 里的让位只在「立即同步」或「云端版本号变化触发的
 * 自动同步」里跑。若本机 baseVersion 已是最新（cloudNeedsSync=false），启动根本不会
 * 走 mergeWithCloud，本机旧存档就一直赖在屏幕上（2026-12-22 第69页事故：Safari 存
 * 310 起旧版，云端已是 105–147 含147预测行，实屏却一直显示旧版）。启动时无条件跑
 * 一次这道自检，不依赖版本号变化，从根上堵住这个盲区。
 *
 * 手工录入不丢：整页让位后 restoreSystemVerdicts / enforceCloudBaseline 会按
 * MANUAL_EDITS 账本恢复手改格子（与 ?cloud=1 重建同一路径）。
 * 返回被整页让位的页数，便于自证与日志。
 */
function healStaleNumberingWindows(localList, cloudList) {
  if (!Array.isArray(localList) || !Array.isArray(cloudList)) return 0;
  // 独立 rowNumberKey，口径必须与 mergeWithCloud 内同名函数一致（不能引用其内部定义）
  const rowNumberKey = (value) => {
    const digits = String(value ?? "").replace(/\D/g, "");
    return digits ? String(Number(digits)) : "";
  };
  const numberSet = (list) => new Set((list || [])
    .map((row) => rowNumberKey(row?.[0]))
    .filter(Boolean));
  const cloudById = new Map(cloudList.filter(Boolean).map((doc) => [doc.id, doc]));
  let healed = 0;
  localList.forEach((localDoc, index) => {
    if (!localDoc || !Array.isArray(localDoc.rows)) return;
    const cloudDoc = cloudById.get(localDoc.id);
    if (!cloudDoc || !Array.isArray(cloudDoc.rows)) return;
    const localNumbers = numberSet(localDoc.rows);
    const cloudNumbers = numberSet(cloudDoc.rows);
    const stale = localNumbers.size > 0 && cloudNumbers.size > 0
      && ![...cloudNumbers].some((key) => localNumbers.has(key));
    if (!stale) return;
    localList[index] = {
      ...clone(cloudDoc),
      markOrder: undefined,
      marks: normalizeMarks(cloudDoc.marks, cloudDoc.rows.length, cloudDoc.columns.length),
    };
    healed += 1;
  });
  return healed;
}

/**
 * v282 永久根治：系统公式页「汇总列旧存档」整页让位自检。
 * 第46页改造后，Safari 本机旧存档里编号窗口仍是 105–148（与静态一致），
 * 所以 v277 的编号窗口自检不触发；而 enforceCloudBaseline 又对公式页豁免通用逐格对账，
 * 导致旧存档中的「共识5胆 / 命中/5 / 当期红球 / 判定」汇总列长期盖住新数据
 * （2026-12-23 实屏事故）。
 *
 * 判定口径（保守，只动系统公式页）：
 * 1) 云端该页有 ssqFormulas / ssqPickGroups（系统生成页，不是作者录入页）；
 * 2) 两端列名完全一致（结构同版，只可能是内容过期）；
 * 3) 手工录入账本里没有该页任何记录（尊重用户自调公式/手改）；
 * 4) 按行编号对齐后，任一汇总展示列的值与云端不同。
 * 命中即整页让位云端并立即落盘；手工录入由后续 restore 阶段照常恢复。
 */
function healStaleSystemFormulaPages(localList, cloudList, ledger) {
  if (!Array.isArray(localList) || !Array.isArray(cloudList)) return 0;
  const SUMMARY_COL = /^(共识\d+胆|共识三胆|命中\/\d+|命中\/12|当期红球|判定|最终胆码.*)$/;
  const cloudById = new Map(cloudList.filter(Boolean).map((doc) => [doc.id, doc]));
  const manualKeys = [...Object.keys(ledger?.cells || {}), ...Object.keys(ledger?.marks || {})];
  const rowKey = (row) => String(row?.[0] ?? "").replace(/\D/g, "");
  let healed = 0;
  localList.forEach((localDoc, index) => {
    if (!localDoc || !Array.isArray(localDoc.rows)) return;
    const cloudDoc = cloudById.get(localDoc.id);
    if (!cloudDoc || !Array.isArray(cloudDoc.rows)) return;
    if (!cloudDoc.ssqFormulas && !cloudDoc.ssqPickGroups) return;
    if (JSON.stringify(localDoc.columns) !== JSON.stringify(cloudDoc.columns)) return;
    if (manualKeys.some((key) => key.startsWith(`${localDoc.id}|`))) return;
    const summaryCols = (cloudDoc.columns || [])
      .map((name, columnIndex) => ({ name: String(name ?? "").trim(), columnIndex }))
      .filter(({ name }) => SUMMARY_COL.test(name));
    if (!summaryCols.length) return;
    const cloudByNum = new Map(cloudDoc.rows.map((row) => [rowKey(row), row]));
    const stale = localDoc.rows.some((row) => {
      const cloudRow = cloudByNum.get(rowKey(row));
      if (!cloudRow) return false;
      return summaryCols.some(({ columnIndex }) => (
        String(row[columnIndex] ?? "") !== String(cloudRow[columnIndex] ?? "")
      ));
    });
    if (!stale) return;
    localList[index] = {
      ...clone(cloudDoc),
      markOrder: undefined,
      marks: normalizeMarks(cloudDoc.marks, cloudDoc.rows.length, cloudDoc.columns.length),
    };
    healed += 1;
  });
  return healed;
}

function mergeWithCloud(localList, cloudList) {
  // 行首编号归一成数字串（"105"/"0105" 都归一），用于两端按编号对齐行。
  // 同步绝不能按行位置对齐：两端行窗口不一致时（云端补了新行、本机还是旧窗口），
  // 按位置硬对齐会把号码整体错位、互相覆盖，表现为「丢了很多数据」（v73 事故）。
  function rowNumberKey(value) {
    const digits = String(value ?? "").replace(/\D/g, "");
    return digits ? String(Number(digits)) : "";
  }
  const byId = new Map((localList || []).map((doc) => [doc.id, doc]));
  const merged = cloudList.map((cloudDoc) => {
    const localDoc = byId.get(cloudDoc.id);
    if (!localDoc) {
      return {
        ...cloudDoc,
        markOrder: undefined,
        // 新上线的页（云端新增）：判定直接采用云端预算好的结果，
        // 不能清空——否则新页在全设备上都显示「未标记」（v97 修复 SHD 130 事故根因之一）
        marks: normalizeMarks(cloudDoc.marks, cloudDoc.rows.length, cloudDoc.columns.length),
      };
    }
    // 列名 → 本机列位映射。列名在任一端重复（如 SHD 页两个「统计」列）或为空名占位时，
    // indexOf 只会命中第一个同名列，把第二组的值/判定串到第一组上（v97 修复：
    // SHD1 130 期第二组统计「01 06 20 23」被判成第一组统计的 ✕）——这类列一律按列位对齐。
    const localNameCounts = new Map();
    (localDoc.columns || []).forEach((name) => {
      const key = String(name ?? "");
      localNameCounts.set(key, (localNameCounts.get(key) || 0) + 1);
    });
    const cloudNameCounts = new Map();
    (cloudDoc.columns || []).forEach((name) => {
      const key = String(name ?? "");
      cloudNameCounts.set(key, (cloudNameCounts.get(key) || 0) + 1);
    });
    const columnMap = cloudDoc.columns.map((name) => {
      const key = String(name ?? "");
      if (!key.trim()
        || (cloudNameCounts.get(key) || 0) > 1
        || (localNameCounts.get(key) || 0) > 1) {
        return -1;
      }
      const index = (localDoc.columns || []).indexOf(name);
      return index > 0 ? index : -1;
    });
    // 红球定胆作者页（SHD 系列）：格子与判定全部由维护端 Python 预算，本机没有
    // 手工维护的判定，一律以云端为准——否则云端重算后旧判定会一直赖在本机。
    // 图带页（彩SW/彩SK/澳SW/澳SK，第 16–19 页）同理：对错来自源站图自带判定，
    // 2026-11-30 维护端已按 judge_kill 统一重算 219 格；本机存档里的旧判定必须让位，
    // 否则「本机手工优先」会把已修正的判定重新盖回错误值（用户报「看不到改动」）。
    const CLOUD_VERDICT_PAGE_IDS = [
      "跨尾系列/彩SW.docx", "跨尾系列/彩SK.docx",
      "跨尾系列/澳SW.docx", "跨尾系列/澳SK.docx",
    ];
    const cloudVerdictPage = Boolean(cloudDoc.ssqRedDan)
      || CLOUD_VERDICT_PAGE_IDS.includes(String(cloudDoc.id || ""));
    // 杀号/定胆公式与分组页（S8 系列）例外：本机格子是按本机公式算的（公式可能被用户改过），
    // 本机优先、空格才取云端，否则云同步会把自定义公式的结果冲回标准公式。
    const isFormulaPage = Boolean(localDoc.ssqFormulas || localDoc.ssqPickGroups);
    // 杀号作者页（S8-5/6/7/8）：列 = 作者，列序随排名变动。列名对不上时
    // 本机旧数据属于别的作者，若按位置并进来会串号 —— 这种情况一律以云端为准。
    const authorLayoutChanged = Boolean(cloudDoc.ssqKillAuthors)
      && (cloudDoc.ssqKillAuthors.authors || []).map((item) => item.name).join(",")
        !== (localDoc.ssqKillAuthors?.authors || []).map((item) => item.name).join(",");
    // v275 永久根治「本机旧版整页存档盖住云端」：本机与云端的编号窗口完全不重叠
    // （例如本机 320–361、云端 105–146，是改版前后的两套编号体系），说明这份本机
    // 存档属于旧版页面，整页数据对不上云端任何一行。此时按编号逐格对齐毫无意义，
    // 只会把旧版号码/判定永久留在屏幕上（2026-12-22 第69页事故）。直接整页采用云端
    // 系统数据；用户的手工录入仍由 loadManualLedger 账本在 restoreSystemVerdicts 恢复。
    // 判定条件收紧为「两端都有编号且交集为 0」，正常页/窗口平移页都不受影响。
    const numberSet = (list) => new Set((list || [])
      .map((row) => rowNumberKey(row?.[0]))
      .filter(Boolean));
    const localNumberSet = numberSet(localDoc.rows);
    const cloudNumberSet = numberSet(cloudDoc.rows);
    const numberingWindowStale = localNumberSet.size > 0 && cloudNumberSet.size > 0
      && ![...cloudNumberSet].some((key) => localNumberSet.has(key));
    if (numberingWindowStale) {
      return {
        ...cloudDoc,
        markOrder: undefined,
        marks: normalizeMarks(cloudDoc.marks, cloudDoc.rows.length, cloudDoc.columns.length),
      };
    }
    const localMarks = Array.isArray(localDoc.marks) ? localDoc.marks : [];
    const cloudMarks = Array.isArray(cloudDoc.marks) ? cloudDoc.marks : [];
    // 本机行按编号建索引（同一编号只认第一次出现的行）
    const localIndexByNumber = new Map();
    (localDoc.rows || []).forEach((row, index) => {
      const key = rowNumberKey(row[0]);
      if (key && !localIndexByNumber.has(key)) {
        localIndexByNumber.set(key, index);
      }
    });
    // v128 远期残留清退：该页云端已有数据的最大编号 + 2 为「激活窗口」上限。
    // 超上限且云端全空的行上，本机值/符号只能是旧版式残留（2026-11-20：
    // 预览浏览器 323–325 期一直显示幽灵数据，根因是合并规则「云端空 → 保留
    // 本机值」让旧残留永远清不掉），自动清空，保持表格干净。
    const cloudActiveMax = (cloudDoc.rows || []).reduce((max, row) => {
      const number = Number(rowNumberKey(row[0]));
      if (!number) {
        return max;
      }
      const hasValue = row.some((cell, cellIndex) => cellIndex > 0 && String(cell ?? "").trim() !== "");
      return hasValue && number > max ? number : max;
    }, 0);
    // 只在「现行 3D 编号窗口」（激活期号 ≥ 200，即 297–496）清退：
    //  - 旧编号体系（< 200）是 +200 搬移的舞台，本机 105/106 有真数据、云端
    //    097 是壳行是合法形态（v73 回归锁），不能碰；
    //  - 双色球页编号 < 200 时同样让路（收口纪律自己管窗口）。
    // 云端整页全空时没有锚点（不知道该页的编号窗口激活到哪），不清退，
    // 等维护端灌入首批数据后窗口才生效 —— 避免误伤全新页上的早期手工录入。
    // v169：公式页（S8 系列）编号 105–140，永远够不着「≥200」门槛，双色球
    // 未来期残留（139/140）在每次同步时被 mergeWithCloud 重新带回屏幕。
    // 公式页按自己的云端激活窗口 + 1（下一期预测行）设上限，超出者即幽灵行。
    const formulaNeedsCeiling = Boolean(cloudDoc.ssqFormulas || cloudDoc.ssqPickGroups)
      && cloudActiveMax > 0;
    const activeCeiling = formulaNeedsCeiling
      ? cloudActiveMax + 1
      : (cloudActiveMax >= 200 ? cloudActiveMax + 2 : Number.POSITIVE_INFINITY);
    const isStaleFutureRow = (rowKey) => {
      const number = Number(rowNumberKey(rowKey));
      return Boolean(number) && number > activeCeiling;
    };
    const rows = [];
    const mergedMarks = [];
    const usedLocalIndexes = new Set();
    cloudDoc.rows.forEach((cloudRow, rowIndex) => {
      const key = rowNumberKey(cloudRow[0]);
      const localIndex = key ? localIndexByNumber.get(key) : undefined;
      const hasLocal = localIndex !== undefined;
      if (hasLocal) {
        usedLocalIndexes.add(localIndex);
      }
      const localRow = hasLocal ? (localDoc.rows[localIndex] || []) : [];
      rows.push(cloudRow.map((cell, columnIndex) => {
        const mapped = columnMap[columnIndex];
        const localValue = mapped > 0 ? (localRow[mapped] ?? "") : (localRow[columnIndex] ?? "");
        const cloudValue = String(cell ?? "");
        // 云端有值以云端为准（云端由维护端更新），云端为空才保留本机录入，
        // 这样「立即同步」一次就能把桌面端拉到和手机一致。
        // 例外（v128）：远期行（编号超激活窗口）且云端为空 → 本机值是残留，清空。
        if (authorLayoutChanged) {
          return cloudValue;
        }
        if (!cloudValue && isStaleFutureRow(key)) {
          return "";
        }
        // 2026-12-07 第49页定胆推进：140 行判定由「最终胆码·未开奖」回填为实测 ✓/✕。
        // 公式页本机优先的本机值仍是旧占位文本，会盖住云端已回填的判定；
        // 仅此一格（本机=占位、云端=判定）放行云端，不动用户自调公式的其余格。
        if (isFormulaPage && /^最终胆码·未开奖$/.test(String(localValue ?? ""))
            && /^[✓✕]$/.test(cloudValue)) {
          return cloudValue;
        }
        return isFormulaPage ? (localValue || cloudValue) : (cloudValue || localValue);
      }));
      const cloudLine = cloudMarks[rowIndex] || [];
      const localLine = hasLocal ? (localMarks[localIndex] || []) : [];
      mergedMarks.push(cloudRow.map((_, columnIndex) => {
        const mapped = columnMap[columnIndex];
        // 对错符号：本机手工标记优先，云端判定兜底 —— 两端谁有就显示谁，
        // 不再像旧逻辑那样整批丢弃云端判定（v73 事故「对错符号消失」的根因）。
        const localMark = (mapped > 0 ? localLine[mapped] : localLine[columnIndex]) || "";
        const cloudMark = (mapped > 0 ? cloudLine[mapped] : cloudLine[columnIndex]) || "";
        if (authorLayoutChanged || cloudVerdictPage) {
          return cloudMark;
        }
        if (!cloudMark && isStaleFutureRow(key)) {
          return "";
        }
        return localMark || cloudMark;
      }));
    });
    // 本机独有、云端没有的行：
    //  - 编号低于云端首行：2026-11-10 用户定稿「297 以前全部淘汰」。旧编号
    //    体系与现窗口差 200 位（097→297），若 编号+200 在云端存在，把本机
    //    数据搬进云端对应行（只填云端空格，不覆盖云端已有值/判定）；
    //    对不上的行删除——服务端已有整段存档（.removed-lt297-*.json），
    //    不能再让旧行在设备上复活把窗口拉长（v75–v77 反复事故的根源）。
    //  - 编号高于云端末行：本机提前录的更新一期，照常保留。
    const cloudIndexByNumber = new Map();
    cloudDoc.rows.forEach((row, index) => {
      const key = rowNumberKey(row[0]);
      if (key && !cloudIndexByNumber.has(key)) {
        cloudIndexByNumber.set(key, index);
      }
    });
    const cloudNumbers = cloudDoc.rows
      .map((row) => Number(rowNumberKey(row[0])))
      .filter((n) => Number.isFinite(n) && n > 0);
    const cloudMin = cloudNumbers.length ? Math.min(...cloudNumbers) : 0;
    const extraRows = [];
    const extraMarks = [];
    (localDoc.rows || []).forEach((row, index) => {
      const key = rowNumberKey(row[0]);
      if (usedLocalIndexes.has(index) || !key || localIndexByNumber.get(key) !== index) {
        return;
      }
      const rowCopy = [...row];
      const markCopy = [...(localMarks[index] || [])];
      if (cloudMin && Number(key) < cloudMin) {
        const upIndex = cloudIndexByNumber.get(String(Number(key) + 200));
        if (upIndex !== undefined) {
          const cloudRow = rows[upIndex];
          const cloudMark = mergedMarks[upIndex];
          rowCopy.forEach((cell, columnIndex) => {
            if (columnIndex === 0) return;
            if (!String(cloudRow[columnIndex] ?? "").trim() && String(cell ?? "").trim()) {
              cloudRow[columnIndex] = cell;
            }
          });
          markCopy.forEach((mark, columnIndex) => {
            if (!String(cloudMark[columnIndex] ?? "").trim() && String(mark ?? "").trim()) {
              cloudMark[columnIndex] = mark;
            }
          });
        }
        return;
      }
      extraRows.push(rowCopy);
      extraMarks.push(markCopy);
    });
    const allRows = rows.concat(extraRows);
    const allMarks = mergedMarks.concat(extraMarks);
    // 用户亲手改过的列名本机优先（账本 COLUMN_EDITS_KEY），
    // 否则每次发布后「一键同步」都会把本地改名冲回云端旧名。
    // 例外：S6/S7（ssqMod / ssqRepeat）的列名是结构标签（余数 0/1/2/3、第 1–6 位），
    // 组名与子标签都在 layout.headerRows 里，columns 必须保持空；
    // 若把用户早前记在账本里的组名（1/2/…/蓝、F/G1…）恢复回来，
    // 第 2 行首个格会被顶成组名，表头错乱。
    const localColumnEdits = loadColumnEdits();
    // v202：headerWrap 公式页列名 = 公式本体，连「用户改名账本」也不套用（改名账本
    // 里可能残留 20 字残式），一律用云端/源文档的完整表达式。
    const structuralColumns = Boolean(cloudDoc.ssqMod || cloudDoc.ssqRepeat)
      || Boolean(cloudDoc.layout?.headerWrap);
    const columns = [...cloudDoc.columns];
    if (!structuralColumns) {
      columns.forEach((_, index) => {
        const kept = localColumnEdits[`${cloudDoc.id}|${index}`];
        if (typeof kept === "string" && kept) {
          columns[index] = kept;
        }
      });
    }
    return {
      ...cloudDoc,
      columns,
      rows: allRows,
      marks: normalizeMarks(allMarks, allRows.length, cloudDoc.columns.length),
    };
  });
  // 云端列名覆盖了用户改过的公式表头：从本机账本恢复回来
  reapplyCustomFormulas(merged);
  return merged;
}

/**
 * 自动对齐被挡住时的兜底（v112：不再把「点按钮」当成默认动作）。
 *
 * 旧实现一遇到本机有未落盘改动就弹「立即同步」按钮，用户看到就以为系统坏了、
 * 每天都要点一次。现在：先挂着说明、5 秒后自己再试一轮；只有连着两次都因为
 * 正在录入而失败，才给一个明确的按钮（文案也改成「录入完再同步」）。
 */
let cloudSyncRetryTimer = 0;

function offerCloudSync(attempt = 0) {
  if (!cloudVersion || bannerLocked) {
    return;
  }
  const wait = attempt === 0 ? 5000 : 15000;
  if (attempt < 2) {
    setBanner("云端有新数据，正在自动对齐（你正在录入，稍后自动补上）…");
    window.clearTimeout(cloudSyncRetryTimer);
    cloudSyncRetryTimer = window.setTimeout(async () => {
      const applied = await autoApplyCloudSync("retry");
      if (!applied) {
        offerCloudSync(attempt + 1);
      }
    }, wait);
    return;
  }
  setBanner(
    `云端归档已更新（${cloudVersion.pages} 页 · ${cloudVersion.issue} 期），`
      + "这里有正在编辑的内容，先保留你的录入；不想等可以手动对齐。",
    { label: "现在就对齐", onClick: applyCloudSync },
  );
}

/**
 * 同步前快照：把当前本机存档原样存进 IndexedDB（保留最近 3 份）。
 * 同步会重排本机存档，快照是唯一的本机回退手段 —— v73 事故的教训。
 */
async function snapshotArchiveBeforeSync() {
  if (!("indexedDB" in window)) {
    return;
  }
  const payload = backupPayload(documents);
  const database = await openStateDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(STATE_STORE, "readwrite");
    const store = transaction.objectStore(STATE_STORE);
    store.put(payload, `beforeSync:${new Date().toISOString()}`);
    const keysRequest = store.getAllKeys();
    keysRequest.onsuccess = () => {
      const keys = (keysRequest.result || [])
        .filter((key) => String(key).startsWith("beforeSync:"))
        .sort();
      keys.slice(0, Math.max(0, keys.length - 3)).forEach((key) => store.delete(key));
    };
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error || new Error("无法写入同步前快照。"));
    };
  });
}

/** 读出所有同步前快照（IndexedDB，最多 3 份），新的在前。 */
async function loadSnapshots() {
  if (!("indexedDB" in window)) {
    return [];
  }
  const database = await openStateDatabase();
  return new Promise((resolve, reject) => {
    const collected = [];
    const transaction = database.transaction(STATE_STORE, "readonly");
    const store = transaction.objectStore(STATE_STORE);
    const keysRequest = store.getAllKeys();
    keysRequest.onsuccess = () => {
      const valuesRequest = store.getAll();
      valuesRequest.onsuccess = () => {
        const keys = keysRequest.result || [];
        const values = valuesRequest.result || [];
        keys.forEach((key, index) => {
          if (String(key).startsWith("beforeSync:")) {
            collected.push({ key: String(key), payload: values[index] });
          }
        });
        database.close();
        // key 含 ISO 时间戳，字典序即时间序；新的在前
        resolve(collected.reverse());
      };
      valuesRequest.onerror = () => {
        database.close();
        reject(valuesRequest.error || new Error("无法读取快照。"));
      };
    };
    keysRequest.onerror = () => {
      database.close();
      reject(keysRequest.error || new Error("无法读取快照。"));
    };
  });
}

/**
 * 快照并集合并（只增不删，2026-11-10 深夜数据事故后新增的回补手段）：
 * 按页面 id + 行编号对齐 —— 本机缺的行整行搬进来（按编号插到正确位置）；
 * 两端都有的行本机优先，快照只填空格和空符号；永不删除本机任何数据。
 */
function mergeSnapshotDocuments(baseList, snapshotList) {
  function rowNumberKey(value) {
    const digits = String(value ?? "").replace(/\D/g, "");
    return digits ? String(Number(digits)) : "";
  }
  const baseById = new Map((baseList || []).map((doc) => [doc.id, doc]));
  for (const snapshotDoc of snapshotList || []) {
    const base = baseById.get(snapshotDoc.id);
    if (!base || !Array.isArray(snapshotDoc.rows)) {
      continue;
    }
    const ncols = Array.isArray(base.columns) ? base.columns.length : 0;
    if (!ncols || !Array.isArray(base.rows)) {
      continue;
    }
    if (!Array.isArray(base.marks)) {
      base.marks = [];
    }
    while (base.marks.length < base.rows.length) {
      base.marks.push(base.columns.map(() => ""));
    }
    const snapshotMarks = Array.isArray(snapshotDoc.marks) ? snapshotDoc.marks : [];
    const baseIndexByNumber = new Map();
    base.rows.forEach((row, index) => {
      const key = rowNumberKey(row[0]);
      if (key && !baseIndexByNumber.has(key)) {
        baseIndexByNumber.set(key, index);
      }
    });
    const missingRows = [];
    snapshotDoc.rows.forEach((snapshotRow, index) => {
      const key = rowNumberKey(snapshotRow[0]);
      if (!key) {
        return;
      }
      const snapshotLine = snapshotMarks[index] || [];
      const localIndex = baseIndexByNumber.get(key);
      if (localIndex === undefined) {
        const paddedRow = snapshotRow.slice(0, ncols).map((cell) => String(cell ?? ""));
        while (paddedRow.length < ncols) {
          paddedRow.push("");
        }
        const paddedMarks = snapshotLine.slice(0, ncols).map((mark) => String(mark ?? ""));
        while (paddedMarks.length < ncols) {
          paddedMarks.push("");
        }
        const hasData = paddedRow.slice(1).some((cell) => cell.trim())
          || paddedMarks.some((mark) => mark.trim());
        if (hasData) {
          missingRows.push({ number: Number(key), row: paddedRow, marks: paddedMarks });
        }
        return;
      }
      const localRow = base.rows[localIndex];
      const localLine = base.marks[localIndex];
      localRow.forEach((localCell, columnIndex) => {
        if (columnIndex > 0 && !String(localCell ?? "").trim()) {
          const snapshotCell = String(snapshotRow[columnIndex] ?? "");
          if (snapshotCell.trim()) {
            localRow[columnIndex] = snapshotCell;
          }
        }
      });
      snapshotLine.forEach((snapshotMark, columnIndex) => {
        if (columnIndex > 0 && !String(localLine[columnIndex] ?? "").trim()) {
          const mark = String(snapshotMark ?? "").trim();
          if (mark) {
            localLine[columnIndex] = mark;
          }
        }
      });
    });
    missingRows.sort((a, b) => a.number - b.number);
    for (const item of missingRows) {
      let insertAt = base.rows.length;
      for (let i = 0; i < base.rows.length; i += 1) {
        const existing = Number(rowNumberKey(base.rows[i][0]));
        if (Number.isFinite(existing) && existing > item.number) {
          insertAt = i;
          break;
        }
      }
      base.rows.splice(insertAt, 0, item.row);
      base.marks.splice(insertAt, 0, item.marks);
    }
  }
  return baseList;
}

async function applyCloudSync() {
  bannerLocked = false;
  setBanner("正在按云端结构对齐…");
  try {
    try {
      await snapshotArchiveBeforeSync();
    } catch (snapshotError) {
      // 快照失败不阻塞同步，但要让用户知道没有回退手段
      setBanner(`同步前快照失败（${snapshotError.message}），建议先「导出备份」再继续。`);
    }    const fresh = await fetchArchiveDocuments();
    originalDocuments = fresh;
    documents = mergeWithCloud(documents, fresh);
    restoreCloudVerdicts(documents, fresh);   // v161：图带页判定以云端为准
    restoreSystemVerdicts(documents, fresh, loadManualLedger());  // v178：普通页判定也以基线为准
    // v168：对账只在「从本机存档加载」时做（start 里）。此处不同步对账——
    // documents 里含 feed 刚灌入的新期号码（云端快照尚未追上），对账会误清合法数据。
    localBaseVersion = cloudVersion ? cloudVersion.contentVersion : "";
    await persistNow();
    // 结构对齐后立刻把云端最新号码灌进来（force 覆盖本机旧值），
    // 这样桌面端点一次同步就能和手机显示一致。
    const summary = await refreshLiveData({ silent: true, force: true });
    purgeFutureVerdicts(documents);   // v166：同步后清未来期残留判定
    renderCurrentDocument();
    setBanner(
      `已与云端对齐（${fresh.length} 页${summary && summary.issue ? ` · ${summary.issue} 期` : ""}），`
        + "本机号码已按云端更新。",
    );
    window.setTimeout(() => {
      if (!bannerLocked) {
        setBanner("");
      }
    }, 4000);
  } catch (error) {
    setBanner(`同步失败：${error.message}。你的本机数据没有被改动。`);
  }
}

/**
 * 云端发布后自动对齐（v109，用户 2026-11-16 要求：不要每次都手动点「立即同步」）。
 * 轮询发现 contentVersion 变了就自己合并 + 重绘；合并规则与手动同步完全一致
 * （按列名 + 行编号对齐，云端有值以云端为准，本机录入保留）。
 * 正在录格、或还有未落盘的改动时让路，下一轮轮询再补——绝不打断输入。
 */
let lastAutoSyncAt = 0;

async function autoApplyCloudSync(reason = "poll") {
  if (!cloudVersion || bannerLocked) {
    return false;
  }
  if (isEditingCell() || dirty) {
    // 只在「真的有人正在输入」时让路。cloudPending 是上传队列，跟读云端无关，
    // v112 起不再拿它当阻塞条件 —— 否则队列一卡，自动同步永远不跑，只剩按钮。
    return false;
  }
  // 同步前快照最多 10 分钟留一份，别让每次轮询都往 IndexedDB 里堆历史
  if (Date.now() - lastAutoSyncAt > 10 * 60 * 1000) {
    try {
      await snapshotArchiveBeforeSync();
    } catch (error) {
      // 快照失败不阻塞同步
    }
  }
  try {
    const fresh = await fetchArchiveDocuments({ fresh: true });
    if (!fresh || !fresh.length) {
      return false;
    }
    originalDocuments = fresh;
    documents = mergeWithCloud(documents, fresh);
    // v161：mergeWithCloud 对普通页是「本机判定优先」，图带页必须再校正一次，
    // 否则后台同步会把刚拉下来的云端新判定重新盖回本机旧值。
    restoreCloudVerdicts(documents, fresh);
    restoreSystemVerdicts(documents, fresh, loadManualLedger());
    localBaseVersion = cloudVersion.contentVersion;
    lastAutoSyncAt = Date.now();
    await persistNow();
    // 自动同步是在用户正看着表格时发生的：重绘前后把滚动位置还原，
    // 否则每 15 分钟一次的数据更新会把正在读的行弹走
    const scroller = document.querySelector(".table-scroll");
    const scrollTop = scroller ? scroller.scrollTop : 0;
    const scrollLeft = scroller ? scroller.scrollLeft : 0;
    const pageY = window.scrollY || 0;
    purgeFutureVerdicts(documents);   // v166：同步后清未来期残留判定
    renderCurrentDocument();
    const scrollerAfter = document.querySelector(".table-scroll");
    if (scrollerAfter) {
      scrollerAfter.scrollTop = scrollTop;
      scrollerAfter.scrollLeft = scrollLeft;
    }
    window.scrollTo(0, pageY);
    setBanner("");
    // 刷新即自动对齐是常态，不再右下角弹提示（用户 2026-11-17 要求取消）；
    // 同步状态在顶部徽标与「已保存 HH:MM」里已经能看到。
    return true;
  } catch (error) {
    return false;
  }
}

function updateSaveStatus() {
  elements.saveStatus.classList.toggle("is-dirty", dirty);
  let text = "自动保存";
  if (dirty) {
    text = "正在保存…";
  } else if (stateSavedAt) {
    const savedTime = new Date(stateSavedAt);
    text = `已保存 ${String(savedTime.getHours()).padStart(2, "0")}:${String(savedTime.getMinutes()).padStart(2, "0")}`;
  }
  // 云端状态直接写在保存状态后面：连不上或上报失败时用户能当场看到，不用猜
  if (cloudDatabase && cloudStatus === "ok") {
    text += " · 云端已同步";
  } else if (cloudDatabase && cloudStatus === "error") {
    text += " · 云端待重试";
  } else if (cloudPending.length) {
    text += " · 云端排队中";
  }
  elements.saveStatus.textContent = text;
}

function applyStartingNumber() {
  const startingNumber = Number(elements.startNumber.value);
  const maxRows = documents.reduce((count, archiveDocument) => Math.max(count, archiveDocument.rows.length), 0);
  if (
    elements.startNumber.value.trim() === ""
    || !Number.isSafeInteger(startingNumber)
    || startingNumber < 0
    || startingNumber + maxRows - 1 > Number.MAX_SAFE_INTEGER
  ) {
    showToast("请输入有效的非负整数起始号码。");
    elements.startNumber.focus();
    return;
  }

  if (!window.confirm(`将从 ${startingNumber} 开始，为每一页按相同的行号同步编号（各页不顺延），并覆盖现有编号。确定继续吗？`)) {
    return;
  }

  const oldStart = Number(documents[0]?.rows?.[0]?.[0]);
  synchronizeRowNumbers(documents, startingNumber);
  // v168：账本行号键跟着起始号平移，保住手工录入
  if (Number.isFinite(oldStart)) {
    shiftManualLedgerRowNumbers(startingNumber - oldStart);
  }

  schedulePersist();
  updateSaveStatus();
  renderCurrentDocument();
  showToast(`已从 ${startingNumber} 开始为每页同步编号，各页编号不再顺延。`);
}

function addRowToCurrentDocument() {
  const archiveDocument = documents[currentIndex];
  const numericValues = archiveDocument.rows
    .map((row) => row[0].trim())
    .filter((value) => /^\d+$/.test(value))
    .map(Number)
    .filter(Number.isSafeInteger);
  const highestNumber = Math.max(...numericValues);
  if (!numericValues.length || highestNumber === Number.MAX_SAFE_INTEGER) {
    showToast("无法自动延续编号，请先检查本页现有编号。");
    return;
  }

  let removedFirstRow = false;
  if (archiveDocument.rows.length >= MAX_ROWS_PER_DOCUMENT) {
    const confirmed = window.confirm(
      `本页已达到 ${MAX_ROWS_PER_DOCUMENT} 行上限。继续新增会移除最前面的 1 行（包含该行已录入的内容），确定继续吗？`,
    );
    if (!confirmed) {
      showToast("已取消新增，本页数据保持不变。");
      return;
    }
    archiveDocument.rows.shift();
    if (Array.isArray(archiveDocument.marks)) {
      archiveDocument.marks.shift();
    }
    removedFirstRow = true;
  }

  const newRow = Array(archiveDocument.columns.length).fill("");
  newRow[0] = String(highestNumber + 1);
  archiveDocument.rows.push(newRow);
  if (!Array.isArray(archiveDocument.marks)) {
    archiveDocument.marks = [];
  }
  archiveDocument.marks.push(Array(archiveDocument.columns.length).fill(""));

  schedulePersist();
  updateSaveStatus();
  // 新行可能落在折叠区，传入行号让它自动展开并聚焦到可编辑单元格
  renderCurrentDocument(archiveDocument.rows.length - 1);

  const firstEditableCell = elements.tableBody.querySelector(
    `[data-row-index="${archiveDocument.rows.length - 1}"][data-column-index="1"]`,
  );
  firstEditableCell?.focus();
  showToast(removedFirstRow
    ? `本页已满 ${MAX_ROWS_PER_DOCUMENT} 行，已移除最前 1 行并延续编号。`
    : `已新增一行，编号为 ${newRow[0]}。`);
}

/** 目录折叠状态（v65）：福彩 3D / 双色球导入两段可折叠（按 isSsqImportDocument 分段，不绑页码）。
 *  用户手动开合记进 localStorage；没有记录时 3D 段默认展开当前页所在段，
 *  双色球段（v82）一律默认折叠，仅手动展开。 */
const DIRECTORY_FOLD_STATE_KEY = "table-archive-reader-directory-fold-v1";

function loadDirectoryFoldState() {
  try {
    const raw = window.localStorage.getItem(DIRECTORY_FOLD_STATE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") {
      return parsed;
    }
  } catch (error) {
    // 忽略：状态丢了就按「当前页所在段展开」重新开始
  }
  return null;
}

function saveDirectoryFoldState(key, open) {
  try {
    const state = loadDirectoryFoldState() || {};
    state[key] = open;
    window.localStorage.setItem(DIRECTORY_FOLD_STATE_KEY, JSON.stringify(state));
  } catch (error) {
    // 忽略：只影响下次能否记住开合
  }
}

/** 双色球导入页（category=导入 或 id 前缀 导入/）：目录第二段；其余归第一段。 */
function isSsqImportDocument(archiveDocument) {
  return String(archiveDocument?.category ?? "") === "导入"
    || String(archiveDocument?.id ?? "").startsWith("导入/");
}

/** v313：多数字 / 超长格判定（按内容，不认页码，遵守 v130）。
    这类格在窄列里硬塞只会得到截断片段或双层重影，改为默认隐藏数字、
    只留判定框与「···」提示，悬停 / 聚焦由 #cellTip 浮窗显示完整内容。 */
function isDenseMultiNumberCell(text) {
  const s = String(text ?? "").trim();
  if (!s) {
    return false;
  }
  const twoDigitCount = (s.match(/(?<!\d)\d{2}(?!\d)/g) || []).length;
  if (twoDigitCount >= 4) {
    return true;
  }
  if (s.length >= 14 && /\d{3,}/.test(s)) {
    return true;
  }
  return s.length >= 30;
}

// ===== 2026-12-18 曲扬定：目录子折叠 =====
// 低频页段折叠隐藏、需要时点击展开；目录条目只显示页面数字（完整归属悬停可见）。
// 段定义用全局页码（1 起、含端点）；将来插页导致页码漂移时，按实屏目录编号同步调整此表。
const DIRECTORY_SUBFOLD_RANGES = [[17, 20], [73, 77], [78, 81]]; // 2026-12-22 删第21页二尾2(87→86页)：图带页17-20不变；S13段74-78/79-82→73-77/78-81（前面删1页整段-1）
const DIRECTORY_SUBFOLD_STATE_KEY = "table-archive-reader-directory-subfold-v1";

function directorySubfoldRangeOf(pageNumber) {
  return DIRECTORY_SUBFOLD_RANGES.find(([start, end]) => pageNumber >= start && pageNumber <= end) || null;
}

function loadDirectorySubfoldState() {
  try {
    const raw = window.localStorage.getItem(DIRECTORY_SUBFOLD_STATE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") {
      return parsed;
    }
  } catch (error) {
    // 忽略：状态丢失时按「当前页所在子段展开」重新开始
  }
  return null;
}

function saveDirectorySubfoldState(key, open) {
  try {
    const state = loadDirectorySubfoldState() || {};
    state[key] = open;
    window.localStorage.setItem(DIRECTORY_SUBFOLD_STATE_KEY, JSON.stringify(state));
  } catch (error) {
    // 忽略：只影响下次能否记住开合
  }
}

/** 目录条目：只显示页面数字，完整归属（页码·类目·标题）放悬停提示。 */
function buildDirectoryLink(archiveDocument, index) {
  const link = document.createElement("button");
  link.type = "button";
  link.className = "directory-link";
  link.dataset.documentIndex = String(index);
  link.setAttribute("aria-current", index === currentIndex ? "page" : "false");
  link.title = `第 ${index + 1} 页 · ${archiveDocument.category} · ${archiveDocument.title}`;
  const number = document.createElement("span");
  number.className = "directory-number";
  number.textContent = String(index + 1).padStart(2, "0");
  link.append(number);
  return link;
}

// ===== v83：归档目录悬浮面板 =====
// 两个入口同一开关：面板内「3D SSQ」按钮 + 表格右上角「SD.SSQ」按钮。
// 面板浮在页面之上（左侧悬浮），打开时显示遮罩，点遮罩或按 Esc 收起。
const SIDEBAR_COLLAPSED_KEY = "table-archive-reader-sidebar-collapsed-v1";
let sidebarCollapsed = false;
// v310：右侧工具浮窗与目录浮窗互斥，默认收起，让数字表格成为唯一视觉主体
let toolOpen = false;

function loadSidebarCollapsed() {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
    if (raw === "true") {
      return true;
    }
    if (raw === "false") {
      return false;
    }
  } catch (error) {
    // 忽略：状态丢了就按设备默认值重新开始
  }
  return null;
}

function saveSidebarCollapsed(collapsed) {
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "true" : "false");
  } catch (error) {
    // 忽略：只影响下次能否记住开合
  }
}

// v99：记住上次浏览的页面——刷新/重开后仍停在原页，不跳回第 1 页。
// 记录按文档 id 存取（页码会随加页/摘页漂移，id 稳定）；id 已不存在时回第 1 页。
const LAST_PAGE_KEY = "table-archive-reader-last-page-v1";

function restoreLastPage() {
  let savedId = "";
  try {
    savedId = window.localStorage.getItem(LAST_PAGE_KEY) || "";
  } catch (error) {
    savedId = "";
  }
  if (!savedId) {
    return;
  }
  const index = documents.findIndex((doc) => doc.id === savedId);
  if (index >= 0) {
    currentIndex = index;
  }
}

function saveLastPageId(id) {
  try {
    window.localStorage.setItem(LAST_PAGE_KEY, String(id || ""));
  } catch (error) {
    // 忽略：只影响下次能否记住页面位置
  }
}

function applySidebarState() {
  document.body.classList.toggle("sidebar-collapsed", sidebarCollapsed);
  // v126：目录浮窗打开时，浮窗翻页器让位（否则会叠在目录面板上）
  document.body.classList.toggle("directory-open", !sidebarCollapsed);
  if (elements.sidebarToggle) {
    elements.sidebarToggle.setAttribute("aria-expanded", String(!sidebarCollapsed));
  }
  if (elements.sidebarBackdrop) {
    elements.sidebarBackdrop.hidden = sidebarCollapsed;
  }
}

function setSidebarCollapsed(collapsed, options = {}) {
  sidebarCollapsed = Boolean(collapsed);
  if (options.persist !== false) {
    saveSidebarCollapsed(sidebarCollapsed);
  }
  // v310：目录浮窗与工具浮窗互斥，同一时刻只开一个，避免遮罩/按键叠压
  if (!sidebarCollapsed && toolOpen) {
    toolOpen = false;
    applyToolState();
  }
  applySidebarState();
}

function applyToolState() {
  document.body.classList.toggle("tool-open", toolOpen);
  if (elements.toolPanel) elements.toolPanel.hidden = !toolOpen;
  if (elements.toolBackdrop) elements.toolBackdrop.hidden = !toolOpen;
  if (elements.toolToggle) elements.toolToggle.setAttribute("aria-expanded", String(toolOpen));
}

function setToolOpen(open) {
  toolOpen = Boolean(open);
  if (toolOpen && !sidebarCollapsed) {
    setSidebarCollapsed(true, { persist: false });
  }
  applyToolState();
}

function initSidebarState() {
  const saved = loadSidebarCollapsed();
  if (saved !== null) {
    sidebarCollapsed = saved;
  } else {
    // 悬浮面板默认收起：不遮挡表格首屏；需要时从页首「SD / SSQ」入口或翻页浮窗下的目录键打开
    sidebarCollapsed = true;
  }
  applySidebarState();
}

// v127：SD / SSQ 分区入口 —— 功能分离（各自打开并定位到对应分区），设计一体（同一套样式与交互）
function openDirectorySection(foldKey) {
  setSidebarCollapsed(false);
  const fold = elements.directory
    ? elements.directory.querySelector(`[data-fold-key="${foldKey}"]`)
    : null;
  if (!fold) {
    return;
  }
  fold.open = true;
  fold.scrollIntoView({ block: "start", behavior: "smooth" });
  fold.classList.remove("section-jump-flash");
  void fold.offsetWidth;                      // 触发重绘，重播高亮动画
  fold.classList.add("section-jump-flash");
}

/** v82：同一页内不重复重建目录，避免列表滚动位置被重置；文档集或页码变化时才重建。 */
let directoryRenderSignature = null;

function renderDirectory(force = false) {
  const signature = `${documents.length}:${currentIndex}`;
  if (!force && signature === directoryRenderSignature) {
    return;
  }
  directoryRenderSignature = signature;
  const sections = [
    { key: "d3d", label: "福彩 3D", items: [] },
    { key: "ssq", label: "双色球", items: [] },
  ];
  for (const [index, archiveDocument] of documents.entries()) {
    (isSsqImportDocument(archiveDocument) ? sections[1] : sections[0])
      .items.push({ archiveDocument, index });
  }

  // v219：入口按钮的页码范围跟着实际分页走，不再写死（页数会随加页漂移）
  const pageSpan = (section) => (section.items.length
    ? (() => {
      const first = section.items[0].index + 1;
      const last = section.items[section.items.length - 1].index + 1;
      return first === last ? `第 ${first} 页` : `第 ${first}–${last} 页`;
    })()
    : "");
  const d3dSection = sections.find((section) => section.key === "d3d");
  const ssqSection = sections.find((section) => section.key === "ssq");
  if (elements.dirSdBtn && d3dSection.items.length) {
    elements.dirSdBtn.title = `打开福彩 3D 归档目录（${pageSpan(d3dSection)}）`;
  }
  if (elements.dirSsqBtn && ssqSection.items.length) {
    elements.dirSsqBtn.title = `打开双色球归档目录（${pageSpan(ssqSection)}）`;
  }

  const foldState = loadDirectoryFoldState();
  elements.directory.replaceChildren();
  for (const section of sections) {
    if (!section.items.length) {
      continue;
    }
    const firstPage = section.items[0].index + 1;
    const lastPage = section.items[section.items.length - 1].index + 1;
    const hasSavedState = foldState !== null && typeof foldState[section.key] === "boolean";
    const containsCurrent = section.items.some(({ index }) => index === currentIndex);

    const fold = document.createElement("details");
    fold.className = "directory-fold";
    fold.dataset.foldKey = section.key;
    // v82：双色球段默认折叠，只有用户手动展开（或历史记录为展开）时才打开
    fold.open = hasSavedState
      ? foldState[section.key]
      : (section.key === "ssq" ? false : containsCurrent);
    fold.addEventListener("toggle", () => {
      saveDirectoryFoldState(section.key, fold.open);
    });

    const heading = document.createElement("summary");
    heading.className = "directory-fold-heading";
    const label = document.createElement("strong");
    label.textContent = `${section.label}（第 ${firstPage}–${lastPage} 页）`;
    const count = document.createElement("span");
    count.textContent = String(section.items.length).padStart(2, "0");
    heading.append(label, count);
    fold.append(heading);

    // v219：段内按「连续同类目」切小节，页序原样往下走，不因同类目被别的类目隔开而搬页。
    // 编号栏一律用全局页码（01…84 一条线连到底），不再按段/按组重新起号。
    const body = document.createElement("div");
    body.className = "directory-fold-body";
    const runs = [];
    for (const { archiveDocument, index } of section.items) {
      const last = runs[runs.length - 1];
      if (last && last.category === archiveDocument.category) {
        last.items.push({ archiveDocument, index });
      } else {
        runs.push({ category: archiveDocument.category, items: [{ archiveDocument, index }] });
      }
    }
    for (const run of runs) {
      const group = document.createElement("section");
      group.className = "directory-group";

      const groupHeading = document.createElement("div");
      groupHeading.className = "group-title";
      const groupLabel = document.createElement("span");
      groupLabel.textContent = run.category;
      const groupCount = document.createElement("span");
      groupCount.textContent = String(run.items.length).padStart(2, "0");
      groupHeading.append(groupLabel, groupCount);
      group.append(groupHeading);

      // 2026-12-18：段内连续落入同一折叠页码段的条目收进子折叠（默认收起、点击展开），
      // 其余条目直接平铺；同一段跨类目 run 时会在各自 run 内各建一个同键子折叠。
      let subfold = null;
      for (const { archiveDocument, index } of run.items) {
        const range = directorySubfoldRangeOf(index + 1);
        if (range) {
          const key = `${range[0]}-${range[1]}`;
          if (!subfold || subfold.key !== key) {
            const details = document.createElement("details");
            details.className = "directory-subfold";
            details.dataset.subfoldKey = key;
            const saved = loadDirectorySubfoldState();
            const containsCurrent = range[0] <= currentIndex + 1 && currentIndex + 1 <= range[1];
            details.open = saved && typeof saved[key] === "boolean" ? saved[key] : containsCurrent;
            details.addEventListener("toggle", () => {
              saveDirectorySubfoldState(key, details.open);
            });
            const summary = document.createElement("summary");
            summary.className = "subfold-title";
            const label = document.createElement("span");
            label.textContent = range[0] === range[1]
              ? String(range[0]).padStart(2, "0")
              : `${String(range[0]).padStart(2, "0")}–${String(range[1]).padStart(2, "0")}`;
            const count = document.createElement("span");
            summary.append(label, count);
            details.append(summary);
            group.append(details);
            subfold = { key, details, count, n: 0 };
          }
          subfold.details.append(buildDirectoryLink(archiveDocument, index));
          subfold.n += 1;
          subfold.count.textContent = String(subfold.n).padStart(2, "0");
        } else {
          subfold = null;
          group.append(buildDirectoryLink(archiveDocument, index));
        }
      }
      body.append(group);
    }
    fold.append(body);
    elements.directory.append(fold);
  }
  elements.directoryCount.textContent = String(documents.length).padStart(2, "0");
}

function statisticsMode(archiveDocument) {
  // S 系列导入页（2026-11-09）：statistics:"none" = 无统计列，所有格子可编辑
  if (archiveDocument.statistics === SSQ_REPEAT_MODE) {
    return SSQ_REPEAT_MODE;
  }
  if (archiveDocument.statistics === "none") {
    return "none";
  }
  if (FORM_STAT_DOCUMENTS.has(archiveDocument.id)) {
    return "form";
  }
  if (DAN2_STAT_DOCUMENTS.has(archiveDocument.id)) {
    return "dan2";
  }
  if (PICK_STAT_DOCUMENTS.has(archiveDocument.id)) {
    return "pick";
  }
  return KILL_STAT_DOCUMENTS.has(archiveDocument.id) ? "kill" : "dan";
}

function isSplitPositionDocument(archiveDocument) {
  return archiveDocument.layout === "btg3"
    && Array.isArray(archiveDocument.positionLabels)
    && archiveDocument.positionLabels.length === 3;
}

/** 只有质合页（id 命中 SHAPE_DOCUMENT_ID）且列数正好是「编号 + 15 组 × 2 + 统计」时，才启用 WPS 两级表头。 */
function isShapeGroupedDocument(archiveDocument) {
  return archiveDocument.id === SHAPE_DOCUMENT_ID
    && Array.isArray(archiveDocument.columns)
    && archiveDocument.columns.length === SHAPE_GROUP_LABELS.length * 2 + 2;
}

/**
 * v56：S 系列页的布局严格照 WPS 原件。
 * 列宽、表头合并格、数据行合并格、行高、纵向合并列由 scripts/build_s_layouts.py
 * 从 docx / 图片量化后内嵌在 page.layout；这里只做渲染，不再自行估算。
 */
function isWpsLayoutDocument(archiveDocument) {
  const layout = archiveDocument?.layout;
  return Boolean(
    layout?.mode === "wps"
    && Array.isArray(layout.colWidths)
    && Array.isArray(layout.bodyCells)
    && Array.isArray(layout.headerRows)
    && layout.colWidths.length === archiveDocument.columns.length
    && layout.bodyCells.length > 0,
  );
}

/** <colgroup> 按原表列宽百分比分配；非 WPS 页移除，回到通用列宽公式。 */
function syncWpsColGroup(archiveDocument) {
  const table = elements.dataTable;
  table.querySelector("colgroup[data-wps-layout]")?.remove();
  if (!isWpsLayoutDocument(archiveDocument)) {
    return;
  }
  const group = document.createElement("colgroup");
  group.dataset.wpsLayout = "1";
  for (const width of archiveDocument.layout.colWidths) {
    const col = document.createElement("col");
    col.style.width = `${Math.max(0.4, Number(width) || 1)}%`;
    group.append(col);
  }
  table.prepend(group);
}

/**
 * v100：WPS 页的「分组 / 区」起始列——画加深竖线的位置。
 * 表头显示文字 = 列名优先、WPS 原件文字兜底（与 buildWpsHeaderRows 一致）。
 * 判定规则（只看第一条表头行）：
 *   - 合并跨列格（span>1）的起点 = 一个区（S1 开奖号、S2 区名、S4 三/四/七分区、
 *     S6 的 1–6、S7 的 F/G1–G6）；
 *   - 单行表头页：空列（分隔列）之后的第一个内容列 = 下一组起点（S8 公式组、
 *     S8-5/6/7/8/9、S9、SL、SHD 的作者组；SHD 的计数列列名为空，跟在统计列后，
 *     属于前一组的尾部，不会误画线）；
 *   - 两行表头且全为单列格：上行每个非空组名各自成组（S2 的 25码区/新浪核对/8码区）。
 * 全表没有任何分隔列 / 合并组时返回空集（单组页保持现状，如 S10-1/2、1–30 页）。
 */
function wpsGroupStartColumns(archiveDocument) {
  const rows = archiveDocument?.layout?.headerRows || [];
  const first = rows[0]?.cells || [];
  const ncols = archiveDocument?.columns?.length || 0;
  if (!first.length || !ncols) {
    return new Set();
  }
  const COVERED = "\u0000";               // 被合并格覆盖的列：不算「分隔空列」
  const textAt = new Array(ncols).fill("");
  const spanAt = new Array(ncols).fill(1);
  for (const cell of first) {
    const col = Number(cell?.col);
    const span = Math.max(1, Number(cell?.span) || 1);
    if (!Number.isInteger(col) || col < 0 || col >= ncols) {
      continue;
    }
    const columnName = String(archiveDocument.columns[col] ?? "").trim();
    textAt[col] = columnName || String(cell?.text ?? "").trim();
    spanAt[col] = span;
    for (let offset = 1; offset < span && col + offset < ncols; offset += 1) {
      textAt[col + offset] = COVERED;     // 合并格内部列：既非空列也非组起点
      spanAt[col + offset] = span;
    }
  }
  const starts = new Set();
  const allSingle = spanAt.every((span) => span === 1);
  if (allSingle && rows.length >= 2) {
    for (let col = 1; col < ncols; col += 1) {
      if (textAt[col] && textAt[col] !== COVERED) {
        starts.add(col);
      }
    }
    return starts;
  }
  let hasBoundary = false;
  for (let col = 1; col < ncols; col += 1) {
    if (spanAt[col] > 1 && textAt[col] !== COVERED) {
      starts.add(col);                    // 合并区起点
      hasBoundary = true;
    } else if (textAt[col] && textAt[col] !== COVERED && textAt[col - 1] === "") {
      starts.add(col);                    // 分隔列之后的第一个内容列
      hasBoundary = true;
    } else if (textAt[col] && textAt[col] !== COVERED && spanAt[col - 1] > 1) {
      starts.add(col);                    // 合并区结束后的独立列（如 S6 的「蓝」）
      hasBoundary = true;
    }
  }
  if (hasBoundary && textAt[0] && textAt[0] !== COVERED) {
    // 编号列有名字时，第一组起点（编号后第一个内容列）也画线，把编号列与组区分开
    for (let col = 1; col < ncols; col += 1) {
      if (textAt[col] && textAt[col] !== COVERED) {
        starts.add(col);
        break;
      }
    }
  }
  return starts;
}

/** WPS 表头：每个合并格一个 th（colSpan 照原表），格内列名照常可编辑。 */
function buildWpsHeaderRows(archiveDocument, groupStartCols = new Set()) {
  const rows = [];
  const layout = archiveDocument.layout;
  for (const [rowIndex, spec] of layout.headerRows.entries()) {
    const tableRow = document.createElement("tr");
    tableRow.className = "is-wps-head-row";
    tableRow.dataset.wpsHeadRow = String(rowIndex);
    tableRow.style.height = `${Number(spec.heightPx) || Number(layout.bodyHeightPx) || 38}px`;
    let covered = 0;
    for (const cell of spec.cells || []) {
      const span = Math.max(1, Number(cell.span) || 1);
      const columnIndex = Number(cell.col);
      const header = document.createElement("th");
      header.scope = span > 1 ? "colgroup" : "col";
      header.colSpan = span;
      if (span > 1) {
        header.classList.add("is-wps-merged");
      }
      if (rowIndex === 0 && groupStartCols.has(columnIndex)) {
        header.classList.add("is-group-start");   // v100：组/区起始列，表头竖线加深
      }
      // 列名优先；列名为空（S2/S3 的派生口径文字在 layout 里）时回退到 WPS 原件文字
      const columnName = String(archiveDocument.columns[columnIndex] ?? "").trim();
      const labelText = columnName || String(cell.text || "");
      // v199：公式页表头需要显示完整表达式（20+ 字符），input 单行必被裁掉，
      // 故 layout.headerWrap=true 时改用可换行的只读 div（列名不可在此页手改）。
      if (layout.headerWrap && rowIndex === 0) {
        const label = document.createElement("div");
        label.className = "column-head-wrap";
        label.textContent = labelText;
        label.dataset.columnIndex = String(columnIndex);
        label.title = labelText;
        if (Number(spec.fontPx) > 0) {
          label.style.fontSize = `${Number(spec.fontPx)}px`;
        }
        header.classList.add("is-wrapped-head");
        header.append(label);
        tableRow.append(header);
        covered += span;
        continue;
      }
      const input = document.createElement("input");
      input.className = "column-input";
      input.type = "text";
      input.value = labelText;
      input.maxLength = MAX_COLUMN_NAME_LENGTH;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.dataset.columnIndex = String(columnIndex);
      // 长表头（如 S8-4 把组内号码写进表头）按页配字号，避免被列宽裁掉
      if (Number(spec.fontPx) > 0) {
        input.style.fontSize = `${Number(spec.fontPx)}px`;
        input.style.letterSpacing = "-0.2px";
      }
      input.setAttribute("aria-label", `第 ${columnIndex + 1} 列的名称，可点击修改`);
      input.title = span > 1 ? `WPS 原表：此格跨 ${span} 列 · 点击可修改列名` : "点击可修改列名";
      header.append(input);
      tableRow.append(header);
      covered += span;
    }
    if (covered !== archiveDocument.columns.length) {
      return []; // 合并覆盖列数对不上时退回通用表头，宁可不还原也不渲染错位表
    }
    rows.push(tableRow);
  }
  return rows;
}

/**
 * 数据行某列是渲染成一个（可能跨列 / 跨行的）格，还是被合并覆盖需要跳过。
 * 纵向合并按 rowSpanEvery 行一组；组内后续行只有在组首行确实可见时才会被跳过，
 * 避免 25 行折叠把配对切断后出现缺格。
 */
function wpsCellSpan(archiveDocument, rowIndex, columnIndex, isVisible) {
  const layout = archiveDocument.layout;
  const cells = layout.bodyCells;
  const spanCols = new Set(layout.rowSpanCols || []);
  const every = Math.max(2, Number(layout.rowSpanEvery) || 2);
  const starts = new Set(cells.map((cell) => Number(cell.col)));
  if (!starts.has(columnIndex)) {
    return { skip: true, colSpan: 1, rowSpan: 1 };
  }
  const spec = cells.find((cell) => Number(cell.col) === columnIndex);
  let skip = false;
  let rowSpan = 1;
  if (spanCols.has(columnIndex)) {
    const visible = (index) => !isVisible || isVisible(index);
    const inGroup = rowIndex % every;
    const groupStart = rowIndex - inGroup;
    if (inGroup !== 0) {
      skip = groupStart >= 0 && visible(groupStart) && visible(rowIndex);
    } else {
      let allVisible = true;
      for (let offset = 1; offset < every; offset += 1) {
        if (!visible(rowIndex + offset)) {
          allVisible = false;
          break;
        }
      }
      if (allVisible) {
        rowSpan = every;
      }
    }
  }
  return { skip, colSpan: Math.max(1, Number(spec?.span) || 1), rowSpan };
}

/** S1 历史开奖表（第 32 页）：由 documents.json 的 ssqImport 元数据识别，不靠页码硬编码。 */
function isSsqS1Document(archiveDocument) {
  return Boolean(archiveDocument && archiveDocument.id === SSQ_S1_ID && archiveDocument.ssqImport);
}

/** 从「02 04 13 14 15 30」这类文本里取出两位红球；宽容处理用户手输的 1 位数。 */
function parseSsqBalls(value) {
  const matches = String(value ?? "").match(/\d{1,2}/g) || [];
  return matches
    .map((item) => String(Number(item)).padStart(2, "0"))
    .filter((item) => Number(item) >= 1 && Number(item) <= 33);
}

/**
 * 重号判定：当期 6 个红球中，凡是出现在前 5 期（前 5 行）任一红球里的，
 * 就单独标红。蓝号不参与。前 5 期不足时按实际已有行数算。
 */
function ssqRepeatedBalls(archiveDocument, rowIndex) {
  const meta = archiveDocument?.ssqImport;
  if (!meta) {
    return new Set();
  }
  // 用户口径（2026-11-09 15:56）：以最新一期为基准，最新一期本身不标；
  // 往上的 5 期里，凡与最新一期相同的号码才标红。
  if (!ssqLatestTail) {
    return new Set();
  }
  const column = meta.openColumn ?? 1;
  const latestIndex = archiveDocument.rows.findIndex(
    (row) => String(row?.[0] ?? "").trim() === ssqLatestTail,
  );
  if (latestIndex < 0) {
    return new Set();
  }
  const lookback = Math.max(1, Number(meta.repeatLookback) || 5);
  if (rowIndex >= latestIndex || rowIndex < latestIndex - lookback) {
    return new Set();
  }
  const latestBalls = new Set(parseSsqBalls(archiveDocument.rows[latestIndex]?.[column]));
  const repeated = new Set();
  for (const ball of parseSsqBalls(archiveDocument.rows[rowIndex]?.[column])) {
    if (latestBalls.has(ball)) {
      repeated.add(ball);
    }
  }
  return repeated;
}

/**
 * 开奖号码单元格叠一层只读球号：默认显示（逐个标红），聚焦编辑时隐藏、
 * 露出原本的 input。覆盖层纯展示，不参与取值、不写数据。
 */
/**
 * 双色球胆码命中标绿（2026-12-14 用户定）：统计项与胆码推荐项里，中奖胆码统一绿字。
 * 适用于所有双色球胆码页（S14 三/五/七胆、S9/S10、S13 之外的胆码推荐列），
 * 也适用于重复胆码统计列（文本形如「02×3 17×2」，只标号码不标次数）。
 * 覆盖层只读，焦点时隐藏，编辑/存储仍走同一个 input。
 */
function isSsqDanDoc(archiveDocument) {
  if (!archiveDocument) {
    return false;
  }
  // 双色球胆码推荐页（2026-12-14 用户定：全站胆码推荐项及统计项中奖胆码统一绿字）
  if (archiveDocument.ssqKillAuthors?.kind === "dan") {
    return true;
  }
  if (archiveDocument.ssqFormulas?.kind === "dan") {
    return true;   // 第46页反向拟合定胆公式页（2026-12-23 改造）与 S8-3优化页
  }
  if (archiveDocument.ssqRedDan) {
    return true;   // SHD1/SHD2 红胆分组页
  }
  const id = String(archiveDocument.id || "");
  return id.startsWith("导入/S14-") || id === "导入/S8-3优化.docx";
}

/**
 * 双色球逐球标绿覆盖层（胆码 / 杀红 / 杀蓝统一口径，2026-12-26 曲扬定「所有胆码预测页面、多码杀号页面均采用绿码显示」）。
 * drawn 为当期开奖号码集合：红球 6 个（01–33）或蓝球 1 个（01–16）。
 * 绿 = 该预测/所杀号码命中开奖结果；杀中=错与数字绿互不冲突，与 judgeSsqPicks / judge_kill 同源。
 */
function buildSsqHitOverlay(value, drawn) {
  const text = String(value ?? "").trim();
  if (!text || !Array.isArray(drawn) || !drawn.length) {
    return null;
  }
  const drawSet = new Set(drawn.map((ball) => String(Number(ball)).padStart(2, "0")));
  // 双色球：中奖号码只显示绿色，字号/字重/字体/字距与单元格原貌完全一致，
  // 其余同组号码不特殊显示（2026-12-26 曲扬定）。保留原空格与同组文本排版，
  // 只给命中开奖号的那个球加绿字，不是整组一起绿（2026-12-14 用户纠正）。
  const overlay = document.createElement("div");
  overlay.className = "chenhua-hit-overlay ssq-dan-hit-overlay ssq-hit-overlay";
  overlay.setAttribute("aria-hidden", "true");
  let anyHit = false;
  for (const segment of text.split(/(\s+)/)) {
    if (!segment) continue;
    const item = document.createElement("span");
    if (/^\s+$/.test(segment)) {
      // 空格片段原样保留，避免拆分改变号码间距
      item.textContent = segment;
      overlay.append(item);
      continue;
    }
    const ball = String(Number(segment.match(/\d{1,2}/)?.[0] ?? 0)).padStart(2, "0");
    item.className = "chenhua-hit-digit";
    if (drawSet.has(ball)) {
      item.classList.add("is-hit");
      anyHit = true;
    }
    item.textContent = segment;
    overlay.append(item);
  }
  return anyHit ? overlay : null;
}

/** 双色球绿字覆盖层继承单元格原字体/字号/字重/字距/颜色，仅命中号码改绿；
 *  必须在给 td 加 has-chenhua-hit（会把 input 变透明）之前读取计算样式。 */
function inheritSsqOverlayTypography(overlay, input) {
  if (!overlay || !input || !overlay.classList?.contains("ssq-hit-overlay")
    || typeof getComputedStyle !== "function") return;
  const cs = getComputedStyle(input);
  const props = ["fontFamily", "fontSize", "fontWeight", "fontStyle",
    "letterSpacing", "lineHeight", "textAlign", "color"];
  for (const prop of props) {
    overlay.style[prop] = cs[prop];
  }
}

/** 统一挂载绿字覆盖层：先继承原单元格排版，再隐藏原文并叠只读层。 */
function appendGreenOverlay(cell, input, overlay) {
  if (!cell || !overlay) return;
  inheritSsqOverlayTypography(overlay, input);
  cell.classList.add("has-chenhua-hit");
  cell.append(overlay);
}

function buildSsqDanHitOverlay(value, reds, isStatText = false) {
  return buildSsqHitOverlay(value, reds);
}

/**
 * 双色球作者/公式/杀号格标绿范围：返回 "red"（比对 6 红）/ "blue"（比对蓝球）/ null（不叠绿）。
 * 按页面元数据与列名判定，不依赖页码序号（v130 铁律）。
 */
function ssqGreenScope(archiveDocument, columnIndex) {
  const doc = archiveDocument;
  if (!doc || columnIndex <= 0 || !isSsqImportDocument(doc)) return null;
  const id = String(doc.id || "");
  const name = String(doc.columns?.[columnIndex] ?? "").trim();
  if (!name || /^统计/.test(name)) return null;
  // 汇总展示列（当期开奖号、判定、命中个数、错杀、补位来源、口径备注、参与信号）不是预测码
  if (/^(当期红球|当期蓝球|判定|命中\/\d+|错杀|补位来源|口径备注|参与信号|样本外)/.test(name)) return null;
  if (doc.ssqPickGroups) return null;   // S8-4 列内是组选命中个数，不是预测码
  if (id === "导入/S8-杀蓝5-10.docx") return /推荐码/.test(name) ? "blue" : null;
  if (id === "导入/S8-杀红三档.docx") return /推荐码/.test(name) ? "red" : null;
  if (doc.ssqKillAuthors?.kind === "kill-blue") return "blue";
  if (doc.ssqSection?.kind === "kill-blue3") return "blue";
  // 胆码预测页 + 多码杀红页 + 公式杀红/定胆页，统一比对 6 个红球
  if (doc.ssqKillAuthors || doc.ssqSection || doc.ssqExperts
    || doc.ssqRedDan || doc.ssqGroup || doc.ssqFormulas) return "red";
  return null;
}

/**
 * 统计项单码命中开奖结果（2026-12-16 用户定：全站双色球+3D 统计项中奖码逐码绿字）。
 * 与 computeRowStatistics / judgePrediction 的判定口径同源：
 * 跨/尾页按开奖跨度或和尾，杀百十个按对应位，其余按该数字是否出现在开奖三位里。
 */
function statDigitHit(digit, kind, drawNumbers) {
  if (!Array.isArray(drawNumbers) || drawNumbers.length !== 3) {
    return false;
  }
  const nums = drawNumbers.map((item) => Number(String(item).trim()));
  if (nums.some((item) => !Number.isFinite(item))) {
    return false;
  }
  const value = Number(digit);
  if (!Number.isFinite(value)) {
    return false;
  }
  if (kind === "kill-span" || kind === "pick-span") {
    return value === Math.max(...nums) - Math.min(...nums);
  }
  if (kind === "kill-tail" || kind === "pick-tail") {
    return value === (nums[0] + nums[1] + nums[2]) % 10;
  }
  const position = { "kill-hundreds": 0, "kill-tens": 1, "kill-ones": 2 }[kind];
  if (position !== undefined) {
    return value === nums[position];
  }
  // danz / kill-one / 组合兜底：该数字出现在开奖三位里即算命中开奖结果
  return nums.includes(value);
}

/**
 * 统计项中奖码逐码标绿覆盖层（2026-12-16 用户定案，全站双色球+3D 通用）：
 * 统计格文本里每个「码」单独判断，只给命中当期开奖结果的那个码加绿字，绝不整组一起绿。
 * 双色球按两位号码（空格切，兼容 ×次数）；3D 按单个数字逐位。
 * 覆盖层只读，聚焦编辑时隐藏，编辑/存储仍走同一个 input。
 */
function buildStatHitOverlay(text, archiveDocument, draw, statEntry) {
  const raw = String(text ?? "").trim();
  if (!raw || !Array.isArray(draw) || !draw.length) {
    return null;
  }
  const overlay = document.createElement("div");
  overlay.className = "chenhua-hit-overlay stat-hit-overlay";
  overlay.setAttribute("aria-hidden", "true");
  let anyHit = false;

  if (isSsqImportDocument(archiveDocument)) {
    // 双色球：两位号码逐球判断（沿用 S14 逐球口径，不整组）；只改命中球颜色
    overlay.classList.add("ssq-hit-overlay");
    const redSet = new Set(draw.map((ball) => String(Number(ball)).padStart(2, "0")));
    for (const segment of raw.split(/(\s+)/)) {
      if (!segment) continue;
      const item = document.createElement("span");
      if (/^\s+$/.test(segment)) {
        item.textContent = segment;
        overlay.append(item);
        continue;
      }
      const ball = String(Number(segment.match(/\d{1,2}/)?.[0] ?? 0)).padStart(2, "0");
      item.className = "chenhua-hit-digit";
      if (redSet.has(ball)) {
        item.classList.add("is-hit");
        anyHit = true;
      }
      item.textContent = segment;
      overlay.append(item);
    }
  } else {
    // 3D：逐字符数字，按该统计列的判定口径判断这个码是否命中开奖结果
    const kind = statEntry && statEntry.position !== null
      ? POSITION_KINDS[statEntry.position]
      : STAT_JUDGE_KINDS.get(archiveDocument.id) || "danz";
    const codes = raw.replace(/\D/g, "").split("").filter(Boolean);
    overlay.classList.add("is-compact");
    for (const code of codes) {
      const item = document.createElement("span");
      item.className = "chenhua-hit-digit";
      if (statDigitHit(code, kind, draw)) {
        item.classList.add("is-hit");
        anyHit = true;
      }
      item.textContent = code;
      overlay.append(item);
    }
  }
  return anyHit ? overlay : null;
}

function buildSsqBallOverlay(value, repeated) {
  const balls = parseSsqBalls(value);
  if (balls.length !== 6) {
    return null;
  }
  const overlay = document.createElement("div");
  overlay.className = "ssq-open-overlay";
  overlay.setAttribute("aria-hidden", "true");
  for (const ball of balls) {
    const item = document.createElement("span");
    item.className = "ssq-open-ball";
    if (repeated.has(ball)) {
      item.classList.add("is-repeated");
      item.title = `${ball} 与最新一期重复`;
    }
    item.textContent = ball;
    overlay.append(item);
  }
  return overlay;
}

/** 手工改了某一期开奖号，会影响它自己和后面 5 行的重号集合，局部刷新即可。 */
function refreshSsqBallOverlays(archiveDocument, fromRowIndex) {
  if (!isSsqS1Document(archiveDocument)) {
    return;
  }
  const column = archiveDocument.ssqImport.openColumn ?? 1;
  const lookback = Math.max(1, Number(archiveDocument.ssqImport.repeatLookback) || 5);
  // 标红区间是「最新一期往上的 5 期」，改任意一格都可能影响整段，直接整段重刷
  const latestIndex = archiveDocument.rows.findIndex(
    (row) => String(row?.[0] ?? "").trim() === ssqLatestTail,
  );
  const from = latestIndex < 0 ? fromRowIndex : Math.max(0, latestIndex - lookback);
  const to = latestIndex < 0 ? fromRowIndex + lookback : latestIndex;
  for (let index = from; index <= to; index += 1) {
    const input = elements.tableBody.querySelector(
      `[data-row-index="${index}"][data-column-index="${column}"]`,
    );
    const cell = input?.closest("td");
    if (!cell) {
      continue;
    }
    cell.querySelector(".ssq-open-overlay")?.remove();
    const overlay = buildSsqBallOverlay(input.value, ssqRepeatedBalls(archiveDocument, index));
    if (overlay) {
      cell.classList.add("has-ssq-open");
      cell.append(overlay);
    } else {
      cell.classList.remove("has-ssq-open");
    }
  }
}

// ---------------------------------------------------------------- S1 历史开奖增量同步
// 云端 documents.json 已带 S1 的全部开奖数据；这里再按同一份 ssq-history.json 无感补写一次，
// 专门照顾「浏览器里存着旧版存档」的情况：不点「立即同步」也能立刻看到新期号。
// 与 applyPredictionFeed 同一套优先级：手工录入 > 自动导入，用 SSQ_HISTORY_STATE_KEY 记账。

/** 记账：哪些格子是上次由历史开奖自动写入的。丢了大不了重灌一次，不会覆盖手工内容。 */
function loadSsqHistoryState() {
  try {
    const raw = window.localStorage.getItem(SSQ_HISTORY_STATE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object" && parsed.cells) {
      return parsed;
    }
  } catch (error) {
    // 忽略：只影响「能否识别上次自动值」，不影响表格本身
  }
  return { cells: {} };
}

function saveSsqHistoryState(state) {
  try {
    window.localStorage.setItem(SSQ_HISTORY_STATE_KEY, JSON.stringify(state));
  } catch (error) {
    // 忽略：状态丢失时下次会重新灌一次，不会丢手工内容
  }
}

/**
 * 期号 → S1 行下标，与 scripts/import_ssq_s1.py 完全一致：
 * draws 数组第 index 期对应编号 startNumber + index（不是取期号后三位），
 * 这样跨年 2026153 → 2027001 也能顺延；再按行首编号兜底，用户重新编号也不跑偏。
 */
function ssqHistoryRowIndex(archiveDocument, number) {
  const start = Number(archiveDocument.ssqImport?.startNumber) || 105;
  const direct = number - start;
  if (direct >= 0 && direct < archiveDocument.rows.length
    && String(archiveDocument.rows[direct][0] ?? "").trim() === String(number)) {
    return direct;
  }
  return archiveDocument.rows.findIndex(
    (row) => String(row[0] ?? "").trim() === String(number),
  );
}

/**
 * 把 data/daily/ssq-history.json 增量并入 S1（编号 105 起）。
 * 只写「空格」或「上次自动写入值」；手工录入的格子一律跳过。
 * options.force：用户点「立即同步」时连旧自动值一起覆盖。
 * options.render：false 时不重绘，交给 start() 的首次渲染统一处理。
 */
async function applySsqHistoryFeedCore(options = {}) {
  let payload = null;
  try {
    payload = await loadDailyData(SSQ_HISTORY_URL, "ssqHistory");
  } catch (error) {
    return null;
  }
  const draws = Array.isArray(payload?.draws) ? payload.draws : [];
  // 顺手把「编号 → 红球」灌进内存字典，S10-1 的重复号统计列靠它判对错
  for (const draw of draws) {
    const rawTail = String(draw?.tail ?? String(draw?.issue ?? "").slice(-3));
    const tail = String(Number(rawTail) || "");
    const reds = (draw?.red || []).map((ball) => String(Number(ball)).padStart(2, "0"));
    if (tail && tail !== "0" && reds.length === 6) {
      ssqDrawsByTail.set(tail, reds);
    }
    const blue = Number(draw?.blue);
    if (tail && tail !== "0" && Number.isInteger(blue) && blue >= 1 && blue <= 16) {
      ssqBlueByTail.set(tail, String(blue).padStart(2, "0"));
    }
  }
  if (draws.length) {
    const latest = draws[draws.length - 1];
    const rawTail = String(latest?.tail ?? String(latest?.issue ?? "").slice(-3));
    ssqLatestTail = String(Number(rawTail) || "");
  }
  const archiveDocument = documents.find((doc) => isSsqS1Document(doc));
  if (!draws.length || !archiveDocument) {
    return null;
  }
  const meta = archiveDocument.ssqImport;
  const start = Number(meta.startNumber) || 105;
  const state = loadSsqHistoryState();
  const summary = { filled: 0, replaced: 0, skipped: 0, latest: "" };
  const force = options.force === true;

  for (let index = 0; index < draws.length; index += 1) {
    const draw = draws[index];
    const rowIndex = ssqHistoryRowIndex(archiveDocument, start + index);
    if (rowIndex < 0 || rowIndex >= archiveDocument.rows.length) {
      continue;
    }
    const row = archiveDocument.rows[rowIndex];
    for (const spec of SSQ_HISTORY_COLUMNS) {
      const columnIndex = Number(meta[`${spec.key}Column`] ?? spec.column);
      if (!Number.isInteger(columnIndex)
        || columnIndex <= 0
        || columnIndex >= archiveDocument.columns.length) {
        continue;
      }
      const value = String(spec.value(draw) ?? "").trim();
      if (!value) {
        continue;
      }
      const key = `${archiveDocument.id}|${rowIndex}|${columnIndex}`;
      const previous = state.cells[key];
      const current = String(row[columnIndex] ?? "");
      let autoOwned = force;
      if (!autoOwned) {
        if (!previous) {
          autoOwned = !current;
        } else if (current && current === previous.value) {
          autoOwned = true;
        }
      }
      // 值没变也要记一次账，否则以后清空重灌时会被误判成手工录入
      state.cells[key] = { value, issue: draw.issue };
      if (!autoOwned) {
        summary.skipped += 1;
      } else if (current !== value) {
        row[columnIndex] = value;
        if (current) {
          summary.replaced += 1;
        } else {
          summary.filled += 1;
        }
      }
    }
    if (String(draw.issue ?? "") > summary.latest) {
      summary.latest = String(draw.issue ?? "");
    }
  }

  saveSsqHistoryState(state);
  if (summary.filled || summary.replaced) {
    const saved = await persistDocumentsNow(documents);
    if (!saved) {
      dirty = true;
    }
    updateSaveStatus();
    if (options.render !== false) {
      renderCurrentDocument();
    }
  }
  return summary;
}

/** S2 分组计数 / S3 跨度预测：纯派生列（开奖号 → 数字和 / 计数 / 判定）。 */
function ssqDigitSum(value) {
  return String(Math.abs(value)).split("").reduce((sum, ch) => sum + Number(ch), 0);
}

function ssqDerivedBall(value) {
  return value >= 1 && value <= 33 ? String(value).padStart(2, "0") : "";
}

/**
 * S8 杀号公式求值（与 scripts/import_ssq_s8.py 同口径）。
 * 变量：A–F = 上期红球升序第 1–6 位、兰 = 上期蓝球、大红 = 最大红球、
 * 大奇/小奇 = 最大/最小奇数红球（全偶时无效）、平均 = 红球和 ÷ 6、
 * 尾和 = 和值后两位相加、兰尾 = 蓝球尾数。
 * 结果四舍五入（half-up）后循环归一到 01–33（>33 减 33，<1 加 33）。
 */
const SSQ_FORMULA_IDENTS = [
  "跨度和", "大红", "大奇", "小奇", "平均", "尾和", "兰尾",
  "红1", "红2", "红3", "红4", "红5", "红6",
  "跨度", "兰",
];

/**
 * 用户自定义公式账本（v66）：{ pages: { 页id: { 列号: 公式文本 } } }。
 * 表头就是公式本身——改表头 = 换公式，结果立即重算；
 * 云端合并会把列名覆盖回云端版，账本负责把用户改过的公式恢复回来。
 */
const SSQ_FORMULA_CUSTOM_KEY = "table-archive-reader-ssq-formulas-custom-v1";

function loadCustomFormulaMap() {
  try {
    const raw = window.localStorage.getItem(SSQ_FORMULA_CUSTOM_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object" && parsed.pages) {
      return parsed;
    }
  } catch (error) {
    // 忽略：账本坏了就当没改过
  }
  return { pages: {} };
}

function saveCustomFormulaMap(map) {
  try {
    window.localStorage.setItem(SSQ_FORMULA_CUSTOM_KEY, JSON.stringify(map));
  } catch (error) {
    // 忽略：只影响云同步后的公式恢复
  }
}

function customFormulaText(pageId, columnIndex) {
  const map = loadCustomFormulaMap();
  return String(map.pages?.[pageId]?.[String(columnIndex)] || "");
}

/** 云端合并拿云端列名覆盖本机后，用户改过的公式表头从账本恢复。 */
function reapplyCustomFormulas(list) {
  const map = loadCustomFormulaMap();
  const pages = map.pages || {};
  let dirty = false;
  for (const archiveDocument of list || []) {
    // v202：headerWrap 公式页表头只读且以服务端源文档为准；账本里若留着早期被
    // 列名长度限制截断的残式，会把完整公式盖回 20 字，这里直接清掉。
    if (archiveDocument?.layout?.headerWrap && pages[archiveDocument.id]) {
      delete pages[archiveDocument.id];
      dirty = true;
      continue;
    }
    const custom = pages[archiveDocument?.id];
    const formulas = archiveDocument?.ssqFormulas?.formulas;
    if (!custom || !Array.isArray(formulas)) {
      continue;
    }
    for (const formula of formulas) {
      const text = custom[String(formula.column)];
      if (text && archiveDocument.columns[formula.column] !== text) {
        archiveDocument.columns[formula.column] = text;
      }
    }
  }
  if (dirty) {
    saveCustomFormulaMap(map);
  }
}

/** 表头公式文本归一后再求值：− → -、÷ → /、去空格。 */
function ssqNormalizeFormulaExpr(expr) {
  return String(expr)
    .replace(/−/g, "-")
    .replace(/—/g, "-")
    .replace(/÷/g, "/")
    .replace(/\s+/g, "");
}

function ssqFormulaValues(reds, blue) {
  const values = {};
  reds.forEach((ball, index) => {
    values["ABCDEF"[index]] = Number(ball);
    values[`红${index + 1}`] = Number(ball);
  });
  const odds = reds.filter((ball) => Number(ball) % 2 === 1);
  const total = reds.reduce((sum, ball) => sum + Number(ball), 0);
  const span = Number(reds[reds.length - 1]) - Number(reds[0]);
  const blueNumber = Number(blue) || 0;
  values["兰"] = blueNumber;
  values["大红"] = Number(reds[reds.length - 1]);
  values["平均"] = total / 6;
  values["尾和"] = String(total % 100).split("").reduce((sum, ch) => sum + Number(ch), 0);
  values["兰尾"] = blueNumber % 10;
  values["大奇"] = odds.length ? Number(odds[odds.length - 1]) : null;
  values["小奇"] = odds.length ? Number(odds[0]) : null;
  values["跨度"] = span;
  values["跨度和"] = String(Math.abs(span)).split("").reduce((sum, ch) => sum + Number(ch), 0);
  return values;
}

function ssqEvalFormula(expr, values) {
  let pos = 0;
  const idents = SSQ_FORMULA_IDENTS;
  const skip = () => {
    while (pos < expr.length && expr[pos] === " ") {
      pos += 1;
    }
  };
  function parseExpr() {
    let left = parseTerm();
    if (left === null) {
      return null;
    }
    for (;;) {
      skip();
      const ch = expr[pos];
      if (ch === "+" || ch === "-") {
        pos += 1;
        const right = parseTerm();
        if (right === null) {
          return null;
        }
        left = ch === "+" ? left + right : left - right;
      } else {
        return left;
      }
    }
  }
  function parseTerm() {
    let left = parseAtom();
    if (left === null) {
      return null;
    }
    for (;;) {
      skip();
      const ch = expr[pos];
      if (ch === "/" || ch === "÷") {
        pos += 1;
        const right = parseAtom();
        if (right === null || !right) {
          return null;
        }
        left = left / right;
      } else if (ch === "*" || ch === "×") {
        pos += 1;
        const right = parseAtom();
        if (right === null) {
          return null;
        }
        left = left * right;
      } else {
        return left;
      }
    }
  }
  function parseAtom() {
    skip();
    const ch = expr[pos];
    if (ch === "(") {
      pos += 1;
      const value = parseExpr();
      skip();
      if (expr[pos] === ")") {
        pos += 1;
      }
      return value;
    }
    if (ch === "-") {
      pos += 1;
      const value = parseAtom();
      return value === null ? null : -value;
    }
    const ident = idents.find((name) => expr.startsWith(name, pos));
    if (ident) {
      pos += ident.length;
      const value = values[ident];
      return value === undefined || value === null ? null : value;
    }
    if (ch >= "A" && ch <= "F") {
      pos += 1;
      const value = values[ch];
      return value === undefined || value === null ? null : value;
    }
    const digits = /^[0-9.]+/.exec(expr.slice(pos));
    if (digits) {
      pos += digits[0].length;
      return Number(digits[0]);
    }
    return null;
  }
  const result = parseExpr();
  skip();
  return result !== null && pos === expr.length && Number.isFinite(result) ? result : null;
}

function ssqKillBall(value) {
  if (value === null || !Number.isFinite(value)) {
    return "";
  }
  let v = Math.floor(value + 0.5); // 四舍五入（half-up）
  while (v > 33) {
    v -= 33;
  }
  while (v < 1) {
    v += 33;
  }
  return String(v).padStart(2, "0");
}

/** 尾胆（S8-3）：值四舍五入后取尾数（F+A=32 → 02）；尾 0 无效。 */
function ssqTailBall(value) {
  if (value === null || !Number.isFinite(value)) {
    return "";
  }
  const v = Math.abs(Math.floor(value + 0.5));
  const tail = v % 10;
  return tail ? String(tail).padStart(2, "0") : "";
}

/**
 * 三胆（S8-3，2026-11-10 用户定稿）：胆 n → 「n−1 n n+1」三个数，
 * 边界截断不回绕（01 → 01 02；33 → 32 33；尾胆上限 09 → 08 09），
 * 与 S3 胆码扩号口径一致。判定：三个数任一开出 = 对。
 */
function ssqDanTripleParts(ball, max) {
  const n = Number(ball);
  if (!Number.isInteger(n) || n < 1) {
    return null;
  }
  const parts = [];
  for (let v = Math.max(1, n - 1); v <= Math.min(max, n + 1); v += 1) {
    parts.push(String(v).padStart(2, "0"));
  }
  return parts;
}

/** 连号（S8-3「连号0.1」）：排序后任两个相邻红球相差 1。 */
function ssqHasConsecutive(sortedReds) {
  return sortedReds.some((ball, index) => index > 0
    && Number(ball) - Number(sortedReds[index - 1]) === 1);
}

/**
 * S2（导入/S2.docx）：把 6 个红球落在「25码区 / 8码区」的个数写进 meta.columns 两列。
 * S3（导入/S3.docx，2026-11-09 18:15 修正口径）：第 3/5 列写完整算式
 *   「25+5=30=03」「25-5=20=02」（跨度±5 原值 → 各位数字和）；
 *   命中列 = 五个胆码（跨度、±5 原值、两个数字和）任一在红球里 = 对；
 *   首位列 = 开奖第一位红球（A 位）等于任一「数字和」预测号 = 对。
 * S8-1/S8-2（v66）：26 条杀号公式（元数据 ssqFormulas），上期开奖号 → 杀号，
 *   杀号开出 = 错、没开出 = 对；下一期预测格先填、开奖后补判定。
 * 都用 writeFeedCell / writeFeedMark：只动空格或上次自动写入值，手工录入优先。
 */
async function applySsqDerivedFeed(options = {}) {
  if (!ssqDrawsByTail.size) {
    return null;
  }
  const pages = documents.filter(
    (doc) => doc?.ssqGroups || doc?.ssqSpan || doc?.ssqFormulas
      || doc?.ssqPickGroups || doc?.ssqZones || doc?.ssqS5
      || doc?.ssqMod || doc?.ssqRepeat,
  );
  if (!pages.length) {
    return null;
  }
  const force = options.force === true;
  const state = loadSsqFeedState(SSQ_DERIVED_STATE_KEY);
  const summary = { filled: 0, replaced: 0, judged: 0 };

  for (const page of pages) {
    const groups = page.ssqGroups;
    if (groups && Array.isArray(groups.columns)) {
      const groupSets = (groups.groups || []).map(
        (group) => new Set((group?.numbers || []).map((ball) => String(ball))),
      );
      for (const [tail, reds] of ssqDrawsByTail) {
        const rowIndex = ssqHistoryRowIndex(page, Number(tail));
        if (rowIndex < 0) {
          continue;
        }
        groupSets.forEach((set, index) => {
          const columnIndex = Number(groups.columns[index]);
          if (!Number.isInteger(columnIndex) || columnIndex <= 0) {
            return;
          }
          const count = reds.filter((ball) => set.has(ball)).length;
          const current = String(page.rows[rowIndex]?.[columnIndex] ?? "");
          if (writeFeedCell(page, state, rowIndex, columnIndex, String(count), force)) {
            summary[current ? "replaced" : "filled"] += 1;
          }
        });
      }
    }

    // S3 跨度预测（v70，2026-11-16 用户定案）：第 N 行用第 N−1 期开奖跨度推算第 N 期。
    // 旧写法「本期跨度写本期行」= 拿本期开奖结果算本期预测（后视），第 34 页因此
    // 与预测口径不符——131 期开出的跨度 32 只能用来预测未开奖的 132 期。
    // 105 行缺 104 期数据，留空不硬填；最新期的下一期只落预测值，判定等开奖后补。
    const spanMeta = page.ssqSpan;
    if (spanMeta) {
      for (let rowIndex = 0; rowIndex < page.rows.length; rowIndex += 1) {
        const number = Number(String(page.rows[rowIndex]?.[0] ?? "").trim());
        if (!Number.isInteger(number) || number < 106) {
          continue;
        }
        const prevReds = ssqDrawsByTail.get(String(number - 1));
        if (!prevReds) {
          continue;
        }
        const prevSorted = [...prevReds].sort((a, b) => Number(a) - Number(b));
        const spanValue = Number(prevSorted[prevSorted.length - 1]) - Number(prevSorted[0]);
        const pad2 = (n) => String(n).padStart(2, "0");
        const plusRaw = spanValue + 5;
        const minusRaw = spanValue - 5;
        // 完整算式：25+5=30=03 / 25-5=20=02（数字和无效时只写前段，如 05-5=00）
        const plusSum = ssqDerivedBall(ssqDigitSum(plusRaw));
        const minusSum = ssqDerivedBall(ssqDigitSum(minusRaw));
        const plusText = `${pad2(spanValue)}+5=${pad2(plusRaw)}${plusSum ? `=${plusSum}` : ""}`;
        const minusText = `${pad2(spanValue)}-5=${pad2(minusRaw)}${minusSum ? `=${minusSum}` : ""}`;
        const values = [
          [Number(spanMeta.spanColumn), pad2(spanValue)],
          [Number(spanMeta.plusColumn), plusText],
          [Number(spanMeta.minusColumn), minusText],
        ];
        for (const [columnIndex, value] of values) {
          if (!Number.isInteger(columnIndex) || columnIndex <= 0) {
            continue;
          }
          const current = String(page.rows[rowIndex]?.[columnIndex] ?? "");
          if (value && writeFeedCell(page, state, rowIndex, columnIndex, value, force)) {
            summary[current ? "replaced" : "filled"] += 1;
          }
        }
        const currentReds = ssqDrawsByTail.get(String(number));
        if (!currentReds) {
          continue; // 待开奖（如 132 行）：只落预测值，不判定
        }
        const reds = [...currentReds].sort((a, b) => Number(a) - Number(b));
        // 五个基码：跨度、跨度±5 原值、两个数字和（只留 01–33 的有效号）；
        // 胆码 = 每个基码前后各扩一号（v69：05 → 04 05 06，边界截断不回绕）
        const baseCodes = [
          pad2(spanValue),
          ssqDerivedBall(plusRaw),
          plusSum,
          ssqDerivedBall(minusRaw),
          minusSum,
        ].filter(Boolean);
        // 首位判定只认两个数字和原值（跨度、±5 原值与扩号都不参与）
        const firstPicks = [plusSum, minusSum].filter(Boolean);
        if (!baseCodes.length) {
          continue; // 一个有效基码都没有时不硬判
        }
        const danCodes = new Set();
        baseCodes.forEach((code) => {
          const base = Number(code);
          [base - 1, base, base + 1].forEach((neighbor) => {
            if (neighbor >= 1 && neighbor <= 33) {
              danCodes.add(pad2(neighbor));
            }
          });
        });
        const hitMark = [...danCodes].some((code) => reds.includes(code)) ? "right" : "wrong";
        const firstMark = firstPicks.length && reds[0] && firstPicks.includes(reds[0])
          ? "right"
          : "wrong";
        for (const [columnIndex, mark] of [
          [Number(spanMeta.hitColumn), hitMark],
          [Number(spanMeta.firstColumn), firstMark],
        ]) {
          if (!Number.isInteger(columnIndex) || columnIndex <= 0 || !mark) {
            continue;
          }
          if (writeFeedMark(page, state, rowIndex, columnIndex, mark, force)) {
            summary.judged += 1;
          }
        }
      }
    }

    // S8-1/2 杀号公式、S8-3 定胆公式（第 N 行用第 N−1 期开奖号算；
    // 杀号开出=✕、没开出=✓；定胆反向：胆号开出=✓）。kind 见元数据。
    // 逐行扫（而不是逐期扫）：上期开奖已知就先填下一期的预测格，开奖后再补判定。
    const formulaMeta = page.ssqFormulas;
    if (formulaMeta && Array.isArray(formulaMeta.formulas)) {
      const isDan = formulaMeta.kind === "dan";
      for (let rowIndex = 0; rowIndex < page.rows.length; rowIndex += 1) {
        const number = Number(String(page.rows[rowIndex]?.[0] ?? "").trim());
        if (!Number.isInteger(number) || number < 106) {
          continue; // 105 行缺 104 期数据，永不硬填
        }
        const prevTail = String(number - 1);
        const prevReds = ssqDrawsByTail.get(prevTail);
        if (!prevReds) {
          continue;
        }
        const blue = ssqBlueByTail.get(prevTail) || "";
        const prevSorted = [...prevReds].sort((a, b) => Number(a) - Number(b));
        const values = ssqFormulaValues(prevSorted, blue);
        const currentReds = ssqDrawsByTail.get(String(number));
        const reds = currentReds
          ? [...currentReds].sort((a, b) => Number(a) - Number(b))
          : null;
        for (const formula of formulaMeta.formulas) {
          const columnIndex = Number(formula.column);
          if (!Number.isInteger(columnIndex) || columnIndex <= 0) {
            continue;
          }
          const customText = customFormulaText(page.id, columnIndex);
          const ftype = customText ? "expr" : (formula.type || "expr");
          // 公式优先级：用户改过的（账本）> 当前表头文本 > 元数据原始公式
          // v202：headerWrap 公式页（S8-F 系列）表头只读、且历史上会被列名长度限制截断
          // （"((兰+(3.14))*(尾和+(1.6" 仍能解析成 54.48 → 21），此时必须以元数据完整式为准。
          const metaExprText = String(formula.expr || "").trim();
          const headExprText = String(page.columns?.[columnIndex] ?? "").trim();
          const exprText = customText
            || (page.layout?.headerWrap && metaExprText
              ? metaExprText
              : (headExprText || metaExprText));
          let ball = "";
          let judge = null; // 特殊类型（连号）自带判定
          if (ftype === "lianHao") {
            // 上期有连号 → 本期尾 0/尾 1 号码个数；没连号留空不判
            if (reds && ssqHasConsecutive(prevSorted)) {
              const count = reds.filter((ball2) => {
                const tail = Number(ball2) % 10;
                return tail === 0 || tail === 1;
              }).length;
              ball = String(count);
              judge = count >= 1 ? "right" : "wrong";
            }
          } else {
            let raw = ssqEvalFormula(ssqNormalizeFormulaExpr(exprText), values);
            // 表头写的是显示名（如「F+A尾胆」「ABC/3」）求不出值时，回退元数据里的原始公式；
            // 用户自定义公式写错则不回退——宁可留空也不悄悄用旧公式
            if (raw === null && !customText && String(formula.expr || "")) {
              raw = ssqEvalFormula(ssqNormalizeFormulaExpr(formula.expr || ""), values);
            }
            ball = ftype === "tail" ? ssqTailBall(raw) : ssqKillBall(raw);
            // S8-3 定胆三胆模式：每格写胆−1、胆、胆+1，任一开出 = 对
            let danParts = null;
            if (ball && isDan) {
              danParts = ssqDanTripleParts(ball, ftype === "tail" ? 9 : 33);
              ball = danParts ? danParts.join(" ") : ball;
            }
            if (ball && reds) {
              const hit = danParts
                ? danParts.some((part) => reds.includes(part))
                : reds.includes(ball);
              judge = isDan ? (hit ? "right" : "wrong") : (hit ? "wrong" : "right");
            }
          }
          if (!ball) {
            continue; // 公式无效（写错/变量缺失/条件不成立）时留空不硬判
          }
          // 原始公式的结果：云端按它算，换公式后这些格子可以直接接管重算
          let canonicalBall = ball;
          const metaType = formula.type || "expr";
          if (metaType !== "lianHao") {
            const canonicalRaw = ssqEvalFormula(
              ssqNormalizeFormulaExpr(formula.expr || ""), values,
            );
            canonicalBall = metaType === "tail"
              ? ssqTailBall(canonicalRaw)
              : ssqKillBall(canonicalRaw);
          }
          const row = page.rows[rowIndex];
          const cellKey = `${page.id}|${rowIndex}|${columnIndex}`;
          const previous = state.cells[cellKey];
          const current = String(row?.[columnIndex] ?? "");
          const owned = force || current === ball || current === canonicalBall
            || (previous ? current === previous.value : !current);
          state.cells[cellKey] = { value: ball };
          if (owned && current !== ball) {
            row[columnIndex] = ball;
            summary[current ? "replaced" : "filled"] += 1;
          }
          // 格子归公式管才贴判定；手工格不硬判
          if (reds && owned && judge) {
            const mark = judge;
            const canonicalMark = canonicalBall && reds.includes(canonicalBall)
              ? (isDan ? "right" : "wrong")
              : (canonicalBall ? (isDan ? "wrong" : "right") : "");
            const markLine = page.marks[rowIndex];
            const markKey = `mark|${page.id}|${rowIndex}|${columnIndex}`;
            const prevMark = state.cells[markKey];
            const curMark = String(markLine?.[columnIndex] ?? "");
            const markOwned = force || !curMark || curMark === mark || curMark === canonicalMark
              || (prevMark ? curMark === prevMark.mark : false);
            state.cells[markKey] = { mark };
            if (markOwned && curMark !== mark && markLine) {
              markLine[columnIndex] = mark;
              summary.judged += 1;
            }
          }
        }
      }
    }

    // S8-4 分组列：对当期开奖计数/判对错（红球组个数≥1=对；蓝尾组按本期蓝尾在不在组内）。
    // 不依赖上期，105 行起即可填；判定只对已开奖行。
    const pickMeta = page.ssqPickGroups;
    if (pickMeta && Array.isArray(pickMeta.groups)) {
      for (let rowIndex = 0; rowIndex < page.rows.length; rowIndex += 1) {
        const number = Number(String(page.rows[rowIndex]?.[0] ?? "").trim());
        if (!Number.isInteger(number) || number < 105) {
          continue;
        }
        const currentReds = ssqDrawsByTail.get(String(number));
        if (!currentReds) {
          continue;
        }
        const reds = [...currentReds].sort((a, b) => Number(a) - Number(b));
        const blue = ssqBlueByTail.get(String(number)) || "";
        const blueTail = blue ? String(Number(blue) % 10) : "";
        for (const group of pickMeta.groups) {
          const columnIndex = Number(group.column);
          if (!Number.isInteger(columnIndex) || columnIndex <= 0) {
            continue;
          }
          let value = "";
          let mark = "";
          if (group.scope === "blue") {
            if (blueTail) {
              value = blueTail;
              mark = (group.tails || []).includes(blueTail) ? "right" : "wrong";
            }
          } else {
            const set = new Set(group.numbers || []);
            const count = reds.filter((ball) => set.has(ball)).length;
            value = String(count);
            mark = count >= 1 ? "right" : "wrong";
          }
          if (!value) {
            continue;
          }
          const row = page.rows[rowIndex];
          const cellKey = `${page.id}|${rowIndex}|${columnIndex}`;
          const previous = state.cells[cellKey];
          const current = String(row?.[columnIndex] ?? "");
          const owned = force || current === value
            || (previous ? current === previous.value : !current);
          state.cells[cellKey] = { value };
          if (owned && current !== value) {
            row[columnIndex] = value;
            summary[current ? "replaced" : "filled"] += 1;
          }
          if (owned && mark) {
            const markLine = page.marks[rowIndex];
            const markKey = `mark|${page.id}|${rowIndex}|${columnIndex}`;
            const prevMark = state.cells[markKey];
            const curMark = String(markLine?.[columnIndex] ?? "");
            const markOwned = force || !curMark
              || (prevMark ? curMark === prevMark.mark : false);
            state.cells[markKey] = { mark };
            if (markOwned && curMark !== mark && markLine) {
              markLine[columnIndex] = mark;
              summary.judged += 1;
            }
          }
        }
      }
    }

    // S4 分区统计（ssqZones）：格子 = 本区边界号中**开出的那些**（如 15、
    // 两个都开出写「11 22」，一个没开留空——v70 起，不写落区个数）；
    // 判定 = 本区两个边界号任一开出 = 对。只依赖当期开奖，105 行起即可填。
    const zonesMeta = page.ssqZones;
    if (zonesMeta && Array.isArray(zonesMeta.groups)) {
      for (let rowIndex = 0; rowIndex < page.rows.length; rowIndex += 1) {
        const number = Number(String(page.rows[rowIndex]?.[0] ?? "").trim());
        if (!Number.isInteger(number) || number < 105) {
          continue;
        }
        const currentReds = ssqDrawsByTail.get(String(number));
        if (!currentReds) {
          continue;
        }
        const reds = [...currentReds].sort((a, b) => Number(a) - Number(b));
        for (const group of zonesMeta.groups) {
          for (const zone of group.zones || []) {
            const columnIndex = Number(zone.column);
            if (!Number.isInteger(columnIndex) || columnIndex <= 0) {
              continue;
            }
            const hits = (zone.edges || [])
              .filter((edge) => reds.includes(String(edge)));
            if (writeFeedCell(page, state, rowIndex, columnIndex, hits.join(" "), force)) {
              summary.filled += 1;
            }
            if (writeFeedMark(page, state, rowIndex, columnIndex,
              hits.length ? "right" : "wrong", force)) {
              summary.judged += 1;
            }
          }
        }
      }
    }

    // S5（ssqS5，v70 布局）：「12/23/34/45/56」= 上期第 i、i+1 位（升序 A–F 顺次）
    //   之间【含两端】的号码，本期开出的显示在格子里（如「06 11 13」），
    //   开出任意一个 = 对（重号/连号重复也算对），没开留空 = 错；105 行缺 104 期整组留空；
    //   隔一空列后「1/2/3/4」= 当期四分区哪区没出（断）= 对、落号 = 错，格子留空。
    const s5Meta = page.ssqS5;
    if (s5Meta) {
      for (let rowIndex = 0; rowIndex < page.rows.length; rowIndex += 1) {
        const number = Number(String(page.rows[rowIndex]?.[0] ?? "").trim());
        if (!Number.isInteger(number) || number < 105) {
          continue;
        }
        const currentReds = ssqDrawsByTail.get(String(number));
        if (!currentReds) {
          continue;
        }
        const reds = [...currentReds].sort((a, b) => Number(a) - Number(b));
        for (const zone of s5Meta.zoneColumns || []) {
          const columnIndex = Number(zone.column);
          const from = Number(zone.from);
          const to = Number(zone.to);
          if (!Number.isInteger(columnIndex) || columnIndex <= 0
            || !Number.isFinite(from) || !Number.isFinite(to)) {
            continue;
          }
          const count = reds.filter((ball) => {
            const n = Number(ball);
            return n >= from && n <= to;
          }).length;
          // v70：断列格子不写个数，留空；判定断 = 对
          if (writeFeedCell(page, state, rowIndex, columnIndex, "", force)) {
            summary.filled += 1;
          }
          if (writeFeedMark(page, state, rowIndex, columnIndex,
            count === 0 ? "right" : "wrong", force)) {
            summary.judged += 1;
          }
        }
        for (const gap of s5Meta.gapColumns || []) {
          const columnIndex = Number(gap.column);
          const fromSlot = Number(gap.fromSlot);
          const toSlot = Number(gap.toSlot);
          if (!Number.isInteger(columnIndex) || columnIndex <= 0
            || !Number.isInteger(fromSlot) || !Number.isInteger(toSlot)) {
            continue;
          }
          const prevReds = ssqDrawsByTail.get(String(number - 1));
          if (!prevReds) {
            continue; // 缺上期（105 行）整组留空不硬判
          }
          const prev = [...prevReds].sort((a, b) => Number(a) - Number(b));
          const lo = Math.min(Number(prev[fromSlot]), Number(prev[toSlot]));
          const hi = Math.max(Number(prev[fromSlot]), Number(prev[toSlot]));
          if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
            continue;
          }
          const hits = reds.filter((ball) => {
            const n = Number(ball);
            return n >= lo && n <= hi;
          });
          if (writeFeedCell(page, state, rowIndex, columnIndex, hits.join(" "), force)) {
            summary.filled += 1;
          }
          if (writeFeedMark(page, state, rowIndex, columnIndex,
            hits.length ? "right" : "wrong", force)) {
            summary.judged += 1;
          }
        }
      }
    }

    // S6（ssqMod，v71）：每位数 ÷ 4 的余数。7 组 = 第 1–6 位红球（升序）+ 蓝球，
    //   每组 4 个格子分别代表余数 0/1/2/3，落在哪一格就在那一格打 ✓（其余留空）。
    //   例：02 04 13 14 15 30 + 蓝 08 → 2 0 1 2 3 2 + 0。
    const modMeta = page.ssqMod;
    if (modMeta && Array.isArray(modMeta.groups)) {
      for (const [tail, rawReds] of ssqDrawsByTail) {
        const rowIndex = ssqHistoryRowIndex(page, Number(tail));
        if (rowIndex < 0) {
          continue;
        }
        const reds = [...rawReds].sort((a, b) => Number(a) - Number(b));
        const blue = ssqBlueByTail.get(String(tail)) || "";
        for (const group of modMeta.groups) {
          const slot = Number(group.slot);
          const columns = (group.columns || []).map(Number);
          const ball = slot === 7 ? blue : reds[slot - 1];
          if (!ball || !columns.length) {
            continue;
          }
          const remainder = Number(ball) % 4;
          columns.forEach((columnIndex, offset) => {
            if (!Number.isInteger(columnIndex) || columnIndex <= 0) {
              return;
            }
            if (writeFeedMark(page, state, rowIndex, columnIndex,
              offset === remainder ? "right" : "", force)) {
              summary.judged += 1;
            }
          });
        }
      }
    }

    // S7（ssqRepeat，v71）：F = 上期、G1 = 隔 1 期（往前 2 期）… G6 = 隔 6 期（往前 7 期）；
    //   每组 6 个格子 = 本期第 1–6 位，与对比期重复的号码出现在第几位就在那一格打 ✓，
    //   不重复留空（只打对号、不打错号）；对比期无数据（105 起的前几行）整组留空。
    const repeatMeta = page.ssqRepeat;
    if (repeatMeta && Array.isArray(repeatMeta.groups)) {
      for (const [tail, rawReds] of ssqDrawsByTail) {
        const rowIndex = ssqHistoryRowIndex(page, Number(tail));
        if (rowIndex < 0) {
          continue;
        }
        const reds = [...rawReds].sort((a, b) => Number(a) - Number(b));
        for (const group of repeatMeta.groups) {
          const columns = (group.columns || []).map(Number);
          const offset = Number(group.offset);
          if (!Number.isInteger(offset) || offset <= 0 || !columns.length) {
            continue;
          }
          const previousReds = ssqDrawsByTail.get(String(Number(tail) - offset));
          const repeat = previousReds ? new Set(previousReds) : null;
          columns.forEach((columnIndex, position) => {
            if (!Number.isInteger(columnIndex) || columnIndex <= 0) {
              return;
            }
            const hit = repeat ? repeat.has(reds[position]) : false;
            if (writeFeedMark(page, state, rowIndex, columnIndex,
              hit ? "right" : "", force)) {
              summary.judged += 1;
            }
          });
        }
      }
    }
  }

  saveSsqFeedState(SSQ_DERIVED_STATE_KEY, state);
  if (summary.filled || summary.replaced || summary.judged) {
    const saved = await persistDocumentsNow(documents);
    if (!saved) {
      dirty = true;
    }
    updateSaveStatus();
    if (options.render !== false) {
      renderCurrentDocument();
    }
  }
  return summary;
}

/**
 * 包装：S1 历史开奖同步完后，顺手把 S2 / S3 的派生列也补一遍。
 * ssqDrawsByTail 在 core 里灌好，两个 early-return 的分支也要保证派生能跑。
 */
async function applySsqHistoryFeed(options = {}) {
  let summary = null;
  try {
    summary = await applySsqHistoryFeedCore(options);
  } finally {
    try {
      await applySsqDerivedFeed(options);
    } catch (error) {
      // 派生列失败不影响 S1 本体
    }
  }
  return summary;
}

/**
 * 未开奖期的残留判定清洗（2026-11-30，第 39–49 页「虚假号码」事故）。
 *
 * 现象：浏览器本机存档（localStorage）里，未来期（编号 > 最新开奖期）的行
 * 残留着满格绿色 ✓ 判定标记；云端 / 静态 documents.json 里这些行 marks 全空。
 * 「本机存档优先」让残留判定盖住云端，屏幕就出现「没开奖却一堆对号」。
 *
 * 规则（对任何 SSQ 导入页都成立，与公式无关）：开奖库里查不到的期号 = 没开奖，
 * 没开奖不可能有对错判定 → 清掉该行所有 marks。
 * S1 开奖号原始页额外清开奖号/蓝号/跨度/和值列：本机存档未来期会残留第三方
 * 占位号 01 02 03 04 05 06 + 蓝 07（历史坑），未开奖期不该有开奖号。
 * 公式派生页（S3/S8 系列）的下一期预测按既定口径保留，绝不误清。
 * 只在开奖库已灌入（ssqDrawsByTail 非空）时运行，避免拉取失败误清已开奖行；
 * 再加「编号 > 最新开奖期」双闸，双保险。
 *
 * 不落盘：只清洗内存里的 documents，屏幕即刻正确；本机原始存档不动。
 * 返回被清格数，便于自证。
 */
function purgeFutureVerdicts(docList) {
  if (!Array.isArray(docList) || !ssqDrawsByTail || ssqDrawsByTail.size === 0) {
    return 0;
  }
  const latest = Number(ssqLatestTail) || 0;
  let cleared = 0;
  for (const doc of docList) {
    if (!isSsqImportDocument(doc)) continue;
    const marks = Array.isArray(doc.marks) ? doc.marks : null;
    if (!marks) continue;
    const rows = Array.isArray(doc.rows) ? doc.rows : [];
    for (let r = 0; r < marks.length; r += 1) {
      const rawNo = String(rows[r]?.[0] ?? "").replace(/\D/g, "");
      if (!rawNo) continue;
      const no = Number(rawNo);
      if (!Number.isFinite(no)) continue;
      // 双闸：编号超过最新开奖期 且 开奖库里查不到 → 判定为未来期
      if (!(latest > 0 && no > latest) || ssqDrawsByTail.has(String(no))) continue;
      const line = marks[r];
      if (Array.isArray(line)) {
        for (let c = 0; c < line.length; c += 1) {
          if (line[c]) { line[c] = ""; cleared += 1; }
        }
      }
      // S1 开奖号原始页：清未来期残留的开奖号/蓝号/跨度/和值（占位号）。
      // 只认带 ssqImport 的页（唯一就是 S1）；公式派生页无此字段，绝不误清。
      const imp = doc.ssqImport;
      if (imp && Array.isArray(rows[r])) {
        const numCols = [imp.openColumn, imp.blueColumn, imp.spanColumn, imp.sumColumn]
          .map((v) => Number(v))
          .filter((c) => Number.isInteger(c) && c > 0 && c < rows[r].length);
        for (const c of numCols) {
          if (String(rows[r][c] ?? "").trim()) { rows[r][c] = ""; cleared += 1; }
        }
      }
    }
  }
  return cleared;
}

// ---------------------------------------------------------------- S9 / S10 增量同步
// 与 S1 同一套优先级：手工录入 > 自动导入。这两份 JSON 自带当期号码，
// 所以「号码」和「对错标记」一起补，不用点「立即同步」也能看到新一期。

function loadSsqFeedState(key) {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object" && parsed.cells) {
      return parsed;
    }
  } catch (error) {
    // 忽略：状态丢了下次重灌一遍，不会覆盖手工内容
  }
  return { cells: {} };
}

function saveSsqFeedState(key, state) {
  try {
    window.localStorage.setItem(key, JSON.stringify(state));
  } catch (error) {
    // 忽略：只影响下次能否识别「上次自动值」
  }
}

/** 作者短名 → 列下标。优先按表头文字找（用户改过列名也认），找不到再按固定位置。 */
function ssqFeedColumn(archiveDocument, authorName, fallbackIndex) {
  const wanted = String(authorName ?? "").trim();
  if (wanted) {
    const found = archiveDocument.columns.findIndex(
      (column) => String(column ?? "").trim() === wanted,
    );
    if (found > 0) {
      return found;
    }
  }
  return fallbackIndex;
}

/** 期号后三位 → 行下标（编号 105 = 第一行），与导入脚本同一套算法。 */
function ssqFeedRowIndex(archiveDocument, tail) {
  return ssqHistoryRowIndex(archiveDocument, Number(tail));
}

function isSsqFeedIssueCurrent(issue) {
  const match = String(issue ?? "").match(/^20\d{5}$/);
  if (!match) {
    return false;
  }
  const tail = Number(match[0].slice(-3));
  let latestDrawTail = 0;
  for (const knownTail of ssqDrawsByTail.keys()) {
    latestDrawTail = Math.max(latestDrawTail, Number(knownTail) || 0);
  }
  return latestDrawTail >= 105 && tail >= 105 && tail <= latestDrawTail + 1;
}

/** 只覆盖空格或「上次自动写入值」；返回是否真的改了内容。 */
function writeFeedCell(archiveDocument, state, rowIndex, columnIndex, value, force) {
  const row = archiveDocument.rows[rowIndex];
  if (!row || columnIndex <= 0 || columnIndex >= archiveDocument.columns.length) {
    return false;
  }
  const key = `${archiveDocument.id}|${rowIndex}|${columnIndex}`;
  const previous = state.cells[key];
  const current = String(row[columnIndex] ?? "");
  let owned = force;
  if (!owned) {
    if (!previous) {
      owned = !current;
    } else if (current && current === previous.value) {
      owned = true;
    }
  }
  state.cells[key] = { value };
  if (!owned || current === value) {
    return false;
  }
  row[columnIndex] = value;
  return true;
}

/** 对错标记同样只动空格或上次自动写入的那枚。 */
function writeFeedMark(archiveDocument, state, rowIndex, columnIndex, mark, force) {
  const marks = archiveDocument.marks;
  if (!Array.isArray(marks) || !Array.isArray(marks[rowIndex])) {
    return false;
  }
  if (columnIndex <= 0 || columnIndex >= archiveDocument.columns.length) {
    return false;
  }
  const key = `mark|${archiveDocument.id}|${rowIndex}|${columnIndex}`;
  const previous = state.cells[key];
  const current = String(marks[rowIndex][columnIndex] ?? "");
  let owned = force;
  if (!owned) {
    if (!previous) {
      owned = !current;
    } else if (current && current === previous.mark) {
      owned = true;
    }
  }
  state.cells[key] = { mark };
  if (!owned || current === mark) {
    return false;
  }
  marks[rowIndex][columnIndex] = mark;
  return true;
}

/**
 * 三种玩法的判定口径（与 scripts/import_ssq_s9.py、import_ssq_s10.py 保持一致）：
 *   dan3       红球三胆：任意一个号开出来就算对
 *   kill-red3  红球杀三码：开出任意一个就算错
 *   kill-blue3 蓝球杀三码：开出蓝球就算错
 * 没有开奖号（还没开奖）时返回空，不硬判。
 */
function judgeSsqPicks(kind, picks, redNumbers, blueNumber) {
  const picksList = Array.isArray(picks) ? picks.filter(Boolean) : [];
  if (!picksList.length) {
    return "";
  }
  if (kind === "kill-blue3") {
    if (!blueNumber) {
      return "";
    }
    return picksList.includes(blueNumber) ? "wrong" : "right";
  }
  const reds = Array.isArray(redNumbers) ? redNumbers.filter(Boolean) : [];
  if (!reds.length) {
    return "";
  }
  const hit = picksList.some((ball) => reds.includes(ball));
  if (kind === "kill-red3") {
    return hit ? "wrong" : "right";
  }
  return hit ? "right" : "wrong";
}

/** S9-1 / S9-2 / S9-3：78500 三个栏目一次抓，号码和开奖号在同一份 JSON 里。 */
async function applySsqS9Feed(options = {}) {
  let payload = null;
  try {
    payload = await loadDailyData(SSQ_S9_URL, "s9");
  } catch (error) {
    return null;
  }
  const sections = payload?.sections;
  if (!sections || typeof sections !== "object") {
    return null;
  }
  const pages = documents.filter((doc) => doc?.ssqSection?.section && sections[doc.ssqSection.section]);
  if (!pages.length) {
    return null;
  }
  const force = options.force === true;
  const state = loadSsqFeedState(SSQ_S9_STATE_KEY);
  const summary = { filled: 0, replaced: 0, judged: 0, issues: 0 };
  const issueSet = new Set();

  for (const page of pages) {
    const meta = page.ssqSection;
    const bucketIssues = sections[meta.section];
    const authors = Array.isArray(meta.authors) ? meta.authors : [];
    // S9 的 10 位作者不是连续 1–10 列（第 6 列是窄分隔），列位以 meta.columns 为准
    const metaColumns = Array.isArray(meta.columns) ? meta.columns : null;
    for (const issue of Object.keys(bucketIssues).sort()) {
      if (!isSsqFeedIssueCurrent(issue)) {
        continue;
      }
      const entry = bucketIssues[issue];
      if (!entry) {
        continue;
      }
      const rowIndex = ssqFeedRowIndex(page, String(issue).slice(-3));
      if (rowIndex < 0 || rowIndex >= page.rows.length) {
        continue;
      }
      const picks = entry.picks || {};
      authors.forEach((author, position) => {
        const numbers = (picks[author] || []).map((ball) => String(ball)).filter(Boolean);
        if (!numbers.length) {
          return;
        }
        const columnIndex = ssqFeedColumn(page, author, metaColumns ? metaColumns[position] : position + 1);
        const value = numbers.join(" ");
        const current = String(page.rows[rowIndex]?.[columnIndex] ?? "");
        if (writeFeedCell(page, state, rowIndex, columnIndex, value, force)) {
          summary[current ? "replaced" : "filled"] += 1;
        }
        // 手工填的格子（值不等于自动值）不贴对错标记，免得替用户判错
        if (String(page.rows[rowIndex]?.[columnIndex] ?? "") !== value) {
          return;
        }
        const mark = judgeSsqPicks(entry.kind || meta.kind, numbers, entry.red, entry.blue);
        if (mark && writeFeedMark(page, state, rowIndex, columnIndex, mark, force)) {
          summary.judged += 1;
        }
      });
      issueSet.add(issue);
    }
  }

  summary.issues = issueSet.size;
  saveSsqFeedState(SSQ_S9_STATE_KEY, state);
  if (summary.filled || summary.replaced || summary.judged) {
    const saved = await persistDocumentsNow(documents);
    if (!saved) {
      dirty = true;
    }
    updateSaveStatus();
    if (options.render !== false) {
      renderCurrentDocument();
    }
  }
  return summary;
}

/** S10-1 / S10-2：800820 专家三胆；开奖号沿用 S1 那份 ssq-history（ssqDrawsByTail）。 */
async function applySsqExpertsFeed(options = {}) {
  let payload = null;
  try {
    payload = await loadDailyData(SSQ_EXPERTS_URL, "experts");
  } catch (error) {
    return null;
  }
  const issues = payload?.issues;
  if (!issues || typeof issues !== "object") {
    return null;
  }
  const pages = documents.filter((doc) => doc?.ssqExperts);
  if (!pages.length) {
    return null;
  }
  const force = options.force === true;
  const state = loadSsqFeedState(SSQ_EXPERTS_STATE_KEY);
  const summary = { filled: 0, replaced: 0, judged: 0, issues: 0 };
  const issueSet = new Set();

  for (const page of pages) {
    const meta = page.ssqExperts;
    const authors = Array.isArray(meta.authors) ? meta.authors : [];
    for (const issue of Object.keys(issues).sort()) {
      if (!isSsqFeedIssueCurrent(issue)) {
        continue;
      }
      const bucket = issues[issue] || {};
      const rowIndex = ssqFeedRowIndex(page, String(issue).slice(-3));
      if (rowIndex < 0 || rowIndex >= page.rows.length) {
        continue;
      }
      const reds = ssqDrawsByTail.get(String(Number(String(issue).slice(-3)))) || [];
      authors.forEach((author, position) => {
        const entry = bucket[author];
        const numbers = (entry?.numbers || []).map((ball) => String(ball)).filter(Boolean);
        if (!numbers.length) {
          return;
        }
        const columnIndex = ssqFeedColumn(page, author, position + 1);
        const value = numbers.join(" ");
        const current = String(page.rows[rowIndex]?.[columnIndex] ?? "");
        if (writeFeedCell(page, state, rowIndex, columnIndex, value, force)) {
          summary[current ? "replaced" : "filled"] += 1;
        }
        // 同上：只有格子里确实是自动写进去的号码，才贴对错
        if (String(page.rows[rowIndex]?.[columnIndex] ?? "") !== value) {
          return;
        }
        const mark = judgeSsqPicks("dan3", numbers, reds, "");
        if (mark && writeFeedMark(page, state, rowIndex, columnIndex, mark, force)) {
          summary.judged += 1;
        }
      });
      issueSet.add(issue);
    }
  }

  summary.issues = issueSet.size;
  saveSsqFeedState(SSQ_EXPERTS_STATE_KEY, state);
  if (summary.filled || summary.replaced || summary.judged) {
    const saved = await persistDocumentsNow(documents);
    if (!saved) {
      dirty = true;
    }
    updateSaveStatus();
    if (options.render !== false) {
      renderCurrentDocument();
    }
  }
  return summary;
}

/** S 系列导入页：page.header 是组名表头行（span 序列），下面一行才是可编辑列名。 */
function isImportHeaderDocument(archiveDocument) {
  return Array.isArray(archiveDocument?.header) && archiveDocument.header.length > 0;
}

/**
 * S 系列导入页表头：上行组名（各跨 span 列，来自 WPS 原表的合并单元格），
 * 下行是全部子列的可编辑列名。组名暂为静态文本，列名照常可点击修改。
 */
function buildImportHeaderRows(archiveDocument) {
  const rows = [];
  const groupRow = document.createElement("tr");
  groupRow.className = "is-import-group-row";
  let covered = 0;
  for (const group of archiveDocument.header) {
    const th = document.createElement("th");
    th.scope = "colgroup";
    const span = Math.max(1, Number(group?.span) || 1);
    th.colSpan = span;
    th.className = "is-import-group-head";
    th.textContent = String(group?.text ?? "").trim();
    groupRow.append(th);
    covered += span;
  }
  if (covered !== archiveDocument.columns.length) {
    // 组名行覆盖列数与子列数对不上时，宁可退回单行表头也不渲染错位表
    return [];
  }
  rows.push(groupRow);
  const labelRow = document.createElement("tr");
  labelRow.className = "is-import-label-row";
  for (const [columnIndex, column] of archiveDocument.columns.entries()) {
    const th = document.createElement("th");
    th.scope = "col";
    const input = document.createElement("input");
    input.className = "column-input";
    input.type = "text";
    input.value = column;
    input.maxLength = MAX_COLUMN_NAME_LENGTH;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.dataset.columnIndex = String(columnIndex);
    input.setAttribute("aria-label", `第 ${columnIndex + 1} 列的名称，可点击修改`);
    input.title = "点击可修改列名";
    th.append(input);
    labelRow.append(th);
  }
  rows.push(labelRow);
  return rows;
}

/** 通用单行表头：每个子列一个可编辑列名输入框。 */
function buildPlainHeaderRow(archiveDocument, statIndexes) {
  const headerRow = document.createElement("tr");
  for (const [columnIndex, column] of archiveDocument.columns.entries()) {
    const header = document.createElement("th");
    header.scope = "col";
    const columnInput = document.createElement("input");
    columnInput.className = "column-input";
    columnInput.type = "text";
    columnInput.value = column;
    columnInput.maxLength = MAX_COLUMN_NAME_LENGTH;
    columnInput.autocomplete = "off";
    columnInput.spellcheck = false;
    columnInput.dataset.columnIndex = String(columnIndex);
    columnInput.setAttribute("aria-label", `第 ${columnIndex + 1} 列的名称，可点击修改`);
    columnInput.title = "点击可修改列名";
    if (statIndexes.has(columnIndex)) {
      columnInput.classList.add("is-statistics-head");
      columnInput.title = "统计列只读：按已填数字自动汇总排序（未填格不阻断，随数据更新）；尾跨/杀号页留 1–2 个，胆码页留 3–4 个；统计项右侧的 ✓/✕ 可点击切换（默认自动判定）";
    }
    header.append(columnInput);
    headerRow.append(header);
  }
  return [headerRow];
}

/**
 * S 系列导入页滚动缓冲：行数达到 maxRows 且每一行都填满时，
 * 删掉最早一行、末尾补一个空行，marks（对错标记）随行整体上移。
 * 返回是否发生了滚动，调用方据此刷新渲染。
 */
function maybeRollDocument(archiveDocument) {
  if (!archiveDocument?.rolling) {
    return false;
  }
  const maxRows = Number(archiveDocument.maxRows) || 200;
  const rows = archiveDocument.rows;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length < maxRows) {
    return false;
  }
  const isFullRow = (row) => Array.isArray(row)
    && row.every((cell) => String(cell ?? "").trim() !== "");
  if (!rows.every(isFullRow)) {
    return false;
  }
  const columnCount = archiveDocument.columns.length;
  rows.shift();
  rows.push(new Array(columnCount).fill(""));
  const marks = ensureMarks(archiveDocument);
  if (Array.isArray(marks)) {
    marks.shift();
    marks.push(new Array(columnCount).fill(""));
  }
  return true;
}

function buildShapeColumnInput(archiveDocument, columnIndex, ariaLabel) {
  const input = document.createElement("input");
  input.className = "column-input";
  input.type = "text";
  input.value = archiveDocument.columns[columnIndex];
  input.maxLength = MAX_COLUMN_NAME_LENGTH;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.dataset.columnIndex = String(columnIndex);
  input.setAttribute("aria-label", ariaLabel);
  input.title = "点击可修改列名";
  return input;
}

/**
 * 第 31 页表头：上行 15 个两字组名（各跨两列），下行 30 个单字状态格。
 * 编号与统计各纵向跨两行；状态格仍是可编辑列名，判定逻辑按列名走，不依赖分组。
 */
function buildShapeHeaderRows(archiveDocument, statIndexes) {
  const groupRow = document.createElement("tr");
  groupRow.className = "is-shape-group-row";
  const labelRow = document.createElement("tr");
  labelRow.className = "is-shape-state-row";
  const lastIndex = archiveDocument.columns.length - 1;

  const corner = document.createElement("th");
  corner.scope = "col";
  corner.rowSpan = 2;
  corner.className = "is-shape-corner";
  corner.append(buildShapeColumnInput(archiveDocument, 0, "第 1 列的名称，可点击修改"));
  groupRow.append(corner);

  for (const [groupIndex, groupLabel] of SHAPE_GROUP_LABELS.entries()) {
    const groupHead = document.createElement("th");
    groupHead.scope = "colgroup";
    groupHead.colSpan = 2;
    groupHead.className = "is-shape-group-head";
    groupHead.dataset.group = String(groupIndex);
    groupHead.textContent = groupLabel;
    groupHead.title = `${groupLabel}：${groupLabel[0]} / ${groupLabel[1]} 两列`;
    if (groupIndex % 2 === 1) {
      groupHead.classList.add("is-group-alt");
    }
    groupRow.append(groupHead);
  }

  if (statIndexes.has(lastIndex)) {
    const statHead = document.createElement("th");
    statHead.scope = "col";
    statHead.rowSpan = 2;
    statHead.className = "is-shape-corner is-statistics-head";
    const statInput = buildShapeColumnInput(archiveDocument, lastIndex, "统计列的名称");
    statInput.classList.add("is-statistics-head");
    statInput.title = "统计列只读：形态页不汇总数字，保持留空";
    statHead.append(statInput);
    groupRow.append(statHead);
  }

  for (let columnIndex = 1; columnIndex < lastIndex; columnIndex += 1) {
    const groupIndex = Math.floor((columnIndex - 1) / 2);
    const header = document.createElement("th");
    header.scope = "col";
    header.className = "is-shape-state-head";
    header.dataset.group = String(groupIndex);
    header.dataset.state = archiveDocument.columns[columnIndex];
    if (groupIndex % 2 === 1) {
      header.classList.add("is-group-alt");
    }
    header.append(buildShapeColumnInput(
      archiveDocument,
      columnIndex,
      `第 ${columnIndex + 1} 列的名称，可点击修改`,
    ));
    labelRow.append(header);
  }
  return [groupRow, labelRow];
}

/** 去掉列名末尾的位名，取作者名（神采百 → 神采）。 */
function authorBase(archiveDocument, columnIndex) {
  const text = String(archiveDocument.columns[columnIndex] ?? "");
  for (const label of archiveDocument.positionLabels || []) {
    if (text.length > 1 && text.endsWith(label)) {
      return text.slice(0, -1);
    }
  }
  return text;
}

/**
 * 统计列的位置。普通页只有 1 个统计列（最后一列）；
 * 百十个分列页看表尾是否还有 统计百/统计十/统计个 三列，没有就不统计。
 */
function statisticsColumns(archiveDocument) {
  if (statisticsMode(archiveDocument) === "none") {
    return []; // 导入页没有统计列：满行汇总不生效，整行都是录入格
  }
  const last = archiveDocument.columns.length - 1;
  if (isSplitPositionDocument(archiveDocument)) {
    const tail = archiveDocument.columns.slice(-3).map((name) => String(name ?? "").trim());
    const hasStatistics = tail.length === 3 && tail.every((name) => /^统计[百十个]$/.test(name));
    if (!hasStatistics) {
      return [];
    }
    return [0, 1, 2].map((position) => ({ index: last - 2 + position, position }));
  }
  return [{ index: last, position: null }];
}

function statisticsColumnIndex(archiveDocument) {
  const stats = statisticsColumns(archiveDocument);
  return stats.length ? stats[stats.length - 1].index : archiveDocument.columns.length - 1;
}

function isStatisticsColumn(archiveDocument, columnIndex) {
  return statisticsColumns(archiveDocument).some((item) => item.index === columnIndex);
}

function positionInfo(archiveDocument, columnIndex) {
  if (!isSplitPositionDocument(archiveDocument) || columnIndex < 1) {
    return null;
  }
  const offset = columnIndex - 1;
  const authorColumns = archiveDocument.columns.length - 1 - statisticsColumns(archiveDocument).length;
  if (offset >= authorColumns) {
    return null;
  }
  return {
    group: Math.floor(offset / 3),
    position: offset % 3,
    label: archiveDocument.positionLabels[offset % 3],
  };
}

/**
 * v104 第 20 页（百十个SH）连错红字（2026-11-14 用户定案，v103 口径作废）：
 * 某一列（作者×位）的历史判定里，只要出现连续 ✕ 达到 STREAK_LOST_MIN 个（含），
 * 表头里该列的「百 / 十 / 个」字样就红字显示；判出一个 ✓ 断串后自动恢复。
 * 连错按「列内最大连错」算——不管在历史头部、中间还是尾部，连到 4 个就算
 * （神采十 297–301 连错 5、铁人个 297–300 连错 4 都要红）。
 * 返回需要标红的列号 Set，渲染时给表头 th 加 is-streak-lost。
 */
function streakLostColumns(archiveDocument, marks) {
  const columns = new Set();
  if (!isSplitPositionDocument(archiveDocument) || !Array.isArray(marks)) {
    return columns;
  }
  for (let columnIndex = 1; columnIndex < archiveDocument.columns.length; columnIndex += 1) {
    if (isStatisticsColumn(archiveDocument, columnIndex)) {
      continue; // 统计列不参与（第 20 页本来也没有统计列）
    }
    let streak = 0;
    for (let rowIndex = 0; rowIndex < marks.length; rowIndex += 1) {
      const mark = String(marks[rowIndex]?.[columnIndex] ?? "");
      if (mark === MARK_WRONG) {
        streak += 1;
        if (streak >= STREAK_LOST_MIN) {
          columns.add(columnIndex);
          break;
        }
      } else if (mark === MARK_RIGHT) {
        streak = 0; // ✓ 断串
      }
      // 空判定（未开奖）不打断已有连错串，也不计入
    }
  }
  return columns;
}

// 手工点 ✓/✕ 后连错串会变：原地重算表头红字 class，不重建表格
function refreshStreakLostInPlace(archiveDocument) {
  if (!isSplitPositionDocument(archiveDocument)) {
    return;
  }
  const red = streakLostColumns(archiveDocument, ensureMarks(archiveDocument));
  for (const header of elements.tableHead.querySelectorAll("th.is-position-head")) {
    const columnIndex = Number(header.dataset.columnIndex);
    header.classList.toggle("is-streak-lost", Number.isInteger(columnIndex) && red.has(columnIndex));
  }
}

/**
 * S10-1 的重复号统计：把每格当成一串双色球号码（01–33）按「球」计数，
 * 只取本行出现 ≥2 次的球，次数降序、同次数按号码升序，最多 3 个。
 * 判定：这组重复号里只要有一个出现在当期开奖红球，就算对。
 */
function computeSsqRepeatStatistics(row, archiveDocument, entry) {
  const repeatLimit = ssqRepeatLimit(archiveDocument);
  const showTimes = Boolean(archiveDocument.repeatShowTimes);
  const counts = new Map();
  let filled = 0;
  for (let columnIndex = 1; columnIndex < entry.index; columnIndex += 1) {
    // 清退作者整列留空，不参与统计分母（2026-11-29 用户定案）
    if (isRetiredColumn(archiveDocument, columnIndex)) {
      continue;
    }
    const value = String(row[columnIndex] ?? "").trim();
    if (!value) {
      continue;
    }
    filled += 1;
    for (const ball of new Set(parseSsqBalls(value))) {
      counts.set(ball, (counts.get(ball) || 0) + 1);
    }
  }
  if (!filled) {
    return { text: "", verdict: "", detail: "本行还没填，先不统计", mode: SSQ_REPEAT_MODE };
  }
  const repeated = [...counts.entries()]
    .filter(([, times]) => times >= 2)
    .sort((first, second) => second[1] - first[1] || Number(first[0]) - Number(second[0]))
    .slice(0, repeatLimit);
  if (!repeated.length) {
    return {
      text: "",
      verdict: "",
      detail: `本行已填 ${filled} 格 · 暂无可重复号码（同一号码要出现 2 次以上）`,
      mode: SSQ_REPEAT_MODE,
    };
  }
  // 2026-12-15 用户定：胆码统计格只显示纯号码（排序仍按重复次数降序），不带 ×次数
  const text = repeated.map(([ball]) => ball).join(" ");
  // S14 胆码统计项：只对中奖胆码绿字，不再做整格对错判定（2026-12-15 用户定）
  // S10-1/2 仍保留自动判定，二者靠 repeatShowTimes 区分。
  let verdict = "";
  if (!showTimes) {
    const reds = ssqDrawsByTail.get(String(row[0] ?? "").trim()) || null;
    if (reds && reds.length) {
      verdict = repeated.some(([ball]) => reds.includes(ball)) ? MARK_RIGHT : MARK_WRONG;
    }
  }
  const verdictNote = verdict === MARK_RIGHT ? " · 判定：对" : verdict === MARK_WRONG ? " · 判定：错" : "";
  return {
    text,
    verdict,
    detail: `重复号 · 已填 ${filled} 格 · `
      + repeated.map(([ball, times]) => `${ball} 出现 ${times} 次`).join("，")
      + ` · 最多留 ${repeatLimit} 个${verdictNote}`,
    mode: SSQ_REPEAT_MODE,
  };
}

/**
 * 统计一行的数字频次。按现有数据统计（2026-12-18 用户定案）：
 * 未填格跳过不阻断，数据到位后重算自动调整统计结果；
 * 已清退作者的整列留空，按剩余作者统计。
 * 一格一票：同一格里重复的数字只计一次（如 553399 的 5/3/9 各计 1 票）。
 * 排序：次数降序；次数相同按数字升序，保证结果稳定可复现。
 * 百十个分列页按「位」各自统计：只取同一位的录入格。
 */
function computeRowStatistics(row, archiveDocument, statColumnIndex = statisticsColumnIndex(archiveDocument)) {
  const mode = statisticsMode(archiveDocument);
  const stats = statisticsColumns(archiveDocument);
  if (!stats.length) {
    return { text: "", verdict: "", detail: "本页不设统计列", mode };
  }
  const entry = stats.find((item) => item.index === statColumnIndex) || stats[stats.length - 1];
  if (mode === "form") {
    return { text: "", verdict: "", detail: "形态页按奇偶/质合对错判定，不做数字汇总", mode };
  }
  if (mode === SSQ_REPEAT_MODE) {
    return computeSsqRepeatStatistics(row, archiveDocument, entry);
  }
  const isSplit = entry.position !== null;
  const labels = isSplit ? archiveDocument.positionLabels : [];
  const scope = isSplit ? `${labels[entry.position]}位` : "本行";
  const values = [];
  for (let columnIndex = 1; columnIndex < entry.index; columnIndex += 1) {
    if (isSplit && (columnIndex - 1) % 3 !== entry.position) {
      continue;
    }
    // 清退作者整列留空，按剩余作者统计；该空格不再阻断统计（2026-11-29 用户定案）
    if (isRetiredColumn(archiveDocument, columnIndex)) {
      continue;
    }
    const value = String(row[columnIndex] ?? "").trim();
    if (!value) {
      continue; // 按现有数据统计：空格跳过，后续到数重算调整（2026-12-18 用户定案）
    }
    values.push(value);
  }
  if (!values.length) {
    return { text: "", verdict: "", detail: "本页没有可统计的录入列", mode };
  }

  const counts = new Map();
  for (const value of values) {
    for (const digit of new Set(value.replace(/\D/g, "").split(""))) {
      if (digit) {
        counts.set(digit, (counts.get(digit) || 0) + 1);
      }
    }
  }
  const ranked = [...counts.entries()].sort(
    (first, second) => second[1] - first[1] || Number(first[0]) - Number(second[0]),
  );
  if (!ranked.length) {
    return { text: "", verdict: "", detail: "本行没有数字", mode };
  }

  const keep = Math.min(STAT_BASE_COUNT[mode], ranked.length);
  const boundary = ranked[keep - 1][1];
  let size = keep;
  while (size < STAT_MAX_COUNT[mode] && size < ranked.length && ranked[size][1] === boundary) {
    size += 1;
  }
  const picked = ranked.slice(0, size);
  const text = picked.map(([digit]) => digit).join("");
  const judgeKind = isSplit
    ? POSITION_KINDS[entry.position]
    : STAT_JUDGE_KINDS.get(archiveDocument.id) || "danz";
  // 只给「本行期号 = 已开奖期号」的行判对错；没开奖的行先空着
  const drawTail = issueTail(currentDraw.issue);
  const rowTail = issueTail(row[0]);
  const verdict = drawTail && rowTail && drawTail === rowTail
    ? judgePrediction(text, currentDraw.numbers, judgeKind)
    : "";
  const verdictNote = verdict === MARK_RIGHT
    ? " · 判定：对"
    : verdict === MARK_WRONG
      ? " · 判定：错"
      : "";
  return {
    text,
    verdict,
    detail: `${isSplit ? `${scope}（${values.length} 位作者）` : mode === "kill" ? "尾跨/杀号页" : "胆码页"} · 已填 ${values.length} 格 · `
      + picked.map(([digit, times]) => `${digit} 出现 ${times} 次`).join("，")
      + ` · 只留 ${size} 个（次数降序，同次数按数字升序）${verdictNote}`,
    mode,
  };
}

function statisticsLabel(statistics) {
  if (!statistics.text) {
    return "";
  }
  if (statistics.verdict === MARK_RIGHT) {
    return `${statistics.text} ✓`;
  }
  if (statistics.verdict === MARK_WRONG) {
    return `${statistics.text} ✕`;
  }
  return statistics.text;
}

function rowHasContent(row, markRow) {
  // ✓/✕ 也算内容：S6 余数、S7 重复码位置这类页只有判定符号、没有文字值，
  // 只按值判断会把整页当成空页折叠掉（2026-11-17 第 37/38 页「正文看不到」）。
  if ((markRow || []).some((cell) => String(cell ?? "").trim() !== "")) {
    return true;
  }
  return row.slice(1).some((cell) => String(cell ?? "").trim() !== "");
}

function visibleRowIndexes(archiveDocument, options = {}) {
  if (!compactMode || (tempExpanded && !options.force)) {
    return null;
  }
  const rows = archiveDocument.rows;
  const total = rows.length;
  const visible = new Set();
  // v102 口径（2026-11-14 用户定案）：每页最多 25 行 ——
  // ① 空白行自动折叠，不占版面；
  // ② 数据随产生逐行展开，行序是「旧 → 新」，所以窗口永远贴着页面末尾（最新一期）；
  // ③ 有内容行超过 25 行时，折叠的是较早的行，最新 25 行始终可见。
  const contentIndexes = [];
  const marks = ensureMarks(archiveDocument);
  rows.forEach((row, index) => {
    if (rowHasContent(row, marks[index])) {
      contentIndexes.push(index);
    }
  });
  if (contentIndexes.length >= COMPACT_VISIBLE_ROWS) {
    for (const index of contentIndexes.slice(-COMPACT_VISIBLE_ROWS)) {
      visible.add(index);
    }
    return visible;
  }
  // 不足 25 行：有几行数据就展开几行，剩下的空白行全部折叠。
  contentIndexes.forEach((index) => {
    visible.add(index);
  });
  if (!visible.size && total) {
    // 整页还没数据时留最后一行做录入位，免得空页连一个可输入格都没有。
    visible.add(total - 1);
  }
  return visible;
}

function buildGapRow(columnCount, hiddenCount) {
  const gapRow = document.createElement("tr");
  gapRow.className = "compact-gap";
  const cell = document.createElement("td");
  cell.colSpan = columnCount;
  cell.textContent = `已折叠 ${hiddenCount} 行 · 点击展开全部`;
  gapRow.append(cell);
  return gapRow;
}

/**
 * 2026-12-01 第27页「其他/五组.docx」派生判定列：
 * 按每行编号（期号尾三位）查 group3ByIssue，显示「组三 / 组六」+ 对错符号。
 * 纯展示列——不写 documents.json、不改 columns/rows/marks，行宽测试不受影响；
 * 折叠行 colSpan 相应 +1，避免表格错位。判定缺失留空，不猜。
 * 同时给胆码列叠只读命中符号（开奖号任一位命中胆码即为对），同样不落盘。
 */
function isGroup3Document(archiveDocument) {
  return String(archiveDocument?.id || "") === GROUP3_DOC_ID;
}

/** 第27页胆码列索引（列名「胆码」，当前为第 5 列）。找不到返回 -1。 */
function group3DanColumnIndex(archiveDocument) {
  return (archiveDocument?.columns || []).findIndex((name) => String(name ?? "").trim() === "胆码");
}

/** 胆码格叠只读命中符号：4 位胆码任一数字命中开奖号 = 对 ✓，否则 ✕；未开奖不标。 */
function injectDanHitMarks(archiveDocument) {
  const colIndex = group3DanColumnIndex(archiveDocument);
  if (colIndex < 0) return;
  const bodyRows = [...elements.tableBody.querySelectorAll("tr[data-row-index]")];
  for (const tr of bodyRows) {
    const rowIndex = Number(tr.dataset.rowIndex);
    const row = archiveDocument.rows[rowIndex] || [];
    const value = String(row[colIndex] ?? "").replace(/\D/g, "");
    if (!value) continue;
    const tail = String(row[0] ?? "").replace(/\D/g, "").slice(-3);
    const draw = drawRecords.get(tail);
    if (!Array.isArray(draw) || draw.length !== 3) continue;  // 未开奖：不打对错
    const hits = recommendDigitHits(value, draw);
    if (!hits.length) continue;
    const cell = tr.children[colIndex];  // 列0=th编号，其余按列序；第27页无合并格
    if (!cell || cell.tagName !== "TD" || cell.querySelector(".dan-hit-mark")) continue;
    const hit = hits.some(Boolean);
    cell.classList.add("has-dan-hit");
    // 第32页胆码中奖数字逐码标绿（2026-12-18 曲扬定）：只绿命中开奖三位的数字，
    // 与 dan-hit-mark 的整组判定共存；覆盖层只读，编辑时隐藏，存储仍走同一 input。
    const danOverlay = buildChenhuaOverlay(value, hits);
    if (danOverlay) {
      cell.classList.add("has-chenhua-hit");
      cell.append(danOverlay);
    }
    const mark = document.createElement("span");
    mark.className = `dan-hit-mark ${hit ? "is-hit" : "is-miss"}`;
    mark.textContent = hit ? "✓" : "✕";
    mark.title = `胆码 ${value} · 开奖号 ${draw.join("")} · ${hit ? "命中" : "未命中"}`;
    cell.append(mark);
  }
}

function injectGroup3Column(archiveDocument) {
  if (!isGroup3Document(archiveDocument)) return;
  const headRow = elements.tableHead.querySelector("tr:last-child");
  if (headRow) {
    const th = document.createElement("th");
    th.scope = "col";
    th.className = "group3-derived-head";
    th.textContent = "组三判定";
    th.title = "试机号对位相乘判定的组三/组六；无试机号的期留空";
    headRow.append(th);
  }
  const bodyRows = [...elements.tableBody.querySelectorAll("tr[data-row-index]")];
  for (const tr of bodyRows) {
    const rowIndex = Number(tr.dataset.rowIndex);
    const row = archiveDocument.rows[rowIndex] || [];
    const no = String(row[0] ?? "").replace(/\D/g, "").slice(-3).replace(/^0+/, "") || "0";
    const rec = group3ByIssue.get(no);
    const td = document.createElement("td");
    td.className = "group3-derived-cell";
    if (rec?.verdict) {
      td.textContent = rec.verdict;
      td.classList.add(rec.verdict === "组三" ? "is-group3" : "is-group6");
      // 2026-12-01：每期格子上直接标判定对错（未开奖 hit=null 不打对错，遵循铁律）
      if (rec.hit === true || rec.hit === false) {
        const mark = document.createElement("span");
        mark.className = `group3-hit ${rec.hit === true ? "is-hit" : "is-miss"}`;
        mark.textContent = rec.hit === true ? "✓" : "✕";
        td.append(mark);
      }
      const detail = [];
      if (rec.productsText?.length) detail.push(`对位相乘 ${rec.productsText.join(" ")}`);
      if (rec.first?.length) detail.push(`一次运算 ${rec.first.join(" ")}`);
      if (rec.second !== null && rec.second !== undefined) detail.push(`二次运算 ${rec.second}`);
      if (rec.pairHit?.length) detail.push(`对儿 ${rec.pairHit.join(" ")}`);
      if (rec.anti) detail.push(rec.anti);
      if (rec.actualShape) detail.push(`实际 ${rec.actualShape}${rec.hit === true ? " ✓" : rec.hit === false ? " ✗" : ""}`);
      td.title = detail.join(" · ");
    }
    tr.append(td);
  }
  elements.tableBody.querySelectorAll("tr.compact-gap td").forEach((cell) => {
    cell.colSpan = Number(cell.colSpan || 1) + 1;
  });
  injectDanHitMarks(archiveDocument);
}

/**
 * v186 列胜率：该列「已判定」格中判对的比例；未开奖 / 空格不进分母。
 * 只依赖 marks，不改判定、不改号码；统计列同样按 marks 算。
 */
function winRateForColumn(archiveDocument, columnIndex) {
  const marks = archiveDocument?.marks || [];
  let right = 0;
  let wrong = 0;
  for (const row of marks) {
    const mark = row?.[columnIndex];
    if (mark === "right") right += 1;
    else if (mark === "wrong") wrong += 1;
  }
  const total = right + wrong;
  if (!total) return null;
  return { right, total, pct: Math.round((right * 100) / total) };
}

/** 跨列表头（WPS 合并格等）按覆盖列聚合胜率；全部无判定时返回 null。 */
function winRateForHeaderCell(archiveDocument, startIndex, span) {
  let right = 0;
  let total = 0;
  for (let i = startIndex; i < startIndex + Math.max(1, span); i += 1) {
    const rate = winRateForColumn(archiveDocument, i);
    if (rate) {
      right += rate.right;
      total += rate.total;
    }
  }
  if (!total) return null;
  return { right, total, pct: Math.round((right * 100) / total) };
}

/** 在每个表头格右下角挂小字胜率；质合形态页（第36页）不显示。 */
function decorateColumnWinRates(headerRows, archiveDocument) {
  if (archiveDocument?.id === SHAPE_DOCUMENT_ID) return 0;
  let count = 0;
  for (const row of headerRows) {
    for (const th of row.children) {
      if (th.nodeType !== 1 || th.tagName !== "TH") continue;
      // 百十个页作者名格跨三列，下面「百/十/个」各自显示本列胜率，作者格不重复挂
      if (th.classList.contains("is-author-head")) continue;
      // v186 胜率小标：普通表头读 input.column-input；公式页（headerWrap=true，第71/72
      // S8-1F/S8-2F）表头是可换行的只读 div.column-head-wrap，也带 columnIndex。两者都读，
      // 否则公式页表头挂不上胜率小标（2026-12-22 曲扬指出第71/72页表头无百分比）。
      const input = th.querySelector("input.column-input");
      const wrap = th.querySelector("div.column-head-wrap");
      const raw = input?.dataset.columnIndex ?? wrap?.dataset.columnIndex ?? th.dataset.columnIndex;
      if (raw === undefined || raw === "") continue;
      const start = Number(raw);
      if (!Number.isFinite(start)) continue;
      const span = Number(th.colSpan) || 1;
      const rate = winRateForHeaderCell(archiveDocument, start, span);
      if (!rate) continue;
      const badge = document.createElement("span");
      badge.className = "column-winrate";
      badge.dataset.winrate = String(rate.pct);
      badge.textContent = `${rate.pct}%`;
      th.append(badge);
      count += 1;
    }
  }
  return count;
}

function renderTable(archiveDocument) {
  const statEntries = statisticsColumns(archiveDocument);
  const statIndexes = new Set(statEntries.map((item) => item.index));
  const split = isSplitPositionDocument(archiveDocument);
  const shapeGrouped = isShapeGroupedDocument(archiveDocument);
  let wps = isWpsLayoutDocument(archiveDocument);
  if (split || shapeGrouped || wps || isGroup3Document(archiveDocument)) {
    // 百十个页 / 质合页 / WPS 导入页 / 第27页：列宽交给各自的 CSS / colgroup，不套用通用列宽公式
    // 第27页 12 列 + 派生判定列要整页可见，不能套 1.3 放大系数撑出底部滑动条
    elements.dataTable.style.minWidth = "";
  } else {
    // 列宽整体放大 30%（用户要求表格更舒展）：先把每列基准宽度算出来，再统一乘系数
    const minWidth = archiveDocument.columns.reduce((sum, name, index) => {
      return sum + Math.max(56, String(name).length * 14 + 30) + (statIndexes.has(index) ? 40 : 0);
    }, 0) * COLUMN_WIDTH_SCALE;
    elements.dataTable.style.minWidth = `${Math.round(minWidth)}px`;
  }
  const marks = ensureMarks(archiveDocument);
  // v104 第 20 页：连错 ≥4 的列（表头「百/十/个」红字），随判定自动更新
  const streakRedColumns = streakLostColumns(archiveDocument, marks);
  elements.dataTable.classList.toggle("group3-page", isGroup3Document(archiveDocument));
  // S14 胆码作者页：统计项字号/换行独立适配，号码全部可见不拥挤（2026-12-15 用户定）
  elements.dataTable.classList.toggle("is-dan-author", isSsqDanDoc(archiveDocument));
  // v311：双色球页按 category / id 属性绑定（v130 铁律），统一启用
  // 「多数字单行溢出隐藏 + 悬停浮窗看全量」布局，不依赖页码。
  elements.dataTable.classList.toggle("is-ssq", isSsqImportDocument(archiveDocument));
  elements.dataTable.classList.toggle("is-split", split);
  elements.dataTable.classList.toggle("is-shape", shapeGrouped);
  // WPS 导入页走独立的第七段样式，不再吃第六段的「等宽列 / 统一行距」
  elements.dataTable.classList.toggle("is-wps", wps);
  syncWpsColGroup(archiveDocument);
  const importHeadered = isImportHeaderDocument(archiveDocument);
  elements.dataTable.classList.toggle("is-import", (importHeadered || archiveDocument.rolling) && !wps);
  // 列数 ≥20 的导入页（S6 29 列、S7 43 列等）用更紧凑的行距
  elements.dataTable.classList.toggle(
    "is-dense",
    Boolean(archiveDocument.rolling) && archiveDocument.columns.length >= 20,
  );
  const headerRows = [];
  // v100：分组/区起始列（WPS 页），表头与表体都在这些列左侧画加深竖线
  const groupStartCols = wps ? wpsGroupStartColumns(archiveDocument) : new Set();

  if (split) {
    // 两行表头：上行是作者名（合并 3 列），下行才是 百 / 十 / 个
    const authorCount = Math.max(
      0,
      (archiveDocument.columns.length - 1 - statEntries.length) / 3,
    );
    const groupRow = document.createElement("tr");
    groupRow.className = "is-author-row";
    const corner = document.createElement("th");
    corner.scope = "col";
    corner.rowSpan = 2;
    const cornerInput = document.createElement("input");
    cornerInput.className = "column-input";
    cornerInput.type = "text";
    cornerInput.value = archiveDocument.columns[0];
    cornerInput.maxLength = MAX_COLUMN_NAME_LENGTH;
    cornerInput.autocomplete = "off";
    cornerInput.spellcheck = false;
    cornerInput.dataset.columnIndex = "0";
    cornerInput.title = "点击可修改列名";
    corner.append(cornerInput);
    groupRow.append(corner);

    for (let group = 0; group < authorCount; group += 1) {
      const baseIndex = 1 + group * 3;
      const header = document.createElement("th");
      header.scope = "colgroup";
      header.colSpan = 3;
      header.className = "is-author-head";
      if (group % 2 === 1) {
        header.classList.add("is-group-alt");
      }
      const authorInput = document.createElement("input");
      authorInput.className = "column-input group-input";
      authorInput.type = "text";
      authorInput.value = authorBase(archiveDocument, baseIndex);
      authorInput.maxLength = MAX_COLUMN_NAME_LENGTH - 1;
      authorInput.autocomplete = "off";
      authorInput.spellcheck = false;
      authorInput.dataset.group = String(group);
      authorInput.dataset.columnIndex = String(baseIndex);
      authorInput.setAttribute(
        "aria-label",
        `第 ${group + 1} 位作者的名字，改一次三列同步改名`,
      );
      authorInput.title = "点击可改作者名；百 / 十 / 个 三列一起改名";
      header.append(authorInput);
      groupRow.append(header);
    }

    if (statEntries.length) {
      const statHead = document.createElement("th");
      statHead.scope = "colgroup";
      statHead.colSpan = 3;
      statHead.className = "is-statistics-head";
      statHead.textContent = "统计";
      groupRow.append(statHead);
    }

    const labelRow = document.createElement("tr");
    labelRow.className = "is-position-row";
    for (let group = 0; group < authorCount; group += 1) {
      archiveDocument.positionLabels.forEach((label, offset) => {
        const columnIndex = 1 + group * 3 + offset;
        const header = document.createElement("th");
        header.scope = "col";
        header.className = "is-position-head";
        header.dataset.group = String(group);
        header.dataset.position = label;
        header.dataset.columnIndex = String(columnIndex);
        header.textContent = label;
        if (group % 2 === 1) {
          header.classList.add("is-group-alt");
        }
        // v104：该列历史连错 ≥4 → 表头「百/十/个」红字（用户 2026-11-14 定案）
        if (streakRedColumns.has(columnIndex)) {
          header.classList.add("is-streak-lost");
          header.title = `${label} 位已有 4 个以上连错`;
        }
        labelRow.append(header);
      });
    }
    if (statEntries.length) {
      for (const label of archiveDocument.positionLabels) {
        const header = document.createElement("th");
        header.scope = "col";
        header.className = "is-position-head is-statistics-head";
        header.textContent = label;
        header.title = `${label}位汇总：这一位 10 格填满后，按数字出现次数排序留 1–2 个`;
        labelRow.append(header);
      }
    }
    headerRows.push(groupRow, labelRow);
  } else if (shapeGrouped) {
    // WPS 质合表：上行 15 个两字组名各跨两列，下行才是 30 个状态格
    headerRows.push(...buildShapeHeaderRows(archiveDocument, statIndexes));
  } else if (wps) {
    // S 系列：表头合并格、行高、列宽全部照 WPS 原件（build_s_layouts.py 量化）
    const wpsRows = buildWpsHeaderRows(archiveDocument, groupStartCols);
    if (wpsRows.length) {
      headerRows.push(...wpsRows);
    } else {
      wps = false; // 布局异常：整页退回通用渲染，避免表头与表体走两套规则
      elements.dataTable.classList.remove("is-wps");
      syncWpsColGroup({ ...archiveDocument, layout: null });
      headerRows.push(...buildPlainHeaderRow(archiveDocument, statIndexes));
    }
  } else if (importHeadered) {
    // S 系列导入页：上行组名（WPS 合并单元格），下行才是可编辑列名；
    // 组名行覆盖列数与子列数不符时退回通用单行表头
    const importRows = buildImportHeaderRows(archiveDocument);
    if (importRows.length) {
      headerRows.push(...importRows);
    } else {
      elements.dataTable.classList.remove("is-import");
      headerRows.push(...buildPlainHeaderRow(archiveDocument, statIndexes));
    }
  } else {
    headerRows.push(...buildPlainHeaderRow(archiveDocument, statIndexes));
  }
  // v186：表头胜率小标。必须放在 replaceChildren 之前，挂到实际渲染的 th 上；
  // 形态页（第36页）由 decorate 内部跳过，未开奖列不挂（无分母）。
  decorateColumnWinRates(headerRows, archiveDocument);
  elements.tableHead.replaceChildren(...headerRows);
  // 用户定案（2026-11-29）：作者名按连错段数上色（1 段黄 / 2 段红 / 3 段清退），
  // 「陈华」恒红优先。统一在表头落地后处理，覆盖普通表头 / 导入页表头 / 分列作者行。
  elements.tableHead.querySelectorAll(".column-input").forEach((input) => {
    const level = authorLevel(archiveDocument.id, input.value);
    input.classList.toggle("is-chenhua-author", level === "chenhua" || level === "red");
    input.classList.toggle("is-author-streak-yellow", level === "yellow");
    input.classList.toggle("is-author-retired", isAuthorRetired(archiveDocument.id, input.value));
  });
  // v289：第 36 页「50大底」表头挂一键复制按钮
  if (archiveDocument.id === BOTTOM50_DOC_ID
    && archiveDocument.columns.includes(BOTTOM50_COLUMN)) {
    const ci = archiveDocument.columns.indexOf(BOTTOM50_COLUMN);
    const headInput = elements.tableHead.querySelector(
      `.column-input[data-column-index="${ci}"]`,
    );
    if (headInput?.parentElement && !headInput.parentElement.querySelector(".bottom50-copy-head")) {
      headInput.parentElement.append(buildBottom50CopyButton({ columnIndex: ci }));
    }
  }
  elements.tableBody.replaceChildren();

  const visible = visibleRowIndexes(archiveDocument);
  let hiddenCount = 0;
  let hiddenRun = 0;

  for (let rowIndex = 0; rowIndex < archiveDocument.rows.length; rowIndex += 1) {
    if (visible && !visible.has(rowIndex)) {
      hiddenRun += 1;
      hiddenCount += 1;
      continue;
    }
    if (hiddenRun) {
      elements.tableBody.append(buildGapRow(archiveDocument.columns.length, hiddenRun));
      hiddenRun = 0;
    }

    const row = archiveDocument.rows[rowIndex];
    const statisticsByIndex = new Map();
    for (const entry of statEntries) {
      const statistics = computeRowStatistics(row, archiveDocument, entry.index);
      statisticsByIndex.set(entry.index, statistics);
      row[entry.index] = statistics.text;
    }
    const tableRow = document.createElement("tr");
    tableRow.dataset.rowIndex = String(rowIndex);
    if (wps) {
      tableRow.classList.add("is-wps-body-row");
      tableRow.style.height = `${Number(archiveDocument.layout.bodyHeightPx) || 38}px`;
    }
    const isVisibleRow = visible ? (index) => visible.has(index) : null;

    for (let columnIndex = 0; columnIndex < archiveDocument.columns.length; columnIndex += 1) {
      let colSpan = 1;
      let rowSpan = 1;
      if (wps) {
        const span = wpsCellSpan(archiveDocument, rowIndex, columnIndex, isVisibleRow);
        if (span.skip) {
          continue; // 该列被原表的合并格覆盖
        }
        colSpan = span.colSpan;
        rowSpan = span.rowSpan;
      }
      const cell = document.createElement(columnIndex === 0 ? "th" : "td");
      if (columnIndex === 0) {
        cell.scope = "row";
      }
      if (groupStartCols.has(columnIndex)) {
        cell.classList.add("is-group-start");     // v100：组/区起始列，竖线加深
      }
      if (colSpan > 1) {
        cell.colSpan = colSpan;
        cell.classList.add("is-wps-merged");
      }
      if (rowSpan > 1) {
        cell.rowSpan = rowSpan;
        cell.classList.add("is-wps-rowspan");
      }
      const value = row[columnIndex] ?? "";
      const input = document.createElement("input");
      input.className = "cell-input";
      input.type = "text";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.value = value;
      if (archiveDocument.id === BOTTOM50_DOC_ID
        && columnIndex === archiveDocument.columns.indexOf(BOTTOM50_COLUMN)
        && String(value ?? "").trim()) {
        input.title = `第 ${row[0]} 期 50大底：${value}`;
      }
      // 空单元格不再显示「录入」这样的浅色占位字，避免整张表被灰字铺满
      input.placeholder = columnIndex === 0 ? "编号" : "";
      input.setAttribute("aria-label", `第 ${rowIndex + 1} 行，${archiveDocument.columns[columnIndex]}`);
      input.dataset.rowIndex = String(rowIndex);
      input.dataset.columnIndex = String(columnIndex);
      const info = positionInfo(archiveDocument, columnIndex);
      if (info) {
        input.dataset.position = info.label;
        input.placeholder = info.label;
        if (info.group % 2 === 1) {
          cell.classList.add("is-group-alt");
        }
        cell.classList.add("is-position-cell");
        cell.dataset.group = String(info.group);
      }
      if (statIndexes.has(columnIndex)) {
        const statistics = statisticsByIndex.get(columnIndex) || { text: "", detail: "", verdict: "" };
        const manual = marks[rowIndex][columnIndex] ?? "";
        const effective = manual || statistics.verdict;
        input.value = statistics.text;
        input.readOnly = true;
        input.placeholder = "";
        input.title = statistics.detail;
        cell.classList.add("is-statistics");
        cell.classList.toggle("is-tip-cell", isDenseMultiNumberCell(statistics.text));
        // S14 胆码统计格：只对中奖胆码绿字，不打整格 ✓/✕（2026-12-15 用户定）
        const danStatNoMark = isSsqDanDoc(archiveDocument);
        if (!danStatNoMark) {
          cell.classList.toggle("is-mark-right", effective === MARK_RIGHT);
          cell.classList.toggle("is-mark-wrong", effective === MARK_WRONG);
        }
        cell.append(input);
        // 统计项中奖码逐码绿字（2026-12-16 用户定，全站双色球+3D 通用）：
        // 只绿命中开奖结果的那个码，不整组绿。3D 按 drawRecords，双色球按红球。
        if (statistics.text) {
          const issueTail = String(row[0] ?? "").replace(/\D/g, "").slice(-3);
          const statEntry = statEntries.find((item) => item.index === columnIndex) || null;
          const statDraw = isSsqImportDocument(archiveDocument)
            ? ssqDrawsByTail.get(issueTail)
            : drawRecords.get(issueTail);
          const statOverlay = buildStatHitOverlay(statistics.text, archiveDocument, statDraw, statEntry);
          if (statOverlay) {
            appendGreenOverlay(cell, input, statOverlay);
          }
        }
        // 统计项也能点对错：默认跟随自动判定，点一下改为手动，再点回到自动
        // S14 胆码统计格除外：绿字即判定，不再显示对错按钮
        if (statistics.text && !danStatNoMark) {
          cell.append(buildMarkButton({
            rowIndex,
            columnIndex,
            columnName: archiveDocument.columns[columnIndex],
            state: effective,
            manual,
            auto: statistics.verdict,
          }));
        }
        tableRow.append(cell);
        continue;
      }
      cell.append(input);
      cell.classList.toggle("is-tip-cell", isDenseMultiNumberCell(value));

      // 双色球胆码预测页 + 多码杀号页：逐球标绿（2026-12-26 曲扬定，规则同 3D：
      // 同色系翠绿加粗、纯字色无框；只绿命中开奖结果的号码，按每行真实期号查开奖号）。
      // 汇总展示列（当期红球/蓝球、命中/判定、错杀、补位来源、口径备注）不是预测码，不叠绿。
      const ssqScope = ssqGreenScope(archiveDocument, columnIndex);
      if (ssqScope && !isRetiredColumn(archiveDocument, columnIndex) && value) {
        const issueTail = String(row[0] ?? "").replace(/\D/g, "").slice(-3);
        const tailKey = String(Number(issueTail));
        const drawnList = ssqScope === "blue"
          ? (() => { const blue = ssqBlueByTail.get(issueTail) || ssqBlueByTail.get(tailKey); return blue ? [blue] : null; })()
          : (ssqDrawsByTail.get(issueTail) || ssqDrawsByTail.get(tailKey) || null);
        const ssqOverlay = buildSsqHitOverlay(value, drawnList);
        if (ssqOverlay) {
          appendGreenOverlay(cell, input, ssqOverlay);
        }
      }

      // S1 开奖号：叠一层只读球号，逐个把与前 5 期重复的红球标红。
      // 聚焦时 CSS 隐藏覆盖层，露出的仍是同一个 input，编辑/存储路径完全不变。
      if (isSsqS1Document(archiveDocument)
        && columnIndex === (archiveDocument.ssqImport.openColumn ?? 1)) {
        const overlay = buildSsqBallOverlay(value, ssqRepeatedBalls(archiveDocument, rowIndex));
        if (overlay) {
          cell.classList.add("has-ssq-open");
          cell.append(overlay);
        }
      }

      // 第 1—8 页、第 31—35 页：作者推荐号按当期开奖号百/十/个逐位标绿。
      // 三位码逐位对标；四位及以上按数字命中。陈华列保留独胆两位特殊口径。
      // 每行的开奖号按编号（期号尾三位）对齐；未开奖的行/空值不叠覆盖层。
      if (RECOMMEND_HIGHLIGHT_DOCS.has(archiveDocument.id)
        && columnIndex > 0
        && !isStatisticsColumn(archiveDocument, columnIndex)
        && !isRetiredColumn(archiveDocument, columnIndex)) {
        const isChenhuaCell = archiveDocument.id === CHENHUA_DOC_ID
          && archiveDocument.columns[columnIndex] === CHENHUA_COLUMN;
        const issueTailValue = String(row[0] ?? "").replace(/\D/g, "").slice(-3);
        const draw = drawRecords.get(issueTailValue);
        const overlay = isChenhuaCell
          ? buildChenhuaOverlay(value, chenhuaDigitHits(archiveDocument, issueTailValue, value, draw))
          : buildGreenOverlay(value, draw, "danz");
        if (overlay) {
          cell.classList.add("has-chenhua-hit");
          cell.append(overlay);
        }
      } else if (!isSsqImportDocument(archiveDocument)
        && columnIndex > 0
        && !isStatisticsColumn(archiveDocument, columnIndex)
        && !isRetiredColumn(archiveDocument, columnIndex)) {
        // 2026-12-26 全站补全：其余 3D 页作者格按各列判定口径逐码标绿（不重叠原 13 页）
        const kind = greenKindForColumn(archiveDocument, columnIndex);
        if (kind) {
          const issueTailValue = String(row[0] ?? "").replace(/\D/g, "").slice(-3);
          const draw = drawRecords.get(issueTailValue);
          const overlay = buildGreenOverlay(value, draw, kind);
          if (overlay) {
            cell.classList.add("has-chenhua-hit");
            cell.append(overlay);
          }
        }
      }

      // 第36页「50大底」：单行 input 装 64 组组选全文，不叠逐字符覆盖层（会撑破行高）；
      // 命中当期开奖组选（与 judgePrediction pick-bottom50 同源）时整格同色系翠绿加粗。
      if (archiveDocument.id === BOTTOM50_DOC_ID
        && columnIndex === archiveDocument.columns.indexOf(BOTTOM50_COLUMN)
        && value.trim()) {
        const issueTail = String(row[0] ?? "").replace(/\D/g, "").slice(-3);
        const bottom50Draw = drawRecords.get(issueTail);
        if (bottom50Draw && judgePrediction(value, bottom50Draw, "pick-bottom50") === MARK_RIGHT) {
          input.classList.add("is-bottom50-hit");
        }
      }

      if (columnIndex > 0) {
        const state = marks[rowIndex][columnIndex] ?? "";
        cell.classList.toggle("is-mark-right", state === MARK_RIGHT);
        cell.classList.toggle("is-mark-wrong", state === MARK_WRONG);
        cell.append(buildMarkButton({
          rowIndex,
          columnIndex,
          columnName: archiveDocument.columns[columnIndex],
          state,
          manual: state,
        }));
      }
      // v289：第 36 页 50大底列逐格一键复制（64 组号码一次带走）
      if (archiveDocument.id === BOTTOM50_DOC_ID
        && columnIndex === archiveDocument.columns.indexOf(BOTTOM50_COLUMN)
        && String(value ?? "").trim()) {
        cell.append(buildBottom50CopyButton({ rowIndex, columnIndex, value }));
      }

      tableRow.append(cell);
    }
    elements.tableBody.append(tableRow);
  }

  if (hiddenRun) {
    elements.tableBody.append(buildGapRow(archiveDocument.columns.length, hiddenRun));
  }
  injectGroup3Column(archiveDocument);
  applySplitColumnSizing(archiveDocument, statEntries.length);
  return hiddenCount;
}

// 百十个分列页：按可见宽度算出每列可用宽度，再定字号与标记按钮大小，
// 让 31 列的整表刚好铺满容器、不出现左右滑动。
function applySplitColumnSizing(archiveDocument, statisticsCount = 0) {
  const table = elements.dataTable;
  if (!isSplitPositionDocument(archiveDocument)) {
    table.style.removeProperty("--split-font");
    table.style.removeProperty("--split-mark");
    return;
  }
  const dataColumns = Math.max(
    1,
    archiveDocument.columns.length - 1 - statisticsCount,
  );
  const containerWidth = elements.tableScroll.clientWidth || window.innerWidth || 960;
  // 首列（编号）固定 40px，其余列平分剩余宽度
  const perColumn = Math.max(16, (containerWidth - 40) / dataColumns);
  const font = perColumn >= 46
    ? 12.5
    : perColumn >= 40
      ? 11.5
      : perColumn >= 34
        ? 10.5
        : perColumn >= 28
          ? 9.5
          : 9;
  const mark = perColumn >= 36 ? 12 : perColumn >= 26 ? 10 : 9;
  // 列特别窄时对错徽标缩到角落、不再挤占数字宽度（对错状态靠底色 + 浮窗兜底）
  table.classList.toggle("is-tight", perColumn < 26);
  table.style.setProperty("--split-font", `${font}px`);
  table.style.setProperty("--split-mark", `${mark}px`);
}

function updateCompactControls(archiveDocument, hiddenCount) {
  elements.compactToggle.textContent = tempExpanded
    ? "已临时展开"
    : compactMode
      ? `最新 ${COMPACT_VISIBLE_ROWS} 行`
      : "显示全部";
  elements.compactToggle.title = tempExpanded
    ? "本次临时显示全部行（点折叠条或搜索跳转触发）；用数据行下方的浮窗收起，刷新后自动恢复 25 行"
    : compactMode
      ? `每页最多显示最新 ${COMPACT_VISIBLE_ROWS} 行，空白行自动折叠（数据产生后逐行展开）；点击显示全部行`
      : "当前显示全部行；点击恢复每页最多 25 行视图";
  elements.compactToggle.setAttribute("aria-pressed", String(compactMode));
  elements.compactNote.textContent = compactMode && hiddenCount > 0
    ? `已折叠 ${hiddenCount} 行（每页最多 ${COMPACT_VISIBLE_ROWS} 行，尾部为最新）`
    : "编号会在本页独立延续";
}

function persistCompactMode() {
  try {
    window.localStorage.setItem(COMPACT_MODE_KEY, compactMode ? "compact" : "full");
  } catch (error) {
    // 忽略：仅影响下次打开的默认显示方式
  }
}

// v129：按「用户保存的 25 行偏好」算收起后会折叠多少行（临时展开状态不影响结果）
function pendingCollapseCount(archiveDocument) {
  const visible = visibleRowIndexes(archiveDocument, { force: true });
  if (!visible) {
    return 0;
  }
  return Math.max(0, archiveDocument.rows.length - visible.size);
}

// v129 折叠操作浮窗：手动展开后出现在数据行下方，点一次手动收起；
// 没有临时展开、或收起后没有行可折时整枚隐藏
function syncCollapseBar(archiveDocument) {
  const bar = elements.floatCollapse;
  if (!bar) {
    return;
  }
  const pending = tempExpanded && compactMode ? pendingCollapseCount(archiveDocument) : 0;
  if (pending > 0) {
    bar.hidden = false;
    bar.textContent = `收起折叠 · 恢复最新 ${COMPACT_VISIBLE_ROWS} 行（将折叠 ${pending} 行）`;
    bar.title = "手动收起本次展开的行，回到每页最多 25 行的日常视图";
  } else {
    bar.hidden = true;
  }
}

function loadCompactMode() {
  try {
    return window.localStorage.getItem(COMPACT_MODE_KEY) !== "full";
  } catch (error) {
    return true;
  }
}

// v126 浮窗翻页器：首/末页整枚隐藏；title 带上前后页名，点之前就知道会去哪
function syncFloatPager() {
  const prev = elements.floatPrevPage;
  const next = elements.floatNextPage;
  if (!prev && !next) {
    return;
  }
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < documents.length - 1;
  if (prev) {
    prev.hidden = !hasPrev;
    prev.disabled = !hasPrev;
    if (hasPrev) {
      const name = documents[currentIndex - 1].title;
      prev.title = `上一页：${name}（←）`;
      prev.setAttribute("aria-label", `上一页：${name}`);
    }
  }
  if (next) {
    next.hidden = !hasNext;
    next.disabled = !hasNext;
    if (hasNext) {
      const name = documents[currentIndex + 1].title;
      next.title = `下一页：${name}（→）`;
      next.setAttribute("aria-label", `下一页：${name}`);
    }
  }
  // v128 常显页码徽标：固定底部居中，任何屏宽都可见
  const badge = elements.floatPageBadge;
  if (badge) {
    badge.textContent = `${currentIndex + 1} / ${documents.length}`;
    const name = documents[currentIndex] ? documents[currentIndex].title : "";
    badge.title = name ? `当前第 ${currentIndex + 1} 页：${name}` : `当前第 ${currentIndex + 1} 页`;
  }
}

function renderCurrentDocument(highlightRowIndex = null) {
  if (!documents.length) {
    return;
  }
  syncDrawMode();
  applyShapeMarks(drawRecords);
  const archiveDocument = documents[currentIndex];
  // v129：换页即收起临时展开（每页的折叠状态独立），刷新后同样回到日常 25 行
  if (renderedDocumentId !== archiveDocument.id) {
    tempExpanded = false;
    renderedDocumentId = archiveDocument.id;
  }
  elements.currentCategory.textContent = archiveDocument.category;
  elements.currentDocument.textContent = archiveDocument.title;
  elements.pageTitle.textContent = archiveDocument.title;
  elements.pageMeta.textContent = `${archiveDocument.rows.length} 行 · ${Math.max(0, archiveDocument.columns.length - 1)} 个录入字段`;
  elements.tableTitle.textContent = `${archiveDocument.title} · 表格内容`;
  elements.rowCount.textContent = `${archiveDocument.rows.length} 行`;
  elements.tableHint.textContent = `最新 ${MAX_ROWS_PER_DOCUMENT} 行 · 点击编辑`;
  elements.pageInput.value = String(currentIndex + 1);
  elements.pageInput.max = String(documents.length);
  elements.pageTotal.textContent = String(documents.length);
  elements.previousPage.disabled = currentIndex === 0;
  elements.nextPage.disabled = currentIndex === documents.length - 1;
  // v65：表格右上方翻页按钮与底部翻页条同步
  if (elements.tablePagerPosition) {
    elements.tablePagerPosition.textContent = `${currentIndex + 1} / ${documents.length}`;
  }
  if (elements.tablePrevPage) {
    elements.tablePrevPage.disabled = currentIndex === 0;
  }
  if (elements.tableNextPage) {
    elements.tableNextPage.disabled = currentIndex === documents.length - 1;
  }
  syncFloatPager();

  let hiddenCount = renderTable(archiveDocument);
  renderDirectory();

  if (highlightRowIndex !== null) {
    let row = elements.tableBody.querySelector(`[data-row-index="${highlightRowIndex}"]`);
    if (!row && compactMode && !tempExpanded) {
      // 搜索跳转 / 新增行落在折叠区时临时展开，不改用户保存的显示偏好，
      // 否则一次跳转就会把「日常 25 行」永久关掉。收起走折叠浮窗。
      tempExpanded = true;
      hiddenCount = renderTable(archiveDocument);
      row = elements.tableBody.querySelector(`[data-row-index="${highlightRowIndex}"]`);
    }
    if (row) {
      row.classList.add("is-highlighted");
      window.setTimeout(() => row.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" }), 40);
    }
  }

  updateCompactControls(archiveDocument, hiddenCount);
  syncCollapseBar(archiveDocument);
}

// ===== 单元格浮窗：表格压窄看不全时，把完整内容浮在当前格上方显示 =====
// 触发：① 任何页、任何格（含表头列名/组名）只要文字被列宽截断就浮窗；
//       ② 31 列分列页列极窄、几乎全截断，一律浮窗。
// 检测不用 scrollWidth 单打一（input 在部分浏览器不报溢出量），再用字宽实测兜底。
let cellTipTimer = 0;
let cellTipMeasure;
// 浮窗开着时先摘掉原生 title，避免 1 秒后浏览器再弹一个气泡叠上来
let cellTipTitleHost = null;
let cellTipTitleBackup = "";

function hideCellTip() {
  const tip = elements.cellTip;
  if (cellTipTitleHost) {
    cellTipTitleHost.title = cellTipTitleBackup;
    cellTipTitleHost = null;
    cellTipTitleBackup = "";
  }
  if (!tip || tip.hidden) {
    return;
  }
  window.clearTimeout(cellTipTimer);
  tip.hidden = true;
  tip.setAttribute("aria-hidden", "true");
}

function suppressNativeTitle(host) {
  if (!host || typeof host.title !== "string" || !host.title) {
    return;
  }
  if (cellTipTitleHost && cellTipTitleHost !== host) {
    cellTipTitleHost.title = cellTipTitleBackup;
  }
  cellTipTitleHost = host;
  cellTipTitleBackup = host.title;
  host.title = "";
}

/** 字宽实测用的离屏画布：首次用到才建，避免模块加载时就碰 DOM。 */
function tipMeasureContext() {
  if (cellTipMeasure === undefined) {
    const canvas = typeof document === "undefined" ? null : document.createElement("canvas");
    cellTipMeasure = canvas && typeof canvas.getContext === "function"
      ? canvas.getContext("2d")
      : null;
  }
  return cellTipMeasure;
}

/** 文字比格子宽 → 这格被压窄了，需要浮窗兜底给完整内容。 */
function textClipped(element) {
  if (!element) {
    return false;
  }
  const text = element.tagName === "INPUT"
    ? String(element.value || "")
    : String(element.textContent || "");
  if (!text.trim()) {
    return false;
  }
  if (element.scrollWidth > element.clientWidth + 1) {
    return true;
  }
  const measure = tipMeasureContext();
  if (!measure) {
    return false;
  }
  const style = window.getComputedStyle(element);
  const available = element.clientWidth
    - (parseFloat(style.paddingLeft) || 0)
    - (parseFloat(style.paddingRight) || 0);
  if (available <= 0) {
    return false;
  }
  measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const spacing = parseFloat(style.letterSpacing);
  const width = measure.measureText(text).width
    + (Number.isFinite(spacing) ? spacing * Math.max(0, text.length - 1) : 0);
  return width > available + 1;
}

/** 表头列名所属的合并组名（S 系列两行表头用，单行表头返回空串）。 */
function headerGroupOf(archiveDocument, columnIndex) {
  const groups = archiveDocument?.header;
  if (!Array.isArray(groups) || !groups.length) {
    return "";
  }
  let cursor = 0;
  for (const group of groups) {
    const span = Math.max(1, Number(group?.span) || 1);
    if (columnIndex < cursor + span) {
      return String(group?.text ?? "").trim();
    }
    cursor += span;
  }
  return "";
}

/** v313：把格内绿码覆盖层原样转成浮窗富文本（命中号亮绿、字号不变），
    让隐藏型多数字格在浮窗里同样能看到是哪个号码命中。 */
function cellTipRichValue(cell) {
  const overlay = cell.querySelector(".chenhua-hit-overlay");
  if (!overlay || !overlay.childNodes.length) {
    return null;
  }
  const frag = document.createDocumentFragment();
  for (const node of overlay.childNodes) {
    if (node.nodeType === Node.ELEMENT_NODE && node.classList.contains("chenhua-hit-digit")) {
      const span = document.createElement("span");
      span.textContent = node.textContent;
      if (node.classList.contains("is-hit")) {
        span.className = "tip-hit-digit";
      }
      frag.append(span);
    } else {
      frag.append(document.createTextNode(node.textContent));
    }
  }
  return frag;
}

/** 一格该浮出什么：表头给完整列名，数据格给「行标识 · 列名」+ 完整值。 */
function cellTipPayload(cell) {
  const archiveDocument = documents[currentIndex];
  const cellInput = cell.querySelector(".cell-input");
  if (cellInput) {
    const value = cellInput.value.trim();
    if (!value) {
      return null;
    }
    const columnIndex = Number(cellInput.dataset.columnIndex);
    const columnName = String(archiveDocument?.columns?.[columnIndex] ?? "").trim();
    const rowName = String(archiveDocument?.columns?.[0] ?? "").trim();
    const rowValue = cellInput.closest("tr")?.querySelector(".cell-input")?.value?.trim() ?? "";
    const head = columnIndex > 0 && rowValue && rowName ? `${rowName} ${rowValue}` : "";
    // 统计列把明细（组成来源）一并浮出，别让 title 里的口径被藏住
    const detail = String(cellInput.title || "").trim();
    const hasDetail = detail && detail !== value;
    return {
      label: [head, columnName].filter(Boolean).join(" · ") || "单元格",
      value: hasDetail ? `${value}\n${detail}` : value,
      clipped: textClipped(cellInput) || cell.classList.contains("is-tip-cell"),
      richValue: hasDetail ? null : cellTipRichValue(cell),
      host: cellInput,
    };
  }
  const columnInput = cell.querySelector(".column-input");
  if (columnInput) {
    const columnIndex = Number(columnInput.dataset.columnIndex);
    const group = headerGroupOf(archiveDocument, columnIndex);
    const label = Number.isFinite(columnIndex)
      ? [group, `第 ${columnIndex + 1} 列`].filter(Boolean).join(" · ")
      : "列名";
    return {
      label,
      value: columnInput.value.trim() || "（空列名）",
      clipped: textClipped(columnInput),
      host: columnInput,
    };
  }
  const text = String(cell.textContent || "").trim();
  if (!text) {
    return null;
  }
  return {
    label: cell.classList.contains("is-import-group-head") || cell.classList.contains("is-shape-group-head")
      ? "表头分组"
      : "表头",
    value: text,
    clipped: textClipped(cell),
    host: cell,
  };
}

function showCellTip(cell) {
  const tip = elements.cellTip;
  if (!tip || !cell) {
    return;
  }
  const payload = cellTipPayload(cell);
  if (!payload) {
    return;
  }
  const archiveDocument = documents[currentIndex];
  const split = archiveDocument ? isSplitPositionDocument(archiveDocument) : false;
  if (!payload.clipped && !split) {
    return;                 // 没被压窄就不用浮窗，免得正常表格到处冒泡
  }
  suppressNativeTitle(payload.host);
  elements.cellTipLabel.textContent = payload.label;
  if (payload.richValue) {
    elements.cellTipValue.replaceChildren(payload.richValue);
  } else {
    elements.cellTipValue.textContent = payload.value;
  }
  tip.hidden = false;
  tip.setAttribute("aria-hidden", "false");
  const rect = cell.getBoundingClientRect();
  const tipRect = tip.getBoundingClientRect();
  const margin = 6;
  const left = Math.min(
    Math.max(margin, rect.left + rect.width / 2 - tipRect.width / 2),
    Math.max(margin, window.innerWidth - tipRect.width - margin),
  );
  let top = rect.top - tipRect.height - 6;
  if (top < margin) {
    top = Math.min(rect.bottom + 6, Math.max(margin, window.innerHeight - tipRect.height - margin));
  }
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

function scheduleCellTip(cell) {
  window.clearTimeout(cellTipTimer);
  cellTipTimer = window.setTimeout(() => showCellTip(cell), 90);
}

function normalizeText(value) {
  return String(value).normalize("NFKC").toLocaleLowerCase();
}

function findSearchResults(query) {
  const needle = normalizeText(query);
  const results = [];

  for (const [documentIndex, document] of documents.entries()) {
    if (
      normalizeText(document.title).includes(needle)
      || normalizeText(document.category).includes(needle)
    ) {
      results.push({
        documentIndex,
        rowIndex: null,
        detail: `${document.category} · 文档名称`,
      });
    }

    if (document.columns.some((column) => normalizeText(column).includes(needle))) {
      results.push({
        documentIndex,
        rowIndex: null,
        detail: `${document.category} · 表头字段`,
      });
    }

    for (const [rowIndex, row] of document.rows.entries()) {
      const matchingColumn = row.findIndex((cell) => normalizeText(cell).includes(needle));
      if (matchingColumn !== -1) {
        results.push({
          documentIndex,
          rowIndex,
          detail: `${document.category} · ${document.columns[matchingColumn] || "编号"} ${row[matchingColumn] || "空白"}`,
        });
      }
    }
  }
  return results;
}

function renderSearchResults(query) {
  const results = findSearchResults(query);
  const visibleResults = results.slice(0, MAX_SEARCH_RESULTS);
  elements.searchResults.replaceChildren();
  elements.searchPanel.hidden = false;
  elements.documentPage.hidden = true;
  elements.searchCount.textContent = results.length > MAX_SEARCH_RESULTS
    ? `显示前 ${MAX_SEARCH_RESULTS} 条 · 共 ${results.length} 条`
    : `${results.length} 条结果`;

  if (!visibleResults.length) {
    const empty = document.createElement("div");
    empty.className = "empty-results";
    empty.textContent = "没有找到匹配内容，试试文档名、编号或表格字段。";
    elements.searchResults.append(empty);
    return;
  }

  for (const result of visibleResults) {
    const archiveDocument = documents[result.documentIndex];
    const button = document.createElement("button");
    button.type = "button";
    button.className = "search-result";
    button.dataset.documentIndex = String(result.documentIndex);
    if (result.rowIndex !== null) {
      button.dataset.rowIndex = String(result.rowIndex);
    }

    const copy = document.createElement("span");
    copy.className = "result-copy";
    const title = document.createElement("strong");
    title.textContent = archiveDocument.title;
    const detail = document.createElement("span");
    detail.textContent = result.detail;
    copy.append(title, detail);

    const page = document.createElement("span");
    page.className = "result-page";
    page.textContent = `第 ${result.documentIndex + 1} 页`;
    button.append(copy, page);
    elements.searchResults.append(button);
  }
}

function openDocument(index, rowIndex = null, options = {}) {
  if (!Number.isInteger(index) || index < 0 || index >= documents.length) {
    return;
  }
  // v82：目录项 / 翻页按钮点击后页面保持在主表格，并恢复原滚动位置；
  // 搜索结果跳转（rowIndex 非空）保留自身的居中定位逻辑。
  const previousScrollY = window.scrollY;
  currentIndex = index;
  saveLastPageId(documents[index].id);   // v99：记住页面位置，刷新后停留原页
  elements.globalSearch.value = "";
  elements.searchPanel.hidden = true;
  elements.documentPage.hidden = false;
  renderCurrentDocument(rowIndex);
  if (options.fromDirectory) {
    // v83：目录浮窗里选页——收起浮窗，滚动定位到表格内容区，直接可编辑
    setSidebarCollapsed(true);
    window.scrollTo(0, 0);
    const tableCard = document.querySelector(".table-card");
    if (tableCard) {
      tableCard.scrollIntoView({ block: "start" });
    }
    return;
  }
  if (rowIndex === null) {
    window.scrollTo(0, previousScrollY);
  }
}

function serializeCurrentState() {
  return JSON.stringify(backupPayload(documents));
}

function exportBackup() {
  const blob = new Blob([serializeCurrentState()], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `表格随身查-备份-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("备份已下载。可在另一台设备上选择“导入”恢复录入内容。");
}

async function applyImportedDocuments(importedDocuments, successMessage) {
  synchronizeRowNumbers(importedDocuments, sharedStartingNumber(importedDocuments));
  // v168：导入备份是显式用户动作，导入的内容全部视为手工录入。重建账本，
  // 否则下次启动对账会把导入的、云端为空的格子当残留清掉（备份恢复失效）。
  const importLedger = migrateManualLedger(importedDocuments, originalDocuments);
  importLedger.migrated = true;
  saveManualLedger(importLedger);
  const saved = await persistDocumentsNow(importedDocuments);
  documents = importedDocuments;
  currentIndex = Math.min(currentIndex, documents.length - 1);
  saveLastPageId(documents[currentIndex].id);   // v99：导入后页面位置同步记账
  dirty = false;
  if (!saved) {
    showToast("导入内容未能写入本机存储，请立即导出备份后重试。");
  }
  renderDirectory();
  updateSaveStatus();
  renderCurrentDocument();
  elements.searchPanel.hidden = true;
  elements.documentPage.hidden = false;
  if (saved) {
    setBanner("");
    showToast(successMessage);
  }
}

async function importBackup(file) {
  let payload;
  try {
    payload = JSON.parse(await file.text());
  } catch (error) {
    throw new Error(`无法解析备份文件：${error.message}`);
  }

  const { documents: importedDocuments } = validateBackup(payload, originalDocuments);
  if (dirty && !window.confirm("导入备份将替换当前未保存的更改，确定继续吗？")) {
    return;
  }

  await applyImportedDocuments(importedDocuments, "备份已导入并保存在当前浏览器。");
}

function validateArchive(sourceDocuments) {
  if (!Array.isArray(sourceDocuments) || sourceDocuments.length === 0) {
    throw new Error("归档索引为空。");
  }
  const ids = new Set();
  for (const document of sourceDocuments) {
    if (
      !document
      || typeof document.id !== "string"
      || ids.has(document.id)
      || typeof document.title !== "string"
      || typeof document.category !== "string"
      || !Array.isArray(document.columns)
      || document.columns.length === 0
      || !Array.isArray(document.rows)
      || !validateRows(document.rows, document)
    ) {
      throw new Error("归档索引包含无效或重复的文档数据。");
    }
    ids.add(document.id);
  }
}

/** 线上静态资源必须带 sharecode（缺了返回 403），所有数据 fetch 统一在此追加。 */
function dataFetchUrl(url) {
  try {
    const sharecode = new URLSearchParams(window.location.search).get("sharecode");
    if (!sharecode) {
      return url;
    }
    return `${url}&sharecode=${encodeURIComponent(sharecode)}`;
  } catch (error) {
    return url;
  }
}

/**
 * 云端快照：维护端每轮流水线把 documents / draws / status 推进 live_snapshot 表，
 * 网页端优先读库、读不到再退回静态文件。因此「新开奖、新判定」不再需要发版，
 * 也不依赖任何人在会话里点部署 —— 这是 2026-11-13 定的免发版数据通道。
 */
const CLOUD_DB_REST = "/.cloud/database/rest";
const SNAPSHOT_TABLE = "live_snapshot";
const cloudSnapshotCache = new Map(); // name -> { at, row, pending }
const SNAPSHOT_TTL_MS = 60 * 1000;

/* ---------------------------------------------------------------------------
 * 服务器时钟（v110）
 * 本机时钟/时区不准时，页面上所有"几分钟前"都会骗人：设备快一小时，用户就会
 * 一直觉得数据落后一小时。这里用「云库写入时刻 + 单调计时器」推算服务器当前
 * 时间，与时区无关（performance.now 不受系统时间修改影响），偏差才可信。
 * ------------------------------------------------------------------------- */
const SERVER_CLOCK = { base: 0, perf: 0 };
const BEIJING_TIME_FMT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hour12: false,
});

function perfNow() {
  return (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
}

function noteServerTime(iso) {
  const at = Date.parse(String(iso || ""));
  if (!Number.isFinite(at) || at <= 0) {
    return;
  }
  if (at >= SERVER_CLOCK.base) {
    SERVER_CLOCK.base = at;
    SERVER_CLOCK.perf = perfNow();
  }
}

/**
 * 用同源请求的 HTTP `Date` 头授时（同源不受 CORS 限制，跨域的云库读不到 Date）。
 * 精度到秒，足够判断"几分钟前"；拿不到就退回本机时间。
 */
async function syncServerClock() {
  try {
    const response = await fetch(`./data/version.json?clock=${Date.now()}`, { cache: "no-store" });
    const header = response.headers.get("date");
    if (!response.ok || !header) {
      return false;
    }
    const at = Date.parse(header);
    if (!Number.isFinite(at) || at <= 0) {
      return false;
    }
    // 网络单程延迟几十毫秒，取「响应到达时刻」为基准，误差可忽略
    SERVER_CLOCK.base = at;
    SERVER_CLOCK.perf = perfNow();
    return true;
  } catch (error) {
    return false;
  }
}

/** 估算的服务器当前时间；没拿到过服务器时刻时退回本机时间。 */
function serverNow() {
  if (!SERVER_CLOCK.base) {
    return Date.now();
  }
  return SERVER_CLOCK.base + Math.max(0, perfNow() - SERVER_CLOCK.perf);
}

/** 一律按北京时间渲染，不跟随设备时区。 */
function beijingParts(ms) {
  const parts = {};
  for (const part of BEIJING_TIME_FMT.formatToParts(new Date(ms))) {
    parts[part.type] = part.value;
  }
  return parts;
}

function formatClockAgo(ms) {
  const span = Math.max(0, ms);
  if (span < 60 * 1000) {
    return "刚刚";
  }
  if (span < 60 * 60 * 1000) {
    return `${Math.round(span / 60000)} 分钟前`;
  }
  if (span < 24 * 60 * 60 * 1000) {
    const hours = Math.floor(span / 3600000);
    const mins = Math.round((span % 3600000) / 60000);
    return mins ? `${hours} 小时 ${mins} 分前` : `${hours} 小时前`;
  }
  return `${Math.round(span / 86400000)} 天前`;
}

/** 本机钟与服务器钟的偏差（毫秒）：正数＝本机快，负数＝本机慢。 */
function localClockSkew() {
  if (!SERVER_CLOCK.base) {
    return 0;
  }
  return Date.now() - serverNow();
}

async function loadCloudSnapshot(name, options = {}) {
  const maxAge = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : SNAPSHOT_TTL_MS;
  const entry = cloudSnapshotCache.get(name) || {};
  // v177：探针每 60 秒核对一次指纹，未变化的快照继续用缓存，不因 TTL 到期重拉。
  // 探测频率没变 → 数据新鲜度不变；--fresh（手动同步/结构对齐）仍强制穿透。
  const unchangedByProbe = !options.fresh
    && maxAge > 0
    && cloudChecksumMap instanceof Map
    && cloudChecksumMap.has(name)
    && entry.row
    && entry.row.checksum === cloudChecksumMap.get(name);
  if (entry.row && (unchangedByProbe || Date.now() - entry.at < maxAge)) {
    return entry.row;
  }
  if (entry.pending) {
    return entry.pending;
  }
  const pending = (async () => {
    try {
      const url = `${CLOUD_DB_REST}/${SNAPSHOT_TABLE}?select=name,checksum,payload,updated_at`
        + `&name=eq.${encodeURIComponent(name)}&limit=1`;
      const response = await fetch(url, {
        cache: "no-store",
        headers: { "x-wb-webapp-access-key": CLOUD_PUBLIC_CONFIG.publishableKey },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const rows = await response.json();
      const row = Array.isArray(rows) && rows.length ? rows[0] : null;
      cloudSnapshotCache.set(name, { at: Date.now(), row, pending: null });
      return row;
    } catch (error) {
      // 断网/未开云服务：留空让调用方退回静态文件，不影响使用
      cloudSnapshotCache.set(name, { at: 0, row: null, pending: null });
      return null;
    }
  })();
  cloudSnapshotCache.set(name, { ...entry, pending });
  return pending;
}

async function loadDailyData(relPath, key) {
  const row = await loadCloudSnapshot("draws");
  const bundle = row?.payload;
  if (bundle && bundle[key]) {
    return bundle[key];
  }
  const response = await fetch(dataFetchUrl(`${relPath}?t=${Date.now()}`), { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

/**
 * 作者连错黄/红字与清退名单（2026-11-30 独立出来）。
 * 颜色不依赖开奖号：开奖号/云端链路失败时作者名也必须照常上色，
 * 否则「云端连接失败」一次，全站作者名颜色就一起消失。
 * 失败时退回静态文件，绝不阻断其它链路。
 */
async function loadAuthorColors() {
  try {
    authorStreakMap = await loadDailyData("./data/author-streak.json", "authorStreak") || {};
  } catch (error) {
    authorStreakMap = {};
  }
  try {
    authorRetiredMap = await loadDailyData("./data/author-retired.json", "authorRetired") || {};
  } catch (error) {
    authorRetiredMap = {};
  }
  // 颜色落地后立即重绘一次：开奖号链路成功与否都要让作者名上色。
  // documents 尚未加载时（首屏极早调用）跳过，start 末尾会再渲染。
  if (typeof documents !== "undefined" && documents.length && typeof renderCurrentDocument === "function") {
    renderCurrentDocument();
  }
}

async function loadTodayNumbers(options = {}) {
  const card = elements.todayCard;
  if (!card) {
    return null;
  }
  try {
    const payload = await loadDailyData("./data/daily/latest.json", "latest");
    const numbers = Array.isArray(payload.numbers) ? payload.numbers.map((item) => String(item).trim()) : [];
    if (numbers.length !== 3 || numbers.some((item) => !item)) {
      throw new Error("号码格式不完整");
    }
    elements.todayHundred.textContent = numbers[0];
    elements.todayTen.textContent = numbers[1];
    elements.todayUnit.textContent = numbers[2];
    elements.todayIssue.textContent = payload.issue ? `第 ${payload.issue} 期` : "—";
    const notes = [];
    if (payload.drawDate) {
      notes.push(`开奖日期 ${String(payload.drawDate).slice(0, 10)}`);
    }
    if (payload.testNumber) {
      notes.push(`试机号 ${payload.testNumber}`);
    }
    if (payload.startupNumber) {
      notes.push(`开机号 ${payload.startupNumber}`);
    }
    elements.todayNote.textContent = notes.length ? notes.join(" · ") : "数据已更新";
    // 2026-12-21 曲扬：今日号码绑定本期官方开奖公告页（每期自动对应，不写死）
    const noticeUrl = typeof payload.noticeUrl === "string" && payload.noticeUrl ? payload.noticeUrl : "";
    if (elements.todayDigits) {
      elements.todayDigits.onclick = noticeUrl ? () => window.open(noticeUrl, "_blank", "noopener") : null;
      elements.todayDigits.title = noticeUrl ? "点击查看本期开奖号码" : "";
    }
    // 2026-12-01：开奖号下方小字显示本期试机号（试机号库按期号尾三位对齐）。
    // 试机号是试机不是开奖，独立一行、更小字号；无数据则隐藏，不猜不用占位号。
    const testValue = testNumberForIssue(payload.issue);
    currentTestNumber = testValue;
    if (elements.todayTestLine) {
      if (testValue) {
        elements.todayTestLine.textContent = `本期试机号 ${testValue.split("").join(" ")}`;
        elements.todayTestLine.hidden = false;
      } else {
        elements.todayTestLine.textContent = "";
        elements.todayTestLine.hidden = true;
      }
    }
    card.classList.remove("is-empty");
    currentDraw = { issue: payload.issue || "", numbers };
    drawRecords = await loadDrawRecords();
    // 作者连错颜色已独立于开奖号（loadAuthorColors）；这里不再重复加载，
    // 避免开奖号链路失败时把颜色一起拖垮。
    // 开奖号到位后重画一次，统计列的 ✓/✕ 与第 31 页的形态对号都依赖它
    if (documents.length) {
      renderCurrentDocument();
    }
    return payload;
  } catch (error) {
    // 自动轮询失败时不要干扰已经显示出来的开奖号，只有首次加载才提示待接入
    if (options.quiet) {
      return null;
    }
    elements.todayIssue.textContent = "待接入";
    elements.todayNote.textContent = "开奖号码数据源待接入（data/daily/latest.json）";
    if (elements.todayDigits) elements.todayDigits.onclick = null;
    card.classList.add("is-empty");
    return null;
  }
}

/**
 * 2026-12-01：加载试机号库与组三判定库。
 * 试机号按「期号尾三位（去前导0）」建索引，判定库同键。
 * 两份都走 loadDailyData（云快照优先、静态文件兜底），读不到就留空，不猜不报错。
 */
async function loadTestNumberData() {
  try {
    const testDoc = await loadDailyData("./data/daily/3d-test-numbers.json", "testNumbers");
    testNumbersByIssue.clear();
    for (const rec of (testDoc?.records || [])) {
      const tail = String(rec.issue ?? "").replace(/\D/g, "").slice(-3).replace(/^0+/, "") || "0";
      if (rec.test) testNumbersByIssue.set(tail, String(rec.test));
    }
  } catch (error) {
    testNumbersByIssue.clear();
  }
  try {
    const g3Doc = await loadDailyData("./data/daily/3d-group3.json", "group3");
    group3ByIssue.clear();
    for (const rec of (g3Doc?.records || [])) {
      const tail = String(rec.issue ?? "").replace(/\D/g, "").slice(-3).replace(/^0+/, "") || "0";
      if (rec.verdict) group3ByIssue.set(tail, rec);
    }
  } catch (error) {
    group3ByIssue.clear();
  }
}

/** 当前期（或指定期）试机号；尾三位对齐，无数据返回空。 */
function testNumberForIssue(issue) {
  const tail = String(issue ?? "").replace(/\D/g, "").slice(-3).replace(/^0+/, "") || "0";
  return testNumbersByIssue.get(tail) || "";
}

/**
 * v56：S1–S10 WPS 导入页显示双色球开奖号，其余页仍是福彩 3D。
 * v130 安全绑定：按文档属性（category=导入 / id 前缀 导入/）判定，不再按页码序号——
 * 插入新页后序号顺延，序号绑定会把新增 3D 页误判成双色球页。
 * 两套卡片互斥显隐，数据文件分开，互不覆盖。
 * v274 修订（2026-12-22）：导入段内的策略页（如「导入/S8-杀蓝5-10.docx」）用
 * layout.mode="table" / source="wps"，不是 "wps" 布局，旧条件把它误判成 3D 页，
 * 顶部错显 3D 期号。改为导入段内只要有 wps 来源布局（mode=wps 或 source=wps）
 * 就认双色球页；仍缺布局的导入页不认，3D 页即便有 wps 布局也不认。
 */
function isSsqPage(index = currentIndex) {
  const doc = documents[index];
  if (!isSsqImportDocument(doc)) return false;
  const layout = doc?.layout;
  if (!layout) return false;
  return layout.mode === "wps" || layout.source === "wps";
}

function syncDrawMode() {
  const useSsq = isSsqPage();
  if (elements.todayCard) {
    elements.todayCard.hidden = useSsq;
  }
  if (elements.ssqCard) {
    elements.ssqCard.hidden = !useSsq;
  }
  // v238：SD / SSQ 分区入口随开奖卡走——落在开奖日期前、表格右上方。
  // DOM 保持唯一（事件绑定在 #dirSdBtn / #dirSsqBtn），切彩种时搬进当前可见卡；
  // 放在 .today-extra（开奖日期文字）之前，借卡内 flex 自然靠右、稍靠左于日期。
  const jump = document.querySelector(".section-jump");
  const activeCard = useSsq ? elements.ssqCard : elements.todayCard;
  const extra = activeCard ? activeCard.querySelector(".today-extra") : null;
  if (jump && extra && jump.parentElement !== extra) {
    // 插进 .today-extra 内、开奖日期文字之前：两者同属右对齐块，按钮紧邻日期左侧。
    extra.insertBefore(jump, extra.firstChild);
  }
  return useSsq;
}

/** 红球六位各标两套序号（A–F / 1–6），两套写法通过 SSQ_SLOT_INDEX 归一到同一位。 */
function renderSsqBalls(payload) {
  const host = elements.ssqBalls;
  if (!host) {
    return;
  }
  host.replaceChildren();
  const red = Array.isArray(payload.red) ? payload.red : [];
  red.forEach((number, index) => {
    const slot = SSQ_RED_SLOTS[index] || { letter: "", number: String(index + 1) };
    const ball = document.createElement("span");
    ball.className = "ssq-ball ssq-ball-red";
    const label = document.createElement("em");
    label.textContent = `${slot.letter} · ${slot.number}`;
    label.title = `红球第 ${index + 1} 位：${slot.letter} 与 ${slot.number} 是同一位`;
    const value = document.createElement("b");
    value.textContent = String(number || "—");
    ball.append(label, value);
    host.append(ball);
  });
  const blue = document.createElement("span");
  blue.className = "ssq-ball ssq-ball-blue";
  const blueLabel = document.createElement("em");
  blueLabel.textContent = SSQ_BLUE_LABEL;
  const blueValue = document.createElement("b");
  blueValue.textContent = String(payload.blue || "—");
  blue.append(blueLabel, blueValue);
  host.append(blue);
}

async function loadSsqNumbers(options = {}) {
  if (!elements.ssqCard) {
    return null;
  }
  try {
    const payload = await loadDailyData("./data/daily/ssq-latest.json", "ssqLatest");
    const red = Array.isArray(payload.red) ? payload.red.map((item) => String(item).trim()) : [];
    if (red.length !== 6 || !payload.blue) {
      throw new Error("双色球号码格式不完整");
    }
    renderSsqBalls(payload);
    elements.ssqIssue.textContent = payload.issue ? `第 ${payload.issue} 期` : "—";
    const notes = [];
    if (payload.drawDate) {
      notes.push(`开奖日期 ${String(payload.drawDate).slice(0, 10)}`);
    }
    if (payload.startupNumber) {
      notes.push(`开机号 ${payload.startupNumber}`);
    }
    notes.push("红球位序 A–F / 1–6 等价");
    elements.ssqNote.textContent = notes.join(" · ");
    // 2026-12-21 曲扬：双色球开奖号绑定本期官方开奖公告页
    const ssqNoticeUrl = typeof payload.noticeUrl === "string" && payload.noticeUrl ? payload.noticeUrl : "";
    if (elements.ssqBalls) {
      elements.ssqBalls.onclick = ssqNoticeUrl ? () => window.open(ssqNoticeUrl, "_blank", "noopener") : null;
      elements.ssqBalls.title = ssqNoticeUrl ? "点击查看本期开奖号码" : "";
    }
    elements.ssqCard.classList.remove("is-empty");
    return payload;
  } catch (error) {
    if (options.quiet) {
      return null;
    }
    elements.ssqIssue.textContent = "待接入";
    elements.ssqNote.textContent = "双色球开奖号数据源待接入（data/daily/ssq-latest.json）";
    if (elements.ssqBalls) elements.ssqBalls.onclick = null;
    elements.ssqCard.classList.add("is-empty");
    return null;
  }
}

function loadPredictionState() {
  try {
    const raw = window.localStorage.getItem(PREDICTION_STATE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object" && parsed.cells && parsed.marks) {
      return parsed;
    }
  } catch (error) {
    // 忽略：仅影响"自动导入的数据能否被刷新"，不影响表格本身
  }
  return { cells: {}, marks: {} };
}

function savePredictionState(state) {
  try {
    window.localStorage.setItem(PREDICTION_STATE_KEY, JSON.stringify(state));
  } catch (error) {
    // 忽略：状态丢失时下次会自动导入一次，不会丢手工内容
  }
}

function issueTail(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (!digits) {
    return "";
  }
  return String(Number(digits.slice(-2))).padStart(2, "0");
}

function rowIndexForIssue(archiveDocument, issue) {
  const tail = issueTail(issue);
  if (!tail) {
    return -1;
  }
  return archiveDocument.rows.findIndex((row) => String(row[0] ?? "").trim() === tail);
}

/**
 * 第 31 页判定：三位开奖号落在同一属性里才算「全形态」。
 * 例：567 全大；123 全小且全质；024 全小且全偶；907 大小混合，六种都不命中。
 */
function shapeMatches(numbers) {
  const digits = (Array.isArray(numbers) ? numbers : [])
    .map((item) => String(item).trim())
    .filter((item) => /^\d$/.test(item));
  if (digits.length !== 3) {
    return null;
  }
  const hit = new Set();
  for (const [state, allowed] of Object.entries(SHAPE_STATE_SETS)) {
    if (digits.every((digit) => allowed.includes(digit))) {
      hit.add(state);
    }
  }
  return hit;
}

function normalizeDrawRecords(payload) {
  const map = new Map();
  const records = payload && Array.isArray(payload.records) ? payload.records : [];
  for (const record of records) {
    const digits = (Array.isArray(record.numbers)
      ? record.numbers
      : String(record.numbers ?? "").split(""))
      .map((item) => String(item).trim())
      .filter((item) => /^\d$/.test(item));
    const tail = issueTail(record.issue);
    // 逐位标绿按表格里的三位期号（row[0]）查号；其余旧逻辑仍用两位键。
    const raw3 = String(record.issue ?? "").replace(/\D/g, "").slice(-3);
    const tail3 = raw3 ? raw3.padStart(3, "0") : "";
    if (tail && digits.length === 3) {
      map.set(tail, digits);
      if (tail3) {
        map.set(tail3, digits);
      }
    }
  }
  return map;
}

/** 历史开奖列表 + 当期开奖号，按编号（期号后两位）合并；当期优先。 */
async function loadDrawRecords() {
  const map = new Map();
  try {
    const history = await loadDailyData("./data/daily/index.json", "index");
    for (const [tail, digits] of normalizeDrawRecords(history)) {
      map.set(tail, digits);
    }
  } catch (error) {
    // 历史列表读不到时仍可用当期开奖号判定
  }
  if (currentDraw && currentDraw.issue) {
    for (const [tail, digits] of normalizeDrawRecords({
      records: [{ issue: currentDraw.issue, numbers: currentDraw.numbers }],
    })) {
      map.set(tail, digits);
    }
  }
  return map;
}

function applyShapeMarks(records) {
  const archiveDocument = documents.find((doc) => doc.id === SHAPE_DOCUMENT_ID);
  if (!archiveDocument) {
    return;
  }
  const lastColumn = archiveDocument.columns.length - 1;
  for (const row of archiveDocument.rows) {
    const tail = String(row[0] ?? "").trim();
    if (records && !records.has(tail)) {
      // 该期没有开奖记录（未开奖，或历史列表拉取失败）：
      // 绝不动格子 —— v79 之前的 403 事故就是在这里把服务端写好的勾清空的。
      continue;
    }
    const numbers = records && records.get(tail);
    const hit = numbers ? shapeMatches(numbers) : null;
    for (let columnIndex = 1; columnIndex < lastColumn; columnIndex += 1) {
      const allowed = SHAPE_STATE_SETS[archiveDocument.columns[columnIndex]];
      if (typeof allowed !== "string") {
        continue; // 用户改过列名，这一格交给用户自己决定
      }
      const wanted = hit && hit.has(archiveDocument.columns[columnIndex]) ? SHAPE_CHECK : "";
      const current = String(row[columnIndex] ?? "");
      // 只覆盖空格、自动写入的对号与 v53 遗留的 √，手工录入一律保留
      if (current && current !== SHAPE_CHECK && !SHAPE_LEGACY_CHECKS.has(current)) {
        continue;
      }
      if (current !== wanted) {
        row[columnIndex] = wanted;
      }
    }
  }
}

function judgePrediction(value, drawNumbers, kind) {
  if (!Array.isArray(drawNumbers) || drawNumbers.length !== 3) {
    return "";
  }
  const numbers = drawNumbers.map((digit) => Number(String(digit).trim()));
  if (numbers.some((digit) => !Number.isFinite(digit))) {
    return "";
  }
  // 22 页形态类：作者给的是「杀直选奇偶 / 杀直选质合」，推荐的是三位形态串（如「偶奇偶」）。
  // 形态串里没有数字，必须先于取数字的逻辑处理；开奖号形态落在推荐里算杀错。
  if (kind === "kill-parity" || kind === "kill-prime") {
    const forms = String(value ?? "").split(/[,，、\s]+/).filter(Boolean);
    if (!forms.length) {
      return "";
    }
    const isParity = kind === "kill-parity";
    // 福彩 3D 习惯：1 归质（1,2,3,5,7 质；0,4,6,8,9 合），
    // 与站点自己的对错标注一致（如 741 → 质合质）。
    const prime = new Set([1, 2, 3, 5, 7]);
    const form = numbers
      .map((digit) => (isParity ? (digit % 2 ? "奇" : "偶") : (prime.has(digit) ? "质" : "合")))
      .join("");
    return forms.includes(form) ? MARK_WRONG : MARK_RIGHT;
  }
  // 福码云数牛人说彩「3D参考两码组合」：原文两码按原序（如 30/95/94），
  // 核对时两码内部无序，开奖任两位组成的数字对落在推荐里即为对（保真不改写原文）。
  if (kind === "pick-pair-anyorder") {
    const list = String(value ?? "").split(/[,，、\s]+/).filter(Boolean)
      .map((item) => String(item).padStart(2, "0").split("").sort().join(""));
    if (!list.length) {
      return "";
    }
    const pairs = new Set();
    for (let first = 0; first < 3; first += 1) {
      for (let second = first + 1; second < 3; second += 1) {
        pairs.add([numbers[first], numbers[second]].sort((a, b) => a - b).join(""));
      }
    }
    return list.some((item) => item.length === 2 && pairs.has(item))
      ? MARK_RIGHT
      : MARK_WRONG;
  }
  // 牛人说彩「3D组选参考大底50+」：
  //   · 过往期格子存网页「命仲」原文（如 368 / 59 / 049），去重升序与开奖三位去重升序相等 = 对；
  //   · 当期格子存 64 组组选大底全文，任一组三码与开奖三位组选命中 = 对。
  if (kind === "pick-bottom50" || kind === "pick-zuxuan") {
    const text = String(value ?? "").trim();
    if (!text) {
      return "";
    }
    const drawSet = [...new Set(numbers.map(String))].sort().join("");
    if (/[,，、]/.test(text)) {
      const list = text.split(/[,，、\s]+/).filter(Boolean)
        .map((item) => [...new Set(String(item).padStart(3, "0").split(""))].sort().join(""));
      return list.length && list.includes(drawSet) ? MARK_RIGHT : MARK_WRONG;
    }
    const hitSet = [...new Set(text.replace(/\D/g, "").split(""))].sort().join("");
    return hitSet && hitSet === drawSet ? MARK_RIGHT : MARK_WRONG;
  }
  // 22 页不良人「每期看好 10 个组合」：开奖三位任取两位的无序对落在推荐里即为对。
  if (kind === "pick-pair") {
    const list = String(value ?? "").split(/[,，、\s]+/).filter(Boolean);
    if (!list.length) {
      return "";
    }
    const pairs = new Set();
    for (let first = 0; first < 3; first += 1) {
      for (let second = first + 1; second < 3; second += 1) {
        const pair = [numbers[first], numbers[second]].sort((left, right) => left - right);
        pairs.add(pair.join(""));
      }
    }
    return list.some((item) => pairs.has(String(item).padStart(2, "0")))
      ? MARK_RIGHT
      : MARK_WRONG;
  }
  // 连连页大地主（kill-pair 无序）/ 园园（kill-paird 有序直选）：杀组合，命中 = 错。
  if (kind === "kill-pair" || kind === "kill-paird") {
    const list = String(value ?? "").split(/[,，、\s]+/).filter(Boolean);
    if (!list.length) {
      return "";
    }
    const combos = new Set();
    for (let first = 0; first < 3; first += 1) {
      for (let second = 0; second < 3; second += 1) {
        if (first === second) {
          continue;
        }
        if (kind === "kill-paird") {
          combos.add(`${numbers[first]}${numbers[second]}`);
        } else if (first < second) {
          const pair = [numbers[first], numbers[second]].sort((l, r) => l - r);
          combos.add(pair.join(""));
        }
      }
    }
    return list.some((item) => combos.has(String(item).padStart(2, "0")))
      ? MARK_WRONG
      : MARK_RIGHT;
  }
  // 26 页云南标哥「杀4个直选012路」（kill-road）：候选是三位路数串（002/201/…），
  // 开奖三位各自 %3 拼成路数串，落在候选里 = 杀错。
  if (kind === "kill-road") {
    const list = String(value ?? "").split(/[,，、\s]+/).filter(Boolean);
    if (!list.length) {
      return "";
    }
    const road = numbers.map((digit) => String(digit % 3)).join("");
    return list.includes(road) ? MARK_WRONG : MARK_RIGHT;
  }
  // SD2 猪八戒「任意两码和」：候选是两码和的尾数，开奖任两位之和的个位命中 = 对。
  if (kind === "pick-sumtail") {
    const candidates = new Set(String(value ?? "").replace(/\D/g, "").split("").filter(Boolean));
    if (!candidates.size) {
      return "";
    }
    const tails = new Set();
    for (let first = 0; first < 3; first += 1) {
      for (let second = first + 1; second < 3; second += 1) {
        tails.add(String((numbers[first] + numbers[second]) % 10));
      }
    }
    for (const candidate of candidates) {
      if (tails.has(candidate)) {
        return MARK_RIGHT;
      }
    }
    return MARK_WRONG;
  }
  const digits = new Set(String(value ?? "").replace(/\D/g, "").split("").filter(Boolean));
  if (!digits.size) {
    return "";
  }
  // 杀尾/杀跨：作者推荐要「杀掉」的值与开奖结果一致就是错，反之就是对。
  // 跨度 = 开奖号最大数 - 最小数；尾数 = 三位数相加之和的个位。
  if (kind === "kill-span" || kind === "kill-tail"
      || kind === "pick-span" || kind === "pick-tail") {
    const isSpan = kind.endsWith("span");
    const target = isSpan
      ? Math.max(...numbers) - Math.min(...numbers)
      : (numbers[0] + numbers[1] + numbers[2]) % 10;
    const hit = digits.has(String(target));
    // pick-*：作者给的是「看好」的 4-5 个跨度/尾数，命中为对；
    // kill-*：给的是要杀掉的值，命中为错。
    const picked = kind.startsWith("pick-");
    return hit === picked ? MARK_RIGHT : MARK_WRONG;
  }
  // 绝杀一码（20 页）：开奖号三位里都不出现这个数字才算杀对。
  if (kind === "kill-one") {
    return numbers.some((digit) => digits.has(String(digit))) ? MARK_WRONG : MARK_RIGHT;
  }
  // 杀百 / 十 / 个位（26-28 页）：对应位置不等于杀号才算杀对。
  const positionIndex = { "kill-hundreds": 0, "kill-tens": 1, "kill-ones": 2 }[kind];
  if (positionIndex !== undefined) {
    return digits.has(String(numbers[positionIndex])) ? MARK_WRONG : MARK_RIGHT;
  }
  // 百十个SH（21 页）：三段分别是百/十/个位的杀号组，三段都没杀中才算对。
  if (kind === "kill-position") {
    const parts = String(value ?? "").split("/").map((part) => part.replace(/\D/g, ""));
    if (parts.length !== 3 || parts.some((part) => !part)) {
      return "";
    }
    return parts.some((part, index) => part.includes(String(numbers[index])))
      ? MARK_WRONG
      : MARK_RIGHT;
  }
  // 胆码：开奖号任一位命中该格号码即为对。
  return drawNumbers.some((digit) => digits.has(String(digit).trim())) ? MARK_RIGHT : MARK_WRONG;
}

/**
 * 列名和采集数据里的列名对不上时的兜底：用作者名反查列。
 * 只在「列名是作者名开头」且唯一最长时命中，避免误写到别的列。
 */
function fallbackColumnIndex(archiveDocument, author) {
  const target = String(author ?? "").replace(/\s/g, "");
  // 百十个分列页一位作者占三列，按名字反查会落到错误的位，交给列序号处理
  if (!target || isSplitPositionDocument(archiveDocument)) {
    return -1;
  }
  let best = -1;
  let bestLength = 0;
  archiveDocument.columns.forEach((name, index) => {
    if (index === 0 || isStatisticsColumn(archiveDocument, index)) {
      return;
    }
    const key = String(name ?? "").replace(/\s/g, "");
    if (key.length < 2 || !target.startsWith(key)) {
      return;
    }
    if (key.length > bestLength) {
      best = index;
      bestLength = key.length;
    }
  });
  return best;
}

/**
 * 把当日抓取的预测号码并入表格。
 * 优先级：手工录入 > 当日抓取。只有单元格为空、或内容仍是上次自动写入的原值时才覆盖。
 */
async function applyPredictionFeed(draw, options = {}) {
  // force：用户明确要求「以云端为准」时，连本机已有的旧值一起覆盖，
  // 否则只覆盖「上次也是自动写入」的格子，保护手工录入。
  const force = options.force === true;
  let payload = null;
  try {
    payload = await loadDailyData(PREDICTION_FEED_URL, "predictions");
  } catch (error) {
    return null;
  }
  if (!payload || !payload.documents) {
    return null;
  }

  const state = loadPredictionState();
  const drawNumbers = draw && Array.isArray(draw.numbers)
    ? draw.numbers.map((item) => String(item).trim())
    : [];
  const drawIssueTail = draw && draw.issue ? issueTail(draw.issue) : "";
  const summary = { filled: 0, replaced: 0, judged: 0, skipped: 0, issue: payload.issue || "" };
  // 历史期（上一期）与当期一起下发：站点正文里通常还能取到昨天的号码，
  // 一并写入可以补齐昨天没抓全的格子。每期各写自己那一行。
  const feeds = [
    ...(Array.isArray(payload.history) ? payload.history : []),
    payload,
  ];

  for (const feedPayload of feeds) {
  for (const archiveDocument of documents) {
    const feed = feedPayload.documents[archiveDocument.id];
    if (!feed || !feed.cells) {
      continue;
    }
    const marks = ensureMarks(archiveDocument);
    for (const [column, cell] of Object.entries(feed.cells)) {
      // 同名列（如第 26 页两个「西」）由数据源直接给出列序号，避免两格写到同一列
      let columnIndex = Number.isInteger(cell.columnIndex)
        && cell.columnIndex > 0
        && cell.columnIndex < archiveDocument.columns.length
        ? cell.columnIndex
        : archiveDocument.columns.indexOf(column);
      if (columnIndex <= 0) {
        // 表里改了列名但抓取数据还按旧列名给值时，用作者名反查一次
        columnIndex = fallbackColumnIndex(archiveDocument, cell.author);
      }
      if (columnIndex <= 0 || isStatisticsColumn(archiveDocument, columnIndex)) {
        continue;
      }
      // 已清退作者：号码格与对错标记都禁止再回填（2026-11-29 用户定案）
      if (isRetiredColumn(archiveDocument, columnIndex)) {
        summary.skipped += 1;
        continue;
      }
      const rowIndex = rowIndexForIssue(archiveDocument, cell.issue);
      if (rowIndex < 0) {
        continue;
      }
      const key = `${archiveDocument.id}|${rowIndex}|${columnIndex}`;
      const previous = state.cells[key];
      const currentValue = String(archiveDocument.rows[rowIndex][columnIndex] ?? "");
      let autoOwned = force;
      if (!autoOwned) {
        if (!previous) {
          autoOwned = !currentValue;
        } else if (currentValue && currentValue === previous.value) {
          autoOwned = true;
        }
      }
      if (!autoOwned) {
        summary.skipped += 1;
      } else if (currentValue !== cell.value) {
        archiveDocument.rows[rowIndex][columnIndex] = cell.value;
        state.cells[key] = { value: cell.value, date: feedPayload.date || payload.date, issue: cell.issue };
        if (currentValue) {
          summary.replaced += 1;
        } else {
          summary.filled += 1;
        }
      }

      if (drawIssueTail && issueTail(cell.issue) === drawIssueTail) {
        const isChenhua = archiveDocument.id === CHENHUA_DOC_ID
          && archiveDocument.columns[columnIndex] === CHENHUA_COLUMN;
        const verdict = isChenhua
          ? judgeChenhua(
            archiveDocument,
            String(archiveDocument.rows[rowIndex][0] ?? "").replace(/\D/g, "").slice(-3),
            archiveDocument.rows[rowIndex][columnIndex],
            drawNumbers,
          )
          : judgePrediction(
            archiveDocument.rows[rowIndex][columnIndex], drawNumbers, cell.kind
          );
        if (!verdict) {
          continue;
        }
        const currentMark = marks[rowIndex][columnIndex] ?? "";
        const previousMark = state.marks[key];
        const markIsAuto = !currentMark || currentMark === previousMark;
        if (markIsAuto) {
          if (currentMark !== verdict) {
            marks[rowIndex][columnIndex] = verdict;
            summary.judged += 1;
          }
          state.marks[key] = verdict;
        }
      }
    }
  }
  }

  savePredictionState(state);
  if (summary.filled || summary.replaced || summary.judged) {
    const saved = await persistDocumentsNow(documents);
    if (!saved) {
      dirty = true;
    }
    updateSaveStatus();
    renderCurrentDocument();
  }
  return summary;
}

// 数据轮询：页面一直开着也能拿到最新抓取的号码；标签页重新可见时立即补一次。
// 2026-11-12：开奖号统一走福彩官网后，开奖窗口内要求「第一时间联动」。
// 2026-11-16「死寂」整改：轮询从 3 分钟改 60 秒，但**不再整包拉取**——
// 每拍只取三张快照的 checksum（几百字节），指纹变了才拉完整 payload。
// 完整 payload 有几 MB，60 秒直接拉会烧流量，也让"永远不刷新"的假象更难解释。
const LIVE_REFRESH_MS = 60 * 1000;
const LIVE_REFRESH_MIN_GAP_MS = 3 * 1000;   // v120：回到前台 3 秒后即可再拉（原 15 秒太迟钝）
const LIVE_REFRESH_HIDDEN_MS = 5 * 60 * 1000; // v120：后台标签也探，5 分钟一拍（v119 是完全不探）
const SELFHEAL_CHECK_MS = 5 * 60 * 1000;    // v120：每 5 分钟比对一次线上代码版本
const SELFHEAL_RELOAD_GAP_MS = 10 * 60 * 1000;
const PROBE_RETRY_MIN_MS = 15 * 1000;       // v288：探针失败后 15 秒自动重连，退避到 60 秒
const PROBE_RETRY_MAX_MS = LIVE_REFRESH_MS;
let lastLiveRefresh = 0;
let liveRefreshTimer = null;
let lastLiveTickAt = 0;
let pendingVisibleRefresh = false; // 后台探到新数据时先记账，回前台立刻拉全量
let cloudFingerprint = "";      // 最近一次探针结果（name:checksum 排序拼接）
let cloudChecksumMap = new Map(); // v177：name -> checksum，按快照精确失效用（省资源点）
let lastDocsChecksum = "";      // 最近一次探到的 documents 快照 checksum（数据更新触发归档对齐用）
let lastCloudCheckAt = 0;       // 最近一次成功/失败探针的时刻（服务器钟），给徽标心跳用
let probeFailStreak = 0;        // v120：探针连续失败次数（≥3 时徽标显示自动重连中）
let probeRetryDelayMs = PROBE_RETRY_MIN_MS; // v288：自动重连的退避间隔
let probeRetryTimer = null;              // v288：快速重探定时器
let cloudProxyMissing = false;           // v288：当前托管没有云代理 → 静态直读，不是云端故障

/**
 * v288：探针失败后自动缩短间隔重连（15s → 30s → 60s），恢复即清零。
 * 达到 60s 后交回主 60 秒轮询，不叠加请求；编辑态/后台让路，下一拍继续。
 */
function scheduleProbeRetry() {
  if (probeRetryTimer || cloudProxyMissing || probeRetryDelayMs >= PROBE_RETRY_MAX_MS) {
    return;
  }
  probeRetryTimer = window.setTimeout(async () => {
    probeRetryTimer = null;
    if (document.visibilityState !== "visible" || isEditingCell()) {
      return;
    }
    const restored = await probeCloudFingerprint();
    renderProbeHealth();
    if (restored) {
      await refreshLiveData({ silent: true });
    }
  }, probeRetryDelayMs);
}

/** 轻量探针：只读快照指纹，判断云端有没有新数据。返回 true 表示指纹变化或刚从故障恢复。 */
async function probeCloudFingerprint() {
  try {
    const url = `${CLOUD_DB_REST}/${SNAPSHOT_TABLE}?select=name,checksum&limit=10`;
    const response = await fetch(url, {
      cache: "no-store",
      headers: { "x-wb-webapp-access-key": CLOUD_PUBLIC_CONFIG.publishableKey },
    });
    // v288：静态托管（无 /.cloud/database/rest 代理）是正常部署形态，
    // 静态文件自带最新数据，不能把它误报成「云端连接失败」。
    if (response.status === 404 || response.status === 405 || response.status === 501) {
      cloudProxyMissing = true;
      probeFailStreak = 0;
      probeRetryDelayMs = PROBE_RETRY_MIN_MS;
      lastCloudCheckAt = serverNow();
      return false;
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const rows = await response.json();
    const list = Array.isArray(rows) ? rows : [];
    const next = list
      .map((row) => `${row.name}:${row.checksum || ""}`)
      .sort()
      .join("|");
    // v177：记下每张快照自己的指纹。原来只要任意一张变了就全清缓存，
    // status 每 15 分钟变一次就会连带重拉 4MB documents —— 白烧云资源点。
    const nextMap = new Map();
    list.forEach((row) => {
      if (row && row.name) {
        nextMap.set(row.name, row.checksum || "");
      }
    });
    const wasDown = probeFailStreak >= 3 || cloudProxyMissing;
    const changed = Boolean(next) && next !== cloudFingerprint;
    if (next) {
      cloudFingerprint = next;
      cloudChecksumMap = nextMap;
    }
    cloudProxyMissing = false;
    probeFailStreak = 0;
    probeRetryDelayMs = PROBE_RETRY_MIN_MS;
    if (probeRetryTimer) {
      window.clearTimeout(probeRetryTimer);
      probeRetryTimer = null;
    }
    lastCloudCheckAt = serverNow();
    // 从故障恢复时即使指纹没变也强制对齐一次，避免错过断连期间的数据更新
    return changed || wasDown;
  } catch (error) {
    // 探针失败也要更新心跳：让用户看到"刚刚查过"，而不是以为页面卡死
    lastCloudCheckAt = serverNow();
    probeFailStreak += 1;
    probeRetryDelayMs = Math.min(
      PROBE_RETRY_MIN_MS * (2 ** Math.min(probeFailStreak - 1, 2)),
      PROBE_RETRY_MAX_MS,
    );
    scheduleProbeRetry();
    return false;
  }
}

/**
 * v177：按指纹精确失效缓存 —— 只丢真正变化的那张快照。
 * 原来任意一张变化就 cloudSnapshotCache.clear()，status 每 15 分钟刷新一次
 * 就会连带把 4MB documents + 320KB draws 全部重拉，是资源点的大头浪费。
 * 若探针没拿到指纹（首轮/失败后恢复）则退回全清，保证不漏数据。
 * 返回变化的名字数组，供调用方决定要不要额外做归档对齐。
 */
function invalidateChangedSnapshots() {
  if (!cloudChecksumMap || cloudChecksumMap.size === 0) {
    cloudSnapshotCache.clear();
    return [];
  }
  const changedNames = [];
  for (const [name, row] of cloudSnapshotCache.entries()) {
    const fresh = cloudChecksumMap.get(name);
    const cached = row && row.row ? row.row.checksum : "";
    if (fresh !== undefined && cached !== fresh) {
      cloudSnapshotCache.delete(name);
      changedNames.push(name);
    }
  }
  // 云端新增了本地从未缓存过的快照名：也让它下一拍去拉（去重，避免与上面重复）
  const seen = new Set(changedNames);
  for (const name of cloudChecksumMap.keys()) {
    if (!cloudSnapshotCache.has(name) && !seen.has(name)) {
      changedNames.push(name);
      seen.add(name);
    }
  }
  return changedNames;
}

/**
 * v120 页面自愈：比对线上代码版本号，落后就自动刷新一次页面。
 *
 * 背景（2026-11-18「电脑端不联动」）：用户电脑上长期开着的页面可能还跑着
 * 旧版代码（Service Worker 缓存 / 旧标签从未重载），旧逻辑不探云库，
 * 表面看就是「手机有新数据、电脑永远是旧的」。
 * 解法：version.json 里带 pageVersion；页面每 5 分钟比对一次，
 * 自己落后就悄悄 reload —— BOOT_VERSION 引导块会在新 HTML 里清旧 SW，
 * reload 一次就完成升级。只在无输入、无未保存改动时执行，且 10 分钟最多一次，
 * sessionStorage 计数防 reload 循环。
 */
async function checkPageVersionStale() {
  try {
    const payload = await fetchCloudVersion();
    const remote = Number(payload && payload.pageVersion);
    const local = Number(window.APP_BOOT_VERSION || 0);
    if (!Number.isFinite(remote) || !Number.isFinite(local) || remote <= local) {
      return;
    }
    if (isEditingCell() || dirty || document.visibilityState !== "visible") {
      return;
    }
    const lastReloadAt = Number(sessionStorage.getItem("selfheal-last-reload") || 0);
    const reloadCount = Number(sessionStorage.getItem("selfheal-count") || 0);
    if (Date.now() - lastReloadAt < SELFHEAL_RELOAD_GAP_MS || reloadCount >= 3) {
      return;
    }
    console.info(`[自愈] 页面代码 v${local} 落后线上 v${remote}，自动刷新升级`);
    sessionStorage.setItem("selfheal-last-reload", String(Date.now()));
    sessionStorage.setItem("selfheal-count", String(reloadCount + 1));
    window.location.reload();
  } catch (error) {
    // 网络失败静默：下一轮再试
  }
}

function clockLabel(date = null) {
  // v110：一律北京时间。设备时区设成 UTC+9 时，旧写法会把 22:55 显示成 23:55，
  // 用户会以为"现在是 23:55 而数据还停在 22:55"，凭空多出一小时的"延迟"。
  const parts = beijingParts(date ? date.getTime() : serverNow());
  return `${parts.hour}:${parts.minute}`;
}

function updateSyncStamp(summary, failed = false) {
  const stamp = elements.todaySync;
  if (!stamp) {
    return;
  }
  if (failed) {
    // v288：统一由 renderProbeHealth 呈现「自动重连中」，不再让用户手工重试
    renderProbeHealth();
    if (!stamp.classList.contains("is-stale")) {
      stamp.textContent = "⟳ 自动重连中…";
      stamp.classList.add("is-stale");
      stamp.title = "正在自动重连云端并重试；当前显示本地最新数据，无需手动操作";
    }
    return;
  }
  const issue = summary && summary.issue ? `${summary.issue} 期` : "";
  stamp.classList.remove("is-stale");
  stamp.textContent = `⟳ ${clockLabel()}${issue ? ` · ${issue}` : ""}`;
  stamp.title = `数据同步于 ${clockLabel()}（北京时间）${issue ? `，${issue}` : ""}；页面每 60 秒自动核对一次，点这里可立即更新`;
}

function isEditingCell() {
  const active = document.activeElement;
  return Boolean(active && elements.tableBody && elements.tableBody.contains(active));
}

/** v288：静态直读不误报；真实断网自动重连，恢复后自动对齐，无需人工干预。 */
function renderProbeHealth() {
  const stamp = elements.todaySync;
  if (!stamp) {
    return;
  }
  if (cloudProxyMissing) {
    stamp.classList.remove("is-stale");
    stamp.textContent = `⟳ 静态直读 ${clockLabel()}`;
    stamp.title = "当前为静态直读模式，数据来自本地最新文件；点这里可立即重新拉取";
    return;
  }
  if (probeFailStreak >= 3) {
    stamp.textContent = "⟳ 云端自动重连中";
    stamp.classList.add("is-stale");
    stamp.title = `已连续 ${probeFailStreak} 次连不上云库，正在自动缩短间隔重连（15–60 秒）；当前展示本地最新数据，无需手动操作。`;
  } else if (stamp.classList.contains("is-stale") && /自动重连|更新失败/.test(stamp.textContent)) {
    stamp.classList.remove("is-stale");
    stamp.textContent = `⟳ ${clockLabel()}（已自动恢复）`;
    stamp.title = "云端连接已自动恢复，数据已重新对齐";
  }
}

async function refreshLiveData(options = {}) {
  const silent = options.silent !== false;
  // 正在录入时不打断用户；记账等这一轮结束后的定时器/回前台再补（v120）
  if (silent && isEditingCell()) {
    pendingVisibleRefresh = true;
    return null;
  }
  lastLiveRefresh = Date.now();
  syncServerClock();   // 顺带重新授时，长时间开着页面时钟也不会漂
  const stamp = elements.todaySync;
  const ssqStamp = elements.ssqSync;
  if (stamp) {
    stamp.disabled = true;
  }
  if (ssqStamp) {
    ssqStamp.disabled = true;
  }
  try {
    // 轮询同样独立刷新颜色，不依赖开奖号成功
    await loadAuthorColors();
    // 试机号/判定也随轮询刷新：新期试机号一上网就能在顶部和第27页看到
    await loadTestNumberData();
    const draw = await loadTodayNumbers({ quiet: true });
    await loadSsqNumbers({ quiet: true });
    // S1 历史开奖也跟着轮询走：新期号一上网，不用点「立即同步」就能补进表里
    await applySsqHistoryFeed({ force: options.force === true, render: false });
    // v166：开奖库更新后清掉未来期残留判定（全页统一重绘一次落地）
    purgeFutureVerdicts(documents);
    renderCurrentDocument();
    // S9 / S10 同理：号码和对错标记一起补，统一在一次重绘里落地
    const s9Summary = await applySsqS9Feed({ force: options.force === true, render: false });
    const s10Summary = await applySsqExpertsFeed({ force: options.force === true, render: false });
    if ((s9Summary && (s9Summary.filled || s9Summary.replaced || s9Summary.judged))
      || (s10Summary && (s10Summary.filled || s10Summary.replaced || s10Summary.judged))) {
      renderCurrentDocument();
    }
    const summary = await applyPredictionFeed(draw, { force: options.force === true });
    updateSyncStamp(summary);
    loadSyncStatus().catch(() => {});   // v111：徽标上的「数据 HH:MM」跟着刷新
    // 顺手看一眼云端结构有没有更新：版本一变就自动对齐（v109），
    // 不再弹「立即同步」等用户点；正在输入时让路，下一轮再补。
    const nextVersion = await fetchCloudVersion();
    if (nextVersion && (!cloudVersion || nextVersion.contentVersion !== cloudVersion.contentVersion)) {
      cloudVersion = nextVersion;
      const applied = await autoApplyCloudSync("poll");
      if (!applied) {
        const fresh = await fetchArchiveDocuments({ fresh: true }).catch(() => null);
        if (fresh) {
          originalDocuments = fresh;
          if (cloudNeedsSync(documents, originalDocuments)) {
            offerCloudSync(); // 有未落盘输入：给个手动入口，下一轮自动补
          }
        }
      }
    }
    if (!silent) {
      const parts = [];
      if (summary && summary.filled) parts.push(`新增 ${summary.filled} 条`);
      if (summary && summary.replaced) parts.push(`更新 ${summary.replaced} 条`);
      if (summary && summary.judged) parts.push(`判定 ${summary.judged} 条`);
      showToast(parts.length ? `已同步：${parts.join("，")}` : "已是最新数据");
    }
    return summary;
  } catch (error) {
    updateSyncStamp(null, true);
    return null;
  } finally {
    if (stamp) {
      stamp.disabled = false;
    }
    if (ssqStamp) {
      ssqStamp.disabled = false;
    }
  }
}

function startLiveRefresh() {
  if (liveRefreshTimer) {
    return;
  }
  let ticksSinceHiddenProbe = 0;
  let ticksSinceSelfHeal = 0;
  liveRefreshTimer = window.setInterval(async () => {
    const visible = document.visibilityState === "visible";
    // v120：后台标签不再完全停探 —— Safari/Chrome 会把长期后台的页面彻底遗忘，
    // 「电脑端一直开着却永远没新数据」就是这么来的。后台降到 5 分钟一拍，
    // 只探指纹（几百字节）；探到新数据先记账，回前台立刻拉全量。
    ticksSinceHiddenProbe += 1;
    if (!visible) {
      if (ticksSinceHiddenProbe * LIVE_REFRESH_MS < LIVE_REFRESH_HIDDEN_MS) {
        return;
      }
      ticksSinceHiddenProbe = 0;
      const changedHidden = await probeCloudFingerprint();
      renderProbeHealth();
      if (changedHidden) {
        pendingVisibleRefresh = true;
      }
      return;
    }
    ticksSinceHiddenProbe = 0;
    // 先探指纹（几百字节）：云端没变就什么都不做，页面只是安静，不是死了
    const changed = await probeCloudFingerprint();
    renderProbeHealth();
    const shouldRefresh = changed || pendingVisibleRefresh;
    pendingVisibleRefresh = false;
    if (!shouldRefresh) {
      if (lastStatusPayload) {
        renderSyncChip(lastStatusPayload);   // 让「查于 HH:MM」跟着走
      }
    } else {
      // documents 快照要单独盯（2026-11-17 51/52 页「没同步」事故根因）：
      // S8 系杀号作者页没有独立 feed，只能靠 autoApplyCloudSync 按 contentVersion
      // 对齐；而纯数据更新不改结构指纹，开着不刷新的浏览器会一直停在旧值。
      // 这里在 documents checksum 变化时补一次归档对齐，云上有值以云上为准。
      const docsChecksum = (cloudFingerprint.match(/(^|\|)documents:([^|]+)/) || [])[2] || "";
      const docsChanged = Boolean(docsChecksum && lastDocsChecksum && docsChecksum !== lastDocsChecksum);
      if (docsChecksum) {
        lastDocsChecksum = docsChecksum;
      }
      invalidateChangedSnapshots(); // v177：只丢指纹变化的那张，未变的快照继续用缓存
      await refreshLiveData({ silent: true });
      if (docsChanged) {
        await autoApplyCloudSync("docs-fingerprint");
      }
    }
    // v120：每 5 分钟顺带做一次「页面代码自愈」检查（落后线上版本就自动 reload 升级）
    ticksSinceSelfHeal += 1;
    if (ticksSinceSelfHeal * LIVE_REFRESH_MS >= SELFHEAL_CHECK_MS) {
      ticksSinceSelfHeal = 0;
      checkPageVersionStale();
    }
  }, LIVE_REFRESH_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") {
      return;
    }
    if (Date.now() - lastLiveRefresh < LIVE_REFRESH_MIN_GAP_MS) {
      return;
    }
    // v120：回前台立即清缓存强拉一次 —— 用户切回电脑页面时，哪怕探针还没到点
    // 也要当场拿到最新（这是「第二天回来第一眼就是新数据」的保证）
    cloudSnapshotCache.clear();
    refreshLiveData({ silent: true }).then(() => {
      probeCloudFingerprint().then((changedLate) => {
        if (changedLate) {
          cloudSnapshotCache.clear();
          autoApplyCloudSync("visible-fingerprint");
        }
      });
    });
  });
  window.addEventListener("online", () => {
    refreshLiveData({ silent: false });
  });
  if (elements.todaySync) {
    elements.todaySync.addEventListener("click", () => {
      refreshLiveData({ silent: false });
    });
  }
  if (elements.ssqSync) {
    elements.ssqSync.addEventListener("click", async () => {
      await loadSsqNumbers();
      showToast("双色球开奖号已重新拉取");
    });
  }
}

/** 最近一次数据同步：时间 + 结果（data/daily/update-status.json，由 auto_update.py 写入）。 */
let lastStatusPayload = null;

/**
 * 渲染「数据 MM-DD HH:MM · X 分钟前」。
 * 时间一律北京时间；"多久前"用服务器时钟推算——设备钟快一小时也不会显示成
 * 「60 分钟前」。偏差超过 2 分钟就在后面挂 ⚠︎，title 里写明差多少。
 */
function renderSyncChip(payload) {
  const chip = elements.syncChip;
  if (!chip || !payload) {
    return;
  }
  const when = payload.updatedAt ? Date.parse(String(payload.updatedAt)) : NaN;
  if (!Number.isFinite(when)) {
    chip.textContent = "";
    chip.removeAttribute("data-status");
    return;
  }
  const parts = beijingParts(when);
  const todayParts = beijingParts(serverNow());
  const sameDay = parts.month === todayParts.month && parts.day === todayParts.day;
  const stamp = sameDay
    ? `${parts.hour}:${parts.minute}`
    : `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  const label = {
    success: "已更新", pending: "已抓取，云端待上线",
    partial: "部分更新", failed: "更新失败",
  }[payload.status] || "已更新";
  const ago = formatClockAgo(serverNow() - when);
  const skew = localClockSkew();
  const skewOff = Math.abs(skew) > 2 * 60 * 1000;
  // v112：待发布只在「云端确实还没有本机数据」时出现，且说人话。
  // 以前这是「公网站点文件没发版」的内部状态，页面读的却是云库快照，
  // 结果 19:41–23:42 一直挂着「待发布」，用户以为数据没更新（误报）。
  const pendingText = payload.status === "pending" ? " · 云端待上线" : "";
  // v121：15:00 收口。用户每天 15:00 要看数据齐不齐，以前只能自己一页页数。
  // 只在报告期号与当期一致时显示，避免第二天早上还挂着昨天的结论。
  const coverage = payload.coverage;
  const coverageLive = Boolean(coverage)
    && String(coverage.issue || "") === String(payload.predictionIssue || "");
  const coverageText = coverageLive
    ? (coverage.ok
      ? ` · 已齐 ${coverage.filled}/${coverage.need}`
      : ` · 缺 ${coverage.missingCells} 格`)
    : "";
  // v122：双色球 11:30 收口（用户 2026-11-19 定：二/四/日 11:30 前 100%）。
  // 只在「看的是双色球页 + 报告期号就是当期」时显示，避免误读成 3D 的结论。
  const ssqCoverage = payload.ssqCoverage;
  // 测试沙箱里可能没有 documents（只跑 renderSyncChip 片段），这里要能安全退化
  const docList = (typeof documents !== "undefined" && Array.isArray(documents)) ? documents : null;
  const ssqDoc = docList ? docList[currentIndex] : null;
  // v130 安全绑定：双色球徽标按「文档属性」判定（category=导入 / id 前缀 导入/），
  // 不再用页码序号——插入新页后序号顺延，序号绑定会误标 3D 页；改按 category/id 属性判定。
  const onSsqPage = isSsqImportDocument(ssqDoc);
  // 期号判定：收口报告的 issue 是「下一次开奖」的期号，status.ssqIssue 是「刚开完」的期号，
  // 二者天然差 1（开完当期就相等）。差 >1 或过期太久 → 视为隔夜残留不显示。
  const ssqDrawnTail = Number(String(payload.ssqIssue || "").slice(-3));
  const ssqCovIssue = Number(ssqCoverage && ssqCoverage.issue);
  const ssqCovAge = (ssqCoverage && ssqCoverage.generatedAt)
    ? serverNow() - Date.parse(ssqCoverage.generatedAt) : Number.POSITIVE_INFINITY;
  const ssqCoverageLive = Boolean(ssqCoverage && onSsqPage)
    && Number.isFinite(ssqCovIssue) && Number.isFinite(ssqDrawnTail)
    && String(ssqCoverage.issue || "") !== ""
    && ssqCovIssue >= ssqDrawnTail && ssqCovIssue - ssqDrawnTail <= 1
    && ssqCovAge >= 0 && ssqCovAge < 20 * 3600 * 1000;
  const ssqCoverageText = ssqCoverageLive
    ? (ssqCoverage.ok
      ? ` · 双色球已齐 ${ssqCoverage.filled}/${ssqCoverage.need}`
      : ` · 双色球缺 ${ssqCoverage.missingCells} 格`)
    : "";
  const checkParts = lastCloudCheckAt ? beijingParts(lastCloudCheckAt) : null;
  const checkText = checkParts ? ` · 查于 ${checkParts.hour}:${checkParts.minute}` : "";
  chip.textContent = `数据 ${stamp} · ${ago}${pendingText}${coverageText}${ssqCoverageText}${checkText}${skewOff ? " ⚠︎" : ""}`;
  chip.dataset.status = payload.status || "";
  chip.dataset.clock = skewOff ? "skew" : "";

  const detail = [label];
  if (payload.status === "pending") {
    detail.push("本机已经算好，云端快照还没收到；下一轮会自动重推，不用点任何按钮");
  }
  detail.push(payload.mode === "ssq" ? "双色球链路" : "3D 链路");
  if (payload.ssqIssue) {
    detail.push(`双色球 ${String(payload.ssqIssue).slice(-3)} 期`);
  }
  if (payload.drawIssue) {
    detail.push(`3D ${String(payload.drawIssue).slice(-3)} 期`);
  }
  if (Array.isArray(payload.errors) && payload.errors.length) {
    detail.push(payload.errors[0]);
  }
  if (coverageLive) {
    // 缺口明细写进 title：哪页、缺几格、卡在哪个源站 —— 一眼能看出是「源站没发」还是「我们漏抓」
    detail.push(coverage.ok
      ? `15:00 收口：${coverage.issue} 期 ${coverage.filled}/${coverage.need} 全部到位`
      : `15:00 收口：${coverage.issue} 期仍缺 ${coverage.missingCells} 格`);
    (coverage.gaps || []).slice(0, 4).forEach((gap) => {
      const name = String(gap.doc || "").split("/").pop().replace(".docx", "");
      const sites = (gap.sites || []).join("/");
      detail.push(`${name} 缺 ${gap.count} 格${sites ? `（源站 ${sites}）` : ""}`);
    });
  }
  if (ssqCoverageLive) {
    detail.push(ssqCoverage.ok
      ? `11:30 收口：双色球 ${ssqCoverage.issue} 期 ${ssqCoverage.filled}/${ssqCoverage.need} 全部到位`
      : `11:30 收口：双色球 ${ssqCoverage.issue} 期缺 ${ssqCoverage.missingCells} 格`);
    (ssqCoverage.pages || []).slice(0, 5).forEach((page) => {
      const name = String(page.doc || "").split("/").pop().replace(".docx", "");
      const waiting = (page.awaitingArticle || []).length;
      const who = (page.missing || []).join("、");
      detail.push(`${name} 缺 ${page.count} 位：${who}${waiting ? `（其中 ${waiting} 位源站正文还没补当期号）` : ""}`);
    });
  }
  const zoneOff = -new Date().getTimezoneOffset();
  if (zoneOff !== 480) {
    const sign = zoneOff >= 0 ? "+" : "-";
    const hh = Math.floor(Math.abs(zoneOff) / 60);
    const mm = Math.abs(zoneOff) % 60;
    detail.push(`页面时间统一按北京时间（UTC+8）；你的设备时区是 UTC${sign}${hh}${mm ? `:${String(mm).padStart(2, "0")}` : ""}`);
  }
  if (skewOff) {
    const mins = Math.round(Math.abs(skew) / 60000);
    detail.push(`本机时钟比标准时间${skew > 0 ? "快" : "慢"} ${mins} 分钟，页面已按服务器时间校正`);
  }
  chip.title = detail.join(" · ");
}

async function loadSyncStatus() {
  const chip = elements.syncChip;
  if (!chip) {
    return null;
  }
  try {
    const snapshot = await loadCloudSnapshot("status");
    const payload = (snapshot && snapshot.payload)
      ? snapshot.payload
      : await (async () => {
        const response = await fetch(dataFetchUrl(`./data/daily/update-status.json?t=${Date.now()}`), { cache: "no-store" });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        return response.json();
      })();
    if (!payload || !payload.updatedAt) {
      throw new Error("无效的更新时间");
    }
    lastStatusPayload = payload;
    renderSyncChip(payload);
    return payload;
  } catch (error) {
    chip.textContent = "";
    chip.removeAttribute("data-status");
    return null;
  }
}

/** 每 30 秒刷新一次「X 分钟前」，不必等下一次拉数据。 */
function startSyncChipTicker() {
  window.setInterval(() => {
    if (lastStatusPayload) {
      renderSyncChip(lastStatusPayload);
    }
  }, 30 * 1000);
}

async function start() {
  initCloudSync();
  window.addEventListener("pagehide", flushCloudEdits);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushCloudEdits();
    }
  });
  compactMode = loadCompactMode();
  updateSaveStatus();
  await syncServerClock();   // 先授时再渲染，首屏的「X 分钟前」才准（不依赖设备钟）
  loadSyncStatus();
  startSyncChipTicker();   // v110：每 30 秒刷新「X 分钟前」，并按服务器钟校正
  cloudVersion = await fetchCloudVersion();
  try {
    originalDocuments = await fetchArchiveDocuments();
    documents = await loadSavedDocuments(originalDocuments);
    let manualLedger = loadManualLedger();
    // v277 永久根治：启动即自检编号窗口陈旧页，整页让位云端，不依赖版本号变化。
    // 补上 cloudNeedsSync 只比版本号、版本不变时同步永不触发的盲区——
    // 否则本机旧整页存档（如第69页 310 起）会一直盖住云端（105–147）显示在屏幕上。
    // v282 同链路追加系统公式页汇总列自检：编号窗口相同但汇总列过期（第46页事故）也整页让位。
    // 让位后立即落盘，避免下次启动又读回旧存档；手工录入由后续 restore 阶段按账本恢复。
    try {
      const staleHealed = healStaleNumberingWindows(documents, originalDocuments);
      const formulaHealed = healStaleSystemFormulaPages(documents, originalDocuments, manualLedger);
      if (staleHealed > 0 || formulaHealed > 0) {
        await persistDocumentsNow(documents);
        console.info(`[启动自检] 编号窗口陈旧让位 ${staleHealed} 页 / 系统公式页汇总列陈旧让位 ${formulaHealed} 页`);
      }
    } catch (error) {
      console.warn(`[启动自检] 陈旧存档自检失败，不影响继续浏览：${error.message}`);
    }
    // v161：图带页（16–19）判定由云端统一重算，本机旧判定必须让位，
    // 否则用户浏览器里存的旧 wrong 会一直盖住云端已修正的 right。
    restoreCloudVerdicts(documents, originalDocuments);
    // v178：普通页判定同样以云端/静态基线为准，账本记过的手改仍优先。
    restoreSystemVerdicts(documents, originalDocuments, manualLedger);
    // v168 根治浏览器数据残留：先在判定已归位的基础上把历史手工录入记进账本，
    // 再无条件按云端基线对账。账本没记、云端也没有的格子 = 过期系统数据，清掉。
    if (!manualLedger.migrated) {
      manualLedger = migrateManualLedger(documents, originalDocuments);
    }
    enforceCloudBaseline(documents, originalDocuments, manualLedger);
    updateSaveStatus();
    restoreLastPage();   // v99：启动时恢复上次浏览的页面（id 不存在则回第 1 页）
    // 先按云端 ssq-history.json 给 S1 补一次历史开奖（保护手工录入），再统一首屏渲染
    try {
      await applySsqHistoryFeed({ render: false });
    } catch (error) {
      // 历史数据读不到不影响其余 47 页
    }
    // v166：清掉本机存档里未来期的残留判定（没开奖却满格 ✓），开奖库此时已灌好
    purgeFutureVerdicts(documents);
    // S9 / S10 的号码与对错也一起并进来，最后只渲染一次
    try {
      await applySsqS9Feed({ render: false });
      await applySsqExpertsFeed({ render: false });
    } catch (error) {
      // 同上：这两份读不到时留空即可，不影响其它页
    }
    renderCurrentDocument();
    // v122：文档到位后重绘一次徽标——双色球收口文案依赖当前页属于 32–59 页，
    // 启动时状态可能先于文档到达，不重绘会一直不显示到下一个探针周期。
    if (typeof lastStatusPayload !== "undefined" && lastStatusPayload) {
      renderSyncChip(lastStatusPayload);
    }
    await loadSsqNumbers();
    if (cloudNeedsSync(documents, originalDocuments)) {
      // 本机存档落后于云端：启动时就自动对齐，不用等用户点「立即同步」
      const bootApplied = await autoApplyCloudSync("boot");
      if (!bootApplied) {
        offerCloudSync(); // 有未落盘输入时退回手动入口
      }
    }
    // 作者名颜色独立于开奖号加载：即使「云端连接失败」也要照常上色
    await loadAuthorColors();
    // 2026-12-01：试机号 + 组三判定独立于开奖号，读不到也不阻断开奖链路
    await loadTestNumberData();
    const draw = await loadTodayNumbers();
    let prediction = null;
    try {
      prediction = await applyPredictionFeed(draw);
    } catch (error) {
      prediction = null;
    }
    if (prediction && (prediction.filled || prediction.replaced || prediction.judged)) {
      const parts = [];
      if (prediction.filled) {
        parts.push(`导入 ${prediction.filled} 条当日预测`);
      }
      if (prediction.replaced) {
        parts.push(`更新 ${prediction.replaced} 条`);
      }
      if (prediction.judged) {
        parts.push(`自动判定 ${prediction.judged} 条对错`);
      }
      // 启动时的自动导入/判定不弹提示：每次都弹等于每次刷新都挨一下（用户 2026-11-17 要求取消）
      console.info(`[启动同步] ${prediction.issue ? `${prediction.issue} 期：` : ""}${parts.join("，")}`);
    }
    updateSyncStamp(prediction);
    lastLiveRefresh = Date.now();
    startLiveRefresh();
    if (numberingMigrationPerformed || statisticsColumnMigrationPerformed || layoutMigrationPerformed) {
      // 这些都是一次性结构动作，结果已经落盘；不再弹右下角浮窗，只留一行日志。
      // （旧版每刷新一次都把「版式过期」重判一遍，于是天天弹「已把百十个SH拆成三列」，
      // 用户 2026-11-17 明确要求去掉。）
      console.info(`[版式迁移] ${layoutMigrationPerformed
        ? "百十个SH 已拆成 百/十/个 三列"
        : [numberingMigrationPerformed ? "统一每页编号" : "",
          statisticsColumnMigrationPerformed ? "补齐统计列" : ""].filter(Boolean).join("、")}`);
    }

    // v82：初始化侧栏开合（手机端默认收起，表格首屏完整可见；有历史记录则沿用）
    initSidebarState();

    if ("serviceWorker" in navigator && window.isSecureContext) {
      navigator.serviceWorker.register("./sw.js").catch((error) => {
        setBanner(`离线缓存未能启用；在线查询和录入仍可使用。原因：${error.message}`);
      });
    }
  } catch (error) {
    if (!documents.length) {
      setBanner(`无法打开归档：${error.message} 请确认网页文件与 data/documents.json 位于同一项目中，并通过本地网页服务器访问。`);
      elements.pageTitle.value = "归档暂不可用";
      elements.pageMeta.textContent = "请根据项目说明启动本地网页服务器后重试。";
      return;
    }
    setBanner(`初始化未完成，表格仍可正常编辑并保存在浏览器中。原因：${error.message}`);
    updateSaveStatus();
    initSidebarState();
    startLiveRefresh();
  }
}

elements.directory.addEventListener("click", (event) => {
  const button = event.target.closest("[data-document-index]");
  if (button) {
    openDocument(Number(button.dataset.documentIndex), null, { fromDirectory: true });
  }
});

// v83：面板内「3D SSQ」与表格右上角「SD.SSQ」是同一个目录浮窗开关；
// 点遮罩或按 Esc 也会收起
elements.sidebarToggle.addEventListener("click", () => setSidebarCollapsed(!sidebarCollapsed));
elements.dirSdBtn.addEventListener("click", () => openDirectorySection("d3d"));
elements.dirSsqBtn.addEventListener("click", () => openDirectorySection("ssq"));
elements.floatDirectory.addEventListener("click", () => setSidebarCollapsed(!sidebarCollapsed));
elements.sidebarBackdrop.addEventListener("click", () => setSidebarCollapsed(true));
// v310：统一工具浮窗开合（与目录浮窗同源交互：顶栏开关、关闭键、点遮罩、Esc）
elements.toolToggle.addEventListener("click", () => setToolOpen(!toolOpen));
elements.toolClose.addEventListener("click", () => setToolOpen(false));
elements.toolBackdrop.addEventListener("click", () => setToolOpen(false));
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (toolOpen) {
      setToolOpen(false);
    } else if (!sidebarCollapsed) {
      setSidebarCollapsed(true);
    }
  }
});

elements.searchResults.addEventListener("click", (event) => {
  const button = event.target.closest("[data-document-index]");
  if (button) {
    const rowIndex = button.dataset.rowIndex === undefined ? null : Number(button.dataset.rowIndex);
    openDocument(Number(button.dataset.documentIndex), rowIndex);
  }
});

elements.globalSearch.addEventListener("input", () => {
  const query = elements.globalSearch.value.trim();
  if (query) {
    renderSearchResults(query);
  } else {
    elements.searchPanel.hidden = true;
    elements.documentPage.hidden = false;
  }
});

elements.previousPage.addEventListener("click", () => openDocument(currentIndex - 1, null, { preserveScroll: true }));
elements.nextPage.addEventListener("click", () => openDocument(currentIndex + 1, null, { preserveScroll: true }));

// v65：表格右上方的翻页按钮，与底部翻页条同一套逻辑
elements.tablePrevPage.addEventListener("click", () => openDocument(currentIndex - 1, null, { preserveScroll: true }));
elements.tableNextPage.addEventListener("click", () => openDocument(currentIndex + 1, null, { preserveScroll: true }));
if (elements.floatPrevPage) {
  elements.floatPrevPage.addEventListener("click", () => openDocument(currentIndex - 1, null, { preserveScroll: true }));
}
if (elements.floatNextPage) {
  elements.floatNextPage.addEventListener("click", () => openDocument(currentIndex + 1, null, { preserveScroll: true }));
}

elements.pageInput.addEventListener("change", () => {
  const requestedPage = Number(elements.pageInput.value);
  if (!Number.isInteger(requestedPage) || requestedPage < 1 || requestedPage > documents.length) {
    elements.pageInput.value = String(currentIndex + 1);
    showToast(`页码请输入 1 至 ${documents.length} 之间的整数。`);
    return;
  }
  openDocument(requestedPage - 1, null, { preserveScroll: true });
});

elements.pageInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    elements.pageInput.blur();
  }
});

elements.startNumber.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    applyStartingNumber();
  }
});

document.querySelector("#numberingButton").addEventListener("click", applyStartingNumber);
elements.addRowButton.addEventListener("click", addRowToCurrentDocument);
elements.compactToggle.addEventListener("click", () => {
  compactMode = !compactMode;
  tempExpanded = false;
  persistCompactMode();
  renderCurrentDocument();
});

// v129：折叠操作浮窗——手动展开后点它收起，回到每页最多 25 行
if (elements.floatCollapse) {
  elements.floatCollapse.addEventListener("click", () => {
    tempExpanded = false;
    renderCurrentDocument();
  });
}

elements.tableHead.addEventListener("click", async (event) => {
  if (!event.target.closest(".bottom50-copy-head")) {
    return;
  }
  event.preventDefault();
  const archiveDocument = documents[currentIndex];
  const value = latestBottom50Value(archiveDocument);
  if (!value) {
    showToast("当前页还没有 50大底号码可复制");
    return;
  }
  const ok = await copyTextToClipboard(value);
  showToast(ok
    ? `已复制 50大底（${value.split(/[,，、\s]+/).filter(Boolean).length} 组号码）`
    : "复制失败，请手动选中单元格复制");
});
elements.tableHead.addEventListener("input", (event) => {
  const input = event.target.closest(".column-input");
  const archiveDocument = documents[currentIndex];
  if (!input || !archiveDocument) {
    return;
  }
  const authorLevelNow = authorLevel(archiveDocument.id, input.value);
  input.classList.toggle("is-chenhua-author",
    authorLevelNow === "chenhua" || authorLevelNow === "red");
  input.classList.toggle("is-author-streak-yellow", authorLevelNow === "yellow");
  input.classList.toggle("is-author-retired", isAuthorRetired(archiveDocument.id, input.value));
  const groupInput = input.closest(".group-input");
  if (groupInput) {
    // 作者名一行管三列：改名字时把 百 / 十 / 个 三列一起改名，采集映射才跟得上
    const group = Number(groupInput.dataset.group);
    const base = groupInput.value.replace(/\s+/g, " ").slice(0, MAX_COLUMN_NAME_LENGTH - 1).trim()
      || `作者${group + 1}`;
    archiveDocument.positionLabels.forEach((label, offset) => {
      const columnIndex = 1 + group * 3 + offset;
      if (columnIndex < archiveDocument.columns.length) {
        archiveDocument.columns[columnIndex] = `${base}${label}`;
        queueCloudColumnEdit(archiveDocument, columnIndex);
      }
    });
    return;
  }
  const columnIndex = Number(input.dataset.columnIndex);
  const value = input.value.replace(/\s+/g, " ").slice(0, MAX_COLUMN_NAME_LENGTH);
  archiveDocument.columns[columnIndex] = value.trim() || `字段 ${columnIndex + 1}`;
  queueCloudColumnEdit(archiveDocument, columnIndex);
});

elements.tableHead.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.target.closest(".column-input")) {
    event.preventDefault();
    event.target.blur();
  }
});

elements.tableHead.addEventListener("change", async (event) => {
  const input = event.target.closest(".column-input");
  if (!input) {
    return;
  }
  const archiveDocument = documents[currentIndex];
  const columnIndex = Number(input.dataset.columnIndex);
  if (archiveDocument && Number.isInteger(columnIndex)) {
    // 与逐字输入共用同一套去抖，失焦后只留一条最终值
    queueCloudColumnEdit(archiveDocument, columnIndex);
  }
  // S8 杀号公式页：表头就是公式，改完立即记账 + 按新公式重算结果
  const formulas = archiveDocument?.ssqFormulas;
  if (archiveDocument && Array.isArray(formulas?.formulas)) {
    const formula = formulas.formulas.find((f) => Number(f.column) === columnIndex);
    if (formula) {
      let text = String(archiveDocument.columns[columnIndex] || "").trim();
      if (!text || text.startsWith("字段 ")) {
        // 清空公式表头 = 恢复标准公式
        text = "";
        archiveDocument.columns[columnIndex] = formula.name;
      }
      const map = loadCustomFormulaMap();
      map.pages = map.pages || {};
      const pageMap = map.pages[archiveDocument.id] || {};
      if (text && text !== formula.name) {
        pageMap[String(columnIndex)] = text;
        map.pages[archiveDocument.id] = pageMap;
      } else {
        // 改回原名（或清空）就恢复标准公式
        delete pageMap[String(columnIndex)];
        if (Object.keys(pageMap).length) {
          map.pages[archiveDocument.id] = pageMap;
        } else {
          delete map.pages[archiveDocument.id];
        }
      }
      saveCustomFormulaMap(map);
      try {
        await applySsqDerivedFeed({});
      } catch (error) {
        // 重算失败不影响保存流程
      }
    }
  }
  elements.tableTitle.textContent = `${documents[currentIndex].title} · 表格内容`;
  dirty = !(await persistDocumentsNow(documents));
  if (!dirty) {
    setBanner("");
  }
  updateSaveStatus();
  renderCurrentDocument();
});
elements.tableBody.addEventListener("click", async (event) => {
  const bottom50Copy = event.target.closest(".bottom50-copy");
  if (bottom50Copy) {
    event.preventDefault();
    const rowIndex = Number(bottom50Copy.dataset.rowIndex);
    const columnIndex = Number(bottom50Copy.dataset.columnIndex);
    const input = bottom50Copy.parentElement?.querySelector(".cell-input");
    const value = String(input?.value ?? "").trim();
    const ok = await copyTextToClipboard(value);
    showToast(ok
      ? `已复制第 ${documents[currentIndex]?.rows?.[rowIndex]?.[0] ?? rowIndex + 1} 期 50大底`
      : "复制失败，请手动选中单元格复制");
    return;
  }
  const markButton = event.target.closest(".cell-mark");
  if (markButton) {
    event.preventDefault();
    const archiveDocument = documents[currentIndex];
    if (!archiveDocument) {
      return;
    }
    const marks = ensureMarks(archiveDocument);
    const rowIndex = Number(markButton.dataset.rowIndex);
    const columnIndex = Number(markButton.dataset.columnIndex);
    const current = marks?.[rowIndex]?.[columnIndex] ?? "";
    const next = MARK_ORDER[(MARK_ORDER.indexOf(current) + 1) % MARK_ORDER.length];
    marks[rowIndex][columnIndex] = next;
    recordManualMark(archiveDocument, rowIndex, columnIndex, next);   // v168：手工判定记账
    queueCloudEdit({
      pageId: archiveDocument.id,
      rowIndex,
      columnIndex,
      value: next,
      kind: "mark",
      note: String(archiveDocument.rows[rowIndex]?.[0] ?? ""),
    });

    const cell = markButton.parentElement;
    // 统计项：手动标记为空时回到自动判定，显示状态取「手动 || 自动」
    const isStatistics = markButton.classList.contains("is-stat-mark");
    const autoVerdict = isStatistics ? (markButton.dataset.auto || "") : "";
    const effective = isStatistics ? (next || autoVerdict) : next;
    cell.classList.toggle("is-mark-right", effective === MARK_RIGHT);
    cell.classList.toggle("is-mark-wrong", effective === MARK_WRONG);
    markButton.dataset.state = effective;
    markButton.dataset.manual = next;
    if (isStatistics) {
      markButton.classList.toggle("is-auto", Boolean(autoVerdict) && !next);
    }
    refreshStreakLostInPlace(archiveDocument);
    markButton.textContent = effective === MARK_RIGHT ? "✓" : effective === MARK_WRONG ? "✕" : "";
    markButton.title = isStatistics
      ? `统计项对错：${markStateLabel(effective)}${autoVerdict ? `（自动判定 ${markStateLabel(autoVerdict)}）` : ""}；点击切换：对 → 错 → 自动`
      : "点击切换：对 → 错 → 未标记";
    markButton.setAttribute(
      "aria-label",
      `第 ${rowIndex + 1} 行「${archiveDocument.columns[columnIndex]}」对错标记，当前${markStateLabel(effective)}`,
    );

    dirty = !(await persistDocumentsNow(documents));
    if (!dirty) {
      setBanner("");
    }
    updateSaveStatus();
    return;
  }

  if (event.target.closest(".compact-gap")) {
    // v129：点折叠条是「这一次想看全」，只临时展开、不改用户保存的 25 行偏好；
    // 收起用数据行下方的折叠浮窗（或右上角按钮），刷新 / 切页后自动回到日常 25 行。
    tempExpanded = true;
    renderCurrentDocument();
  }
});
// 浮窗覆盖整张表（表头列名/组名 + 表体格子）：表格压窄时列名同样会被截断
elements.dataTable.addEventListener("pointerover", (event) => {
  if (event.pointerType === "touch") {
    return;
  }
  const cell = event.target.closest?.("td, th");
  if (!cell) {
    return;
  }
  scheduleCellTip(cell);
});

elements.dataTable.addEventListener("pointerout", (event) => {
  // 换格时先收起旧浮窗，避免两个浮窗叠在一起
  const to = event.relatedTarget;
  if (to && to.closest?.("td, th")) {
    hideCellTip();
  }
});

elements.dataTable.addEventListener("pointerleave", hideCellTip);

// 点按/键盘聚焦单元格时同样浮出完整数据（触屏没有悬停，聚焦是主要入口）
elements.dataTable.addEventListener("focusin", (event) => {
  const input = event.target.closest?.(".cell-input, .column-input");
  if (!input) {
    return;
  }
  scheduleCellTip(input.closest("td, th"));
});
elements.dataTable.addEventListener("focusout", hideCellTip);
// 正在打字/改列名时收起浮窗，别挡住自己输入
elements.dataTable.addEventListener("input", hideCellTip);

elements.tableScroll.addEventListener("scroll", hideCellTip, { passive: true });
window.addEventListener("scroll", hideCellTip, { passive: true });
window.addEventListener("resize", () => {
  hideCellTip();
  const archiveDocument = documents[currentIndex];
  if (archiveDocument && isSplitPositionDocument(archiveDocument)) {
    applySplitColumnSizing(archiveDocument, statisticsColumns(archiveDocument).length);
  }
});

elements.zoomOutButton.addEventListener("click", () => {
  pageZoom = Math.max(0.7, Math.round((pageZoom - 0.1) * 10) / 10);
  updatePageZoom();
});
elements.zoomInButton.addEventListener("click", () => {
  pageZoom = Math.min(1.5, Math.round((pageZoom + 0.1) * 10) / 10);
  updatePageZoom();
});
elements.zoomResetButton.addEventListener("click", () => {
  pageZoom = 1;
  updatePageZoom();
});
elements.fullscreenButton.addEventListener("click", toggleFullscreen);
document.addEventListener("fullscreenchange", updateFullscreenButton);

elements.tableBody.addEventListener("input", async (event) => {
  const input = event.target.closest(".cell-input");
  if (!input) {
    return;
  }
  const rowIndex = Number(input.dataset.rowIndex);
  const columnIndex = Number(input.dataset.columnIndex);
  const archiveDocument = documents[currentIndex];
  if (isStatisticsColumn(archiveDocument, columnIndex)) {
    return; // 统计列是自动汇总值，只读
  }
  archiveDocument.rows[rowIndex][columnIndex] = input.value;
  recordManualCell(archiveDocument, rowIndex, columnIndex, input.value);   // v168：手工录入记账
  queueCloudEdit({
    pageId: archiveDocument.id,
    rowIndex,
    columnIndex,
    value: input.value,
    kind: "cell",
    note: String(archiveDocument.rows[rowIndex][0] ?? ""),
  });
  // 手改开奖号后，当期及后续 5 行的重号集合要跟着变
  if (isSsqS1Document(archiveDocument)
    && columnIndex === (archiveDocument.ssqImport.openColumn ?? 1)) {
    refreshSsqBallOverlays(archiveDocument, rowIndex);
  }
  // 双色球胆码 / 多码杀号格手改后即时刷新逐球绿字覆盖层（号码保真不变）
  {
    const cell = input.closest("td");
    cell?.querySelector(".ssq-dan-hit-overlay")?.remove();
    const scope = ssqGreenScope(archiveDocument, columnIndex);
    if (!scope || !cell || !input.value) {
      cell?.classList.remove("has-chenhua-hit");
    } else {
      const issueTail = String(archiveDocument.rows[rowIndex][0] ?? "").replace(/\D/g, "").slice(-3);
      const tailKey = String(Number(issueTail));
      const drawnList = scope === "blue"
        ? (() => { const blue = ssqBlueByTail.get(issueTail) || ssqBlueByTail.get(tailKey); return blue ? [blue] : null; })()
        : (ssqDrawsByTail.get(issueTail) || ssqDrawsByTail.get(tailKey) || null);
      const hitOverlay = buildSsqHitOverlay(input.value, drawnList);
      if (hitOverlay) {
        appendGreenOverlay(cell, input, hitOverlay);
      } else {
        cell.classList.remove("has-chenhua-hit");
      }
    }
  }
  // S 系列导入页滚动缓冲：全表填满时删最早一行并刷新（行号会变，必须重渲染）
  if (maybeRollDocument(archiveDocument)) {
    dirty = !(await persistDocumentsNow(documents));
    renderCurrentDocument();
    return;
  }
  const marks = ensureMarks(archiveDocument);
  // 百十个分列页有 3 个统计列，改一格要把同一位的汇总一起刷新
  for (const entry of statisticsColumns(archiveDocument)) {
    const statistics = computeRowStatistics(archiveDocument.rows[rowIndex], archiveDocument, entry.index);
    archiveDocument.rows[rowIndex][entry.index] = statistics.text;
    const statInput = elements.tableBody.querySelector(
      `[data-row-index="${rowIndex}"][data-column-index="${entry.index}"]`,
    );
    if (statInput) {
      statInput.value = statistics.text;
      statInput.title = statistics.detail;
    }
    // 全站统计项（双色球+3D）：编辑后同步刷新中奖码逐码标绿覆盖层
    {
      const cell = statInput?.closest("td");
      cell?.querySelector(".stat-hit-overlay")?.remove();
      if (cell && statistics.text) {
        const issueTail = String(archiveDocument.rows[rowIndex][0] ?? "").replace(/\D/g, "").slice(-3);
        const statDraw = isSsqImportDocument(archiveDocument)
          ? ssqDrawsByTail.get(issueTail)
          : drawRecords.get(issueTail);
        const overlay = buildStatHitOverlay(statistics.text, archiveDocument, statDraw, entry);
        if (overlay) {
          appendGreenOverlay(cell, statInput, overlay);
        } else {
          cell.classList.remove("has-chenhua-hit");
        }
      }
    }
    const statCell = statInput?.closest("td");
    if (statCell && !isSsqDanDoc(archiveDocument)) {
      // 统计项有自己的对错按钮：有手动标记就用手动，否则跟随新的自动判定
      // S14 胆码统计格除外（绿字即判定，不再显示对错按钮）
      const manual = marks?.[rowIndex]?.[entry.index] ?? "";
      const effective = manual || statistics.verdict;
      const statMark = statCell.querySelector(".cell-mark");
      statCell.classList.toggle("is-mark-right", effective === MARK_RIGHT);
      statCell.classList.toggle("is-mark-wrong", effective === MARK_WRONG);
      if (statMark) {
        statMark.dataset.state = effective;
        statMark.dataset.auto = statistics.verdict || "";
        statMark.classList.toggle("is-auto", Boolean(statistics.verdict) && !manual);
        statMark.textContent = effective === MARK_RIGHT ? "✓" : effective === MARK_WRONG ? "✕" : "";
        statMark.title = `统计项对错：${markStateLabel(effective)}${statistics.verdict ? `（自动判定 ${markStateLabel(statistics.verdict)}）` : ""}；点击切换：对 → 错 → 自动`;
      } else if (statistics.text) {
        statCell.append(buildMarkButton({
          rowIndex,
          columnIndex: entry.index,
          columnName: archiveDocument.columns[entry.index],
          state: effective,
          manual,
          auto: statistics.verdict,
        }));
      }
    }
  }
  schedulePersist();
});

elements.tableBody.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") {
    return;
  }
  const input = event.target.closest(".cell-input");
  if (!input) {
    return;
  }
  const rowIndex = Number(input.dataset.rowIndex);
  const columnIndex = Number(input.dataset.columnIndex);
  const targetRow = event.shiftKey ? rowIndex - 1 : rowIndex + 1;
  const nextInput = elements.tableBody.querySelector(
    `[data-row-index="${targetRow}"][data-column-index="${columnIndex}"]`,
  );
  if (nextInput) {
    event.preventDefault();
    nextInput.focus();
    nextInput.select();
  }
});

elements.exportButton.addEventListener("click", () => {
  if (dirty && !window.confirm("备份将包含当前未保存的更改，继续下载吗？")) {
    return;
  }
  exportBackup();
});

elements.importButton.addEventListener("click", () => elements.backupFile.click());

// 同步前快照回补（2026-11-10 数据事故后新增）：只增不删的并集合并
elements.restoreSnapshotButton.addEventListener("click", async () => {
  try {
    const snapshots = await loadSnapshots();
    if (!snapshots.length) {
      showToast("本机没有同步前快照可恢复。");
      return;
    }
    const labels = snapshots
      .map((snapshot) => snapshot.key.replace("beforeSync:", "").slice(0, 16))
      .join("、");
    if (!window.confirm(
      `将把 ${snapshots.length} 份同步前快照的数据合并回表格（只增不删，不覆盖你已有的内容）：\n${labels}\n继续吗？`,
    )) {
      return;
    }
    await snapshotArchiveBeforeSync(); // 先给当前状态留一份快照，随时可回退
    let changedPages = 0;
    for (const snapshot of snapshots) {
      const before = JSON.stringify(documents);
      mergeSnapshotDocuments(documents, snapshot.payload?.documents || []);
      if (JSON.stringify(documents) !== before) {
        changedPages += 1;
      }
    }
    dirty = !(await persistNow());
    renderCurrentDocument();
    showToast(changedPages
      ? `快照数据已合并回表格（${changedPages} 份快照带来了新内容）。建议点一次「立即同步」上传。`
      : "快照里没有比本机更多的数据。");
  } catch (error) {
    showToast(`快照恢复失败：${error.message}`);
  }
});

elements.backupFile.addEventListener("change", async () => {
  const [file] = elements.backupFile.files;
  if (!file) {
    return;
  }
  try {
    await importBackup(file);
  } catch (error) {
    showToast(error.message);
  } finally {
    elements.backupFile.value = "";
  }
});

window.addEventListener("pagehide", () => {
  if (!dirty) {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(backupPayload(documents)));
  } catch (error) {
    // 浏览器关闭时无法提示，第二天可从本机数据库或备份恢复
  }
});

window.addEventListener("beforeunload", (event) => {
  if (dirty) {
    event.preventDefault();
    event.returnValue = "";
  }
});

// v179：URL hash 直达页码（#p23 = 第 23 页）。供逐页屏幕核验与分享定位；
// 无 hash 时保持原「记住上次页面」行为，不改变既有习惯。
function applyHashPage() {
  const match = /^#p(\d+)(?:@(\d{3}))?$/.exec(window.location.hash || "");
  if (!match) return;
  const page = Number(match[1]);
  const issue = match[2] || "";
  if (page < 1 || page > documents.length) return;
  let rowIndex = null;
  if (issue) {
    rowIndex = (documents[page - 1].rows || []).findIndex(
      (row) => String(row[0] || "").trim().padStart(3, "0") === issue);
    if (rowIndex < 0) rowIndex = null;
  }
  openDocument(page - 1, rowIndex);
  if (rowIndex !== null) {
    // 指定期号时展开全部行并重新渲染，保证目标期可见（核验用）。
    tempExpanded = true;
    renderCurrentDocument(rowIndex);
  }
}
window.addEventListener("hashchange", applyHashPage);
start().then(applyHashPage);
