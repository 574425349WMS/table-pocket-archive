#!/bin/bash
# 一条命令出结论：语法 → 单元测试 → 解析回归 → 版本一致性 → 数据完整性
# 用法：bash scripts/verify.sh
set -u
cd "$(dirname "$0")/.." || exit 1

# 所有测试一律把「源计时」写到临时文件，禁止污染生产比对数据
export DRAW_SOURCE_TIMES="${TMPDIR:-/tmp}/verify-source-times.json"
printf '{}' > "$DRAW_SOURCE_TIMES"

FAIL=0
step() { printf "\n\033[1m%s\033[0m\n" "$1"; }
ok()   { printf "  ✓ %s\n" "$1"; }

# 〔历史基线〕（2026-11-16 用户授权「通过」）
# 这些检查写死了期号/逐字快照/当时未开奖的状态，随数据演进自然失效（129 期已开奖、
# 131 期已出号、当期 306 数据在长）。断言全部保留作绊线，但单独计数为「历史基线失败」，
# 不再计入新增失败；退出码只看新增失败。已知代价：基线项内部若混入新回归会被遮蔽，
# 因此基线名单要定期清账（修一个删一个）。
BASELINE_LABELS=(
  "shape 测试"            # 含「前 30 页逐字未变」快照（306 期数据在长，快照必然失效）
  "shape-header 测试"     # 第 31 页表头快照，随当期数据演进失效
  "import-s 测试"         # 含「前 31 页逐字未变」快照
  "ssq-s1 测试"           # 写死 latest=2026128
  "ssq-s9-s10 测试"       # S8-1..4 写死 129 行判定全空
  "ssq-s8 测试"           # S8 写死 129 行全空
  "ssq-s4-s5 测试"        # S4/S5 写死 129 行（未开奖）全空
  "ssq-s6-s7 测试"        # S6/S7 写死判定总数 168/147 + 129 行全空
  "group-lines 测试"      # S9-1 表头判定依赖当期数据状态
  "红球定胆作者表"         # 写死「131 期未开奖」
  "杀红两档策略页重建审计"  # 12-20 起：策略2冻结历史码(110期02等)对当前源页溯源，源页滚动后必然失效；号码保真禁止改历史码
  "第74–83页杀红合并审计"  # 12-20 S13重排后：交稿库滚动到146期，历史号码溯源覆盖率<90%属时点漂移；号码保真以逐格0差异为准（另由 fix_s13_sync 保真闸门守）
)
BASELINE_FAIL=0
bad()  {
  local label="$1" known=""
  local l
  for l in "${BASELINE_LABELS[@]}"; do
    [ "$label" = "$l" ] && known=1 && break
  done
  if [ -n "$known" ]; then
    printf "  ✗〔历史基线〕%s\n" "$label"
    BASELINE_FAIL=$((BASELINE_FAIL + 1))
  else
    printf "  ✗ %s\n" "$label"
    FAIL=$((FAIL + 1))
  fi
}

step "1/5 语法检查"
node --check app.js && ok "app.js" || bad "app.js 语法错误"
python3 - <<'PY' && ok "python 脚本" || bad "python 脚本语法错误"
import ast, pathlib, sys
bad = []
for f in pathlib.Path("scripts").glob("*.py"):
    try:
        ast.parse(f.read_text())
    except SyntaxError as e:
        bad.append(f"{f}: {e}")
print("\n".join(bad))
sys.exit(1 if bad else 0)
PY

step "2/5 前端单元测试"
node tests/test-btg3.js >/dev/null 2>&1 && ok "btg3 分列页/统计" || { node tests/test-btg3.js | tail -5; bad "btg3 测试"; }
node tests/test-recommend-hits.js >/dev/null 2>&1 && ok "推荐号逐位标绿（百十个位）" || { node tests/test-recommend-hits.js | tail -6; bad "逐位标绿测试"; }
node tests/test-statmark.js >/dev/null 2>&1 && ok "统计项对错按钮" || { node tests/test-statmark.js | tail -5; bad "statmark 测试"; }
node tests/test-stat-hit.js >/dev/null 2>&1 && ok "全站统计项中奖码逐码绿字" || { node tests/test-stat-hit.js | tail -6; bad "统计项绿字测试"; }
node tests/test-p46-dan-green.js >/dev/null 2>&1 && ok "第46页定胆公式中奖数字逐码绿字" || { node tests/test-p46-dan-green.js | tail -6; bad "第46页绿字测试"; }
node tests/test-all-green.js >/dev/null 2>&1 && ok "全站中奖数字逐码绿字（3D全站口径+醒目绿样式）" || { node tests/test-all-green.js | tail -8; bad "全站绿字测试"; }
node tests/test_cell_tip.js >/dev/null 2>&1 && ok "窄列浮窗（表体 + 表头全部截断格）" || { node tests/test_cell_tip.js | tail -8; bad "cell-tip 测试"; }
node tests/test-form.js >/dev/null 2>&1 && ok "形态页对错判定" || { node tests/test-form.js | tail -6; bad "form 测试"; }
node tests/test-compact.js >/dev/null 2>&1 && ok "日常 25 行折叠" || { node tests/test-compact.js | tail -8; bad "compact 测试"; }
node tests/test-layout-migration.js >/dev/null 2>&1 && ok "版式迁移只跑一次（存档保留 layout/structureVersion）" || { node tests/test-layout-migration.js | tail -8; bad "版式迁移测试"; }
node tests/test-streak.js >/dev/null 2>&1 && ok "第 20 页连错≥4 红字" || { node tests/test-streak.js | tail -8; bad "streak 测试"; }
node tests/test-shape.js >/dev/null 2>&1 && ok "第 31 页质合形态打对号" || { node tests/test-shape.js | tail -8; bad "shape 测试"; }
node tests/test-shape-header.js >/dev/null 2>&1 && ok "第 31 页 WPS 分组表头与对号" || { node tests/test-shape-header.js | tail -8; bad "shape-header 测试"; }
node tests/test-import-s.js >/dev/null 2>&1 && ok "S1–S10 导入页（17 页 / 编号105 / 滚动 / S10-1 重复号统计）" || { node tests/test-import-s.js | tail -10; bad "import-s 测试"; }
node tests/test-wps-layout.js >/dev/null 2>&1 && ok "WPS 忠实布局 + 双色球红球位序" || { node tests/test-wps-layout.js | tail -10; bad "wps-layout 测试"; }
node tests/test-ssq-s1.js >/dev/null 2>&1 && ok "S1 历史开奖 / 前 5 期重号标红 / 增量同步" || { node tests/test-ssq-s1.js | tail -10; bad "ssq-s1 测试"; }
node tests/test-ssq-s9-s10.js >/dev/null 2>&1 && ok "S9 三栏目 / S10 专家三胆 增量同步与判定" || { node tests/test-ssq-s9-s10.js | tail -10; bad "ssq-s9-s10 测试"; }
node tests/test-ssq-s2-s3.js >/dev/null 2>&1 && ok "S2 分组计数 / S3 跨度预测派生同步" || { node tests/test-ssq-s2-s3.js | tail -10; bad "ssq-s2-s3 测试"; }
python3 tests/test_ssq_span_anchor.py >/tmp/verify_spananchor.log 2>&1 && ok "S3 首行锚点（105 行用 104 期跨度）" || { tail -8 /tmp/verify_spananchor.log; bad "S3 首行锚点"; }
node tests/test-ssq-s8.js >/dev/null 2>&1 && ok "S8 杀号公式（可编辑换公式重算）" || { node tests/test-ssq-s8.js | tail -10; bad "ssq-s8 测试"; }
node tests/test-ssq-s4-s5.js >/dev/null 2>&1 && ok "S4 分区统计 / S5 间隔与四分区断" || { node tests/test-ssq-s4-s5.js | tail -10; bad "ssq-s4-s5 测试"; }
node tests/test-ssq-s6-s7.js >/dev/null 2>&1 && ok "S6 位数除4余数 / S7 重复码位置" || { node tests/test-ssq-s6-s7.js | tail -10; bad "ssq-s6-s7 测试"; }
node tests/test-column-edits.js >/dev/null 2>&1 && ok "用户列名改动本机保护（云同步不冲掉）" || { node tests/test-column-edits.js | tail -10; bad "column-edits 测试"; }
node tests/test-cloud-verdict-restore.js >/dev/null 2>&1 && ok "图带页判定云端优先（本机旧判定不盖云端修正）" || { node tests/test-cloud-verdict-restore.js | tail -10; bad "cloud-verdict-restore 测试"; }
node tests/test-numbering-window-stale.js >/dev/null 2>&1 && ok "本机旧编号窗口整页让位云端（第69页320起旧存档不再盖105起）" || { node tests/test-numbering-window-stale.js | tail -10; bad "编号窗口陈旧测试"; }
# v277 永久根治：启动链路无条件自检编号窗口陈旧页（不依赖版本号），堵住 cloudNeedsSync 版本不变时同步永不触发的盲区。
node tests/test-heal-stale-numbering-boot.js >/dev/null 2>&1 && ok "启动链路编号窗口陈旧自检（不依赖版本号，与mergeWithCloud同口径）" || { node tests/test-heal-stale-numbering-boot.js | tail -10; bad "启动链路编号窗口陈旧自检测试"; }
node tests/test-heal-stale-formula-pages.js >/dev/null 2>&1 && ok "启动链路系统公式页汇总列陈旧自检（第46页旧存档覆盖根治）" || { node tests/test-heal-stale-formula-pages.js | tail -10; bad "系统公式页陈旧自检测试"; }
# 第69页杀蓝5/10 提前一期预测行（2026-12-22 曲扬定，与72/73口径一致）：预测行判定留空、历史已开奖行保真。
node tests/test-killblue-forecast-row.js >/dev/null 2>&1 && ok "杀蓝预测行口径（147预测判定留空/146历史保真）" || { node tests/test-killblue-forecast-row.js | tail -10; bad "杀蓝预测行口径测试"; }
node tests/test-system-verdicts.js >/dev/null 2>&1 && ok "普通页系统判定基线优先（第23页财运同类残留不再复现）" || { node tests/test-system-verdicts.js | tail -10; bad "system-verdicts 测试"; }
node tests/test-column-winrate.js >/dev/null 2>&1 && ok "表头胜率小标（已判定分母/第36页跳过/3D与双色球覆盖）" || { node tests/test-column-winrate.js | tail -10; bad "column-winrate 测试"; }
node tests/test-author-colors.js >/dev/null 2>&1 && ok "作者名颜色独立于开奖号链路（云端失败仍上色）" || { node tests/test-author-colors.js | tail -10; bad "author-colors 测试"; }
node tests/test-future-verdicts.js >/dev/null 2>&1 && ok "未开奖期残留判定清洗（未来期无虚假对号）" || { node tests/test-future-verdicts.js | tail -10; bad "future-verdicts 测试"; }
node tests/test-manual-ledger.js >/dev/null 2>&1 && ok "手工账本+云端基线对账（根治浏览器数据残留，号码保真/公式页幽灵行/幂等）" || { node tests/test-manual-ledger.js | tail -12; bad "manual-ledger 测试"; }
node tests/test-orphan-verdicts.js >/dev/null 2>&1 && ok "空号码却有判定残留逐格清理（§76 通用机制）" || { node tests/test-orphan-verdicts.js | tail -10; bad "orphan-verdicts 测试"; }
node tests/probe-residual-e2e.js >/dev/null 2>&1 && ok "残留清除端到端探针（35万格注入零遗漏）" || { node tests/probe-residual-e2e.js | tail -8; bad "residual-e2e 探针"; }
node tests/render-probe-s6s7.js >/dev/null 2>&1 && ok "S6/S7 marks-only 页渲染探针（清空存档自愈后判定符号可见）" || { node tests/render-probe-s6s7.js | tail -8; bad "s6s7 渲染探针"; }
python3 scripts/fetch_3d_test_numbers.py --self-test >/dev/null 2>&1 && python3 scripts/group3_predictor.py --self-test >/dev/null 2>&1 && ok "试机号解析+组三判定引擎自测（927×168样例/0当1/防误判）" || { python3 scripts/group3_predictor.py --self-test | tail -8; bad "组三引擎自测"; }
# 12-06 三档杀红页：v1 曾把胜率比率当命中数致公式权重恒 0、012 路热路
# most_common 并列受哈希种子影响致跨进程榜单漂移。两道闸门锁死口径与确定性。
python3 scripts/ssq_kill_optimizer.py --self-test >/tmp/verify_killopt.log 2>&1 && ok "三档杀红引擎（92信号/超几何基线/确定性）" || { tail -8 /tmp/verify_killopt.log; bad "三档杀红引擎自测"; }
python3 scripts/ssq_kill_build_page.py --audit >/tmp/verify_killpage.log 2>&1 && ok "三档杀红页落盘号码与引擎逐格一致" || { tail -12 /tmp/verify_killpage.log; bad "三档杀红页与引擎漂移（需 --refresh）"; }
# 12-07 长周期胜率闸门：36 期样本功效不足，引入官网 1000 期（2020028-2026140），
# 发现集/复制集分离 + Bonferroni + 时序置换。防止再有人用小样本挑优冒充胜率，
# 也防止 46/47 生产公式被过拟合候选替换。样本在 data/research/，不进发布白名单。
python3 scripts/ssq_long_horizon.py --guard >/tmp/verify_horizon.log 2>&1 && ok "长周期胜率闸门（1000期/0条Bonferroni显著/挑优衰减/杀蓝证伪）" || { tail -12 /tmp/verify_horizon.log; bad "长周期胜率闸门（需复核样本或结论）"; }
# 12-07 胜率最大化穷尽搜索：2098 期官网样本 + 39238 条公式候选 + 12 特征
# 逻辑回归 + 18 组集成 + 时序置换。锁死「无显著可复制 edge」结论，防止再用
# 小样本挑优或未证伪的漂亮负 z 冒充胜率，也防止 46/47 生产公式被过拟合替换。
python3 scripts/ssq_maximize.py --self-test >/tmp/verify_maximize_self.log 2>&1 && ok "最大化搜索自测（无前视双向验证/kb与生产kill_ball一致）" || { tail -8 /tmp/verify_maximize_self.log; bad "最大化搜索自测"; }
python3 scripts/ssq_maximize.py --guard >/tmp/verify_maximize.log 2>&1 && ok "胜率最大化闸门（2098期/39238候选/0条Bonferroni显著/L2+L4置换证伪）" || { tail -12 /tmp/verify_maximize.log; bad "胜率最大化闸门（结论或样本已变，须复核）"; }
# 12-07 46/47 重构裁决闸门：三路独立分析+配对Bootstrap CI 下界≤0，锁死
# 「换公式不构成可证伪提升」，防止挑优噪声替换生产公式、破坏第69页141锁定榜。
python3 scripts/ssq_kill_rebuild_guard.py >/tmp/verify_killrebuild.log 2>&1 && ok "46/47重构裁决闸门（配对CI下界≤0/不替换/141锁定榜保护）" || { tail -12 /tmp/verify_killrebuild.log; bad "46/47重构裁决闸门"; }
# 12-07 曲扬定：新26条落第71/72页观察页，前70页零改动，观察141/142/143三期后再定。
python3 scripts/ssq_kill_rebuild_pages.py --self-test >/tmp/verify_rebuildpages.log 2>&1 && ok "新26条观察页自测（12/14条/16/19列/141未判/逐格判定）" || { tail -8 /tmp/verify_rebuildpages.log; bad "新26条观察页自测"; }
python3 scripts/ssq_kill_rebuild_pages.py --audit >/tmp/verify_rebuildpagesaudit.log 2>&1 && ok "新26条第71/72页落盘审计（顺序/逐格/版本五处）" || { tail -12 /tmp/verify_rebuildpagesaudit.log; bad "新26条第71/72页落盘审计"; }
# 12-08 曲扬定：阶段窗口反向拟合结果落第73/74页观察页，前72页零改动。
python3 scripts/ssq_stage_fit_pages.py --self-test >/tmp/verify_stagepages.log 2>&1 && ok "阶段拟合观察页自测（逐期号码/逐格判定/首列错号=拟合最优/表头=完整公式）" || { tail -8 /tmp/verify_stagepages.log; bad "阶段拟合观察页自测"; }
python3 scripts/ssq_stage_fit_pages.py --audit >/tmp/verify_stagepagesaudit.log 2>&1 && ok "阶段拟合第73/74页落盘审计（74页总数/前72页零改/顺序/版本五处/无75页残留）" || { tail -12 /tmp/verify_stagepagesaudit.log; bad "阶段拟合第73/74页落盘审计"; }
# 12-11 曲扬定：cmw163 文章源依次提取杀三红/杀四红/杀五红，第 74 页后新增 75–79 页，版式照第 55 页。
python3 scripts/fetch_ssq_kill_red.py --self-test >/tmp/verify_killredfetch.log 2>&1 && ok "S11杀红取数自测（五种正文写法/作者兜底/当期无开奖号）" || { tail -8 /tmp/verify_killredfetch.log; bad "S11杀红取数自测"; }
python3 scripts/ssq_kill_red_build_pages.py --self-test >/tmp/verify_killredbuild.log 2>&1 && ok "S11杀红建页自测（判定/连错4连排除/分页布局/元数据）" || { tail -8 /tmp/verify_killredbuild.log; bad "S11杀红建页自测"; }
python3 scripts/ssq_kill_red_merge_pages.py --self-test >/tmp/verify_merge_self.log 2>&1 && ok "杀红合并排序自测（kill-red3判定/在更优先停更沉底/未开奖不算停更/8位分页/指纹敏感）" || { tail -8 /tmp/verify_merge_self.log; bad "杀红合并排序自测"; }
python3 scripts/fetch_ssq_kill_red_97654.py --self-test >/tmp/verify_s12fetch.log 2>&1 && ok "S12杀红取数自测（97654 正误两套判词/栏目名提取/连错跳过未开奖）" || { tail -8 /tmp/verify_s12fetch.log; bad "S12杀红取数自测"; }
python3 scripts/ssq_kill_red_97654_build_pages.py --self-test >/tmp/verify_s12build.log 2>&1 && ok "S12杀红建页自测（判定/布局/正文解析）" || { tail -8 /tmp/verify_s12build.log; bad "S12杀红建页自测"; }
python3 scripts/ssq_kill_red_merge_pages.py --audit >/tmp/verify_merge_audit.log 2>&1 && ok "第74–83页杀红合并审计（页序/作者唯一/号码指纹零改动/判定与开奖复算/排序单调/统计列/版本五处）" || { tail -20 /tmp/verify_merge_audit.log; bad "第74–83页杀红合并审计"; }
# 12-16 曲扬定：ydniu/ssqzj 新源并入杀红跨页合并（含新增杀六红类），S14 后移。
python3 scripts/fetch_ssq_kill_red_ydniu.py --self-test >/tmp/verify_ydniu.log 2>&1 && ok "ydniu杀红取数自测（三专题/三四五六码/杀蓝过滤/最大连错）" || { tail -8 /tmp/verify_ydniu.log; bad "ydniu杀红取数自测"; }
python3 scripts/fetch_ssq_kill_red_ydniu.py --audit >/tmp/verify_ydniuaudit.log 2>&1 && ok "ydniu杀红交稿库审计（三/五/六红号码合法）" || { tail -8 /tmp/verify_ydniuaudit.log; bad "ydniu杀红交稿库审计"; }
python3 scripts/fetch_ssq_dan_ssqzj.py --self-test >/tmp/verify_ssqzj.log 2>&1 && ok "ssqzj专家页自测（三类正文解析/杀胆判定）" || { tail -8 /tmp/verify_ssqzj.log; bad "ssqzj专家页自测"; }
# 12-16 曲扬定：97654/800820 新源重复淘汰+只取新增并入 S13（§67/§68）
python3 scripts/fetch_ssq_kill_red_800820.py --self-test >/tmp/verify_820fetch.log 2>&1 && python3 scripts/fetch_ssq_kill_red_800820.py --audit >/tmp/verify_820audit.log 2>&1 && ok "800820杀红取数自测+交稿库审计（标题提作者/三四五分类/未开奖骨架）" || { tail -10 /tmp/verify_820audit.log; bad "800820杀红取数自测+审计"; }
python3 scripts/extend_ssq_kill_red_pages.py --self-test >/tmp/verify_extkr.log 2>&1 && python3 scripts/extend_ssq_kill_red_pages.py --audit >/tmp/verify_extkraudit.log 2>&1 && ok "杀红跨页扩展审计（S13含杀六红/编号连续/作者唯一）" || { tail -12 /tmp/verify_extkraudit.log; bad "杀红跨页扩展审计"; }
python3 scripts/daily_inspection_report.py --self-test >/tmp/verify_inspectreport.log 2>&1 && ok "每日巡检汇报自检（未填格逐页清单/3D缺口进待闭环）" || { tail -8 /tmp/verify_inspectreport.log; bad "每日巡检汇报自检"; }
python3 scripts/ssq_kill_tolerance.py --self-test >/tmp/verify_tolerance.log 2>&1 && ok "容错口径核算（超几何精确值/P69逐格交叉核对/只读）" || { tail -8 /tmp/verify_tolerance.log; bad "容错口径核算自测"; }
python3 scripts/order_3d_authors.py --self-test >/tmp/verify_authororder.log 2>&1 && ok "3D作者列排序（停更排末/rows与marks同步重排/幂等/杀跨杀尾分口径）" || { tail -8 /tmp/verify_authororder.log; bad "3D作者列排序自测"; }
python3 scripts/ssq_kill_strategy_page.py --audit >/tmp/verify_killstrategy.log 2>&1 && ok "杀红两档策略页重建审计（策略1=固定三作者/策略2=错码作者）" || { tail -8 /tmp/verify_killstrategy.log; bad "杀红两档策略页重建审计"; }
python3 scripts/merge_browser_edits.py --self-test >/tmp/verify_mergeedits.log 2>&1 && ok "云端手工编辑列序迁移（12-11重排后不串列）" || { tail -8 /tmp/verify_mergeedits.log; bad "云端手工编辑列序迁移"; }
python3 scripts/ssq_kill10_advance.py --audit >/tmp/verify_kill10adv.log 2>&1 && ok "杀10滚动补齐审计（引擎算码+判定本机重算+码保真）" || { tail -8 /tmp/verify_kill10adv.log; bad "杀10滚动补齐审计"; }
python3 scripts/reorder_3d.py --self-test >/tmp/verify_reorder3d.log 2>&1 && ok "3D常规综合重排（停更沉底为最高优先级/陈华豁免保留）" || { tail -8 /tmp/verify_reorder3d.log; bad "3D常规综合重排自测"; }
# 2026-12-11 曲扬定：第25页字母代号作者列整页排序（旧脚本把字母列当公式列跳过，从未排过）。
python3 scripts/order_bx_page.py --self-test >/tmp/verify_bxorder.log 2>&1 && ok "第25页BX字母作者列排序自测（字母列识别/三处同步/指纹零改/幂等）" || { tail -8 /tmp/verify_bxorder.log; bad "第25页BX排序自测"; }
# 2026-12-14 双色球胆码作者页（S14-1..N，三胆/五胆/七胆）：四源合并 + 淘汰排序 + 建页。
python3 scripts/fetch_ssq_dan_authors.py --self-test >/tmp/verify_dan.log 2>&1 && ok "胆码作者页解析自测（判定/分类/淘汰阈值/两站正文骨架）" || { tail -8 /tmp/verify_dan.log; bad "胆码作者页解析自测"; }
python3 scripts/fetch_ssq_dan_authors.py --audit >/tmp/verify_danaudit.log 2>&1 && ok "胆码作者页落盘审计（页数/作者卡/200行结构）" || { tail -8 /tmp/verify_danaudit.log; bad "胆码作者页落盘审计"; }
python3 scripts/fetch_ssq_dan_authors.py --weed-audit >/tmp/verify_danweed.log 2>&1 && ok "胆码页淘汰留空审计（空列保留/号码判定已清）" || { tail -8 /tmp/verify_danweed.log; bad "胆码页淘汰留空审计"; }
python3 scripts/merge_dan_pages.py --audit >/tmp/verify_danmerge.log 2>&1 && ok "胆码页合并审计（12位重排2页/无空列）" || { tail -8 /tmp/verify_danmerge.log; bad "胆码页合并审计"; }
# 12-16 曲扬定：ssqzj 胆码并入 S14（三/五/七胆重排，页面不够插页）。
python3 scripts/extend_ssq_dan_pages.py --self-test >/tmp/verify_extdan.log 2>&1 && python3 scripts/extend_ssq_dan_pages.py --audit >/tmp/verify_extdanaudit.log 2>&1 && ok "胆码跨页扩展审计（S14按类别重排/编号连续/无跨页重名）" || { tail -12 /tmp/verify_extdanaudit.log; bad "胆码跨页扩展审计"; }
python3 scripts/backfill_extended_authors.py --self-test >/tmp/verify_bfext.log 2>&1 && python3 scripts/backfill_extended_authors.py --audit >/tmp/verify_bfextaudit.log 2>&1 && ok "扩展页空作者列回填审计（S13/S14实名列均有号码）" || { tail -12 /tmp/verify_bfextaudit.log; bad "扩展页空作者列回填审计"; }
# 12-16 144期缺码事故闸门：S14 89-95页144期作者格号码/判定齐备 + 未开奖三种骨架解析回归。
python3 scripts/backfill_144_dan.py --self-test >/tmp/verify_bf144.log 2>&1 && python3 scripts/backfill_144_dan.py --audit >/tmp/verify_bf144audit.log 2>&1 && ok "144期S14缺码回填审计（89-95页号码=源站原文/判定齐备/只填空格）" || { tail -12 /tmp/verify_bf144audit.log; bad "144期S14回填审计"; }
# 12-16 145期整期全空事故闸门：通用按期回填脚本自测 + 145期落盘审计（池中有号码的作者格必填、号码=源站原文）。
python3 scripts/backfill_dan_issue.py --issue 145 --self-test >/tmp/verify_bf145.log 2>&1 && python3 scripts/backfill_dan_issue.py --issue 145 --audit >/tmp/verify_bf145audit.log 2>&1 && ok "145期S14按期回填审计（91-98页号码=源站原文/只填空格/未开奖判定留空）" || { tail -12 /tmp/verify_bf145audit.log; bad "145期S14回填审计"; }
python3 scripts/refresh_s14_pages.py --self-test >/tmp/verify_refs14.log 2>&1 && ok "S14胆码页自动采集回填编排自测（永久机制/池最新期读取）" || { tail -8 /tmp/verify_refs14.log; bad "S14自动回填编排自测"; }
python3 scripts/order_bx_page.py --audit >/tmp/verify_bxaudit.log 2>&1 && ok "第25页落盘审计（综合口径/迁移台账/11作者逐格指纹/统计列）" || { tail -12 /tmp/verify_bxaudit.log; bad "第25页落盘审计"; }
python3 scripts/ssq_rule_tracker.py --self-test >/tmp/verify_ruletracker.log 2>&1 && ok "杀号规则台账（三榜锁定/开奖前锁定/结算幂等/逐格一致）" || { tail -8 /tmp/verify_ruletracker.log; bad "杀号规则台账自测"; }
python3 scripts/ssq_kill_blue.py --self-test >/tmp/verify_killblue.log 2>&1 && ok "杀蓝5/10引擎（61-64页72作者/无前视/确定性/36期结构）" || { tail -8 /tmp/verify_killblue.log; bad "杀蓝引擎自测"; }
python3 scripts/ssq_kill_blue.py --audit >/tmp/verify_killblueaudit.log 2>&1 && ok "杀蓝第70页落盘与引擎逐格一致" || { tail -12 /tmp/verify_killblueaudit.log; bad "杀蓝第70页与引擎漂移"; }
# 12-07 作者机制重构：分组/连续/子策略/容错四层分析。闸门锁死无前视、
# 139期案例复现(并集10全对)、确定性、超几何基线；防止把前视挑优当预测力。
python3 scripts/ssq_author_engine.py --self-test >/tmp/verify_authorengine.log 2>&1 && ok "作者机制引擎自测（92信号/139案例/无前视/确定性）" || { tail -8 /tmp/verify_authorengine.log; bad "作者机制引擎自测"; }
# 12-07 四页统计法：当期重复杀号频次榜。闸门锚定 139 期统计法 Top10、141 期未开奖、
# 发现/复制隔离与超几何基线；防止流水线补稿后榜单口径漂移或被误当预测力。
python3 scripts/ssq_freq_stats.py --self-test >/tmp/verify_freqstats.log 2>&1 && ok "四页统计法自测（139期Top10/141未开奖/无前视/基线）" || { tail -8 /tmp/verify_freqstats.log; bad "四页统计法自测"; }
# 12-07 排名作者杀10：P46第1+P57第1-7，不足用上期错号作者补。闸门锚定
# 34期均可补足10号、补充/兜底角色不串、141未开奖、P46第1=B+5/P57第1=微笑。
python3 scripts/ssq_rank_author_kill.py --self-test >/tmp/verify_rankkill.log 2>&1 && ok "排名作者杀10自测（补足10号/上期错号优先/141未开奖）" || { tail -8 /tmp/verify_rankkill.log; bad "排名作者杀10自测"; }
# 12-07 底座作者杀红10/15：P57/P59前三打底 + 4-9位错号补位 + 剩余作者连错两期补位。
# 闸门锚定 66作者、34期×2档补足、补位条件逐条成立、底座6人、确定性与超几何基线；
# 只出报告不落生产，防止把兜底码或前视挑优当预测力。
python3 scripts/ssq_base_author_red_kill.py --self-test >/tmp/verify_basekill.log 2>&1 && ok "底座作者杀红自测（66作者/34期双档补足/补位条件/无前视）" || { tail -8 /tmp/verify_basekill.log; bad "底座作者杀红自测"; }
# 12-07 第69页三档杀红 vs 底座杀红对比：闸门锚定混合方案确定性、无无条件兜底、
# 141 出榜与生产同权重口径；同时锁住「124期后全错=程序错误」的证伪结论。
python3 scripts/ssq_red_kill_compare.py --self-test >/tmp/verify_redcompare.log 2>&1 && ok "杀红规则对比自测（混合方案确定性/无兜底/生产口径一致）" || { tail -8 /tmp/verify_redcompare.log; bad "杀红规则对比自测"; }
node tests/test-group3-display.js >/dev/null 2>&1 && ok "试机号小字+第27页判定列（派生列不落盘/按期号对齐）" || { node tests/test-group3-display.js | tail -10; bad "group3-display 测试"; }
node tests/test-directory-fold.js >/dev/null 2>&1 && ok "目录两段折叠（3D 段 / 双色球段，按属性分段）" || { node tests/test-directory-fold.js | tail -8; bad "directory-fold 测试"; }
node tests/test-last-page.js >/dev/null 2>&1 && ok "页面位置记忆（刷新停留原页）" || { node tests/test-last-page.js | tail -8; bad "last-page 测试"; }
node tests/test-group-lines.js >/dev/null 2>&1 && ok "分组/区边界线（组界列判定）" || { node tests/test-group-lines.js | tail -8; bad "group-lines 测试"; }
node tests/test-float-pager.js >/dev/null 2>&1 && ok "浮窗翻页器（页面中段左右各一 / 宽屏让槽不压数据 / 首末页隐藏）" || { node tests/test-float-pager.js | tail -10; bad "浮窗翻页器"; }
node tests/test-directory-keys.js >/dev/null 2>&1 && ok "SD/SSQ 目录分区入口（移出表格 / 功能分离 / 设计一体 / 翻页键下目录键）" || { node tests/test-directory-keys.js | tail -10; bad "SD/SSQ 目录入口"; }
node tests/test-float-pager-visibility.js >/dev/null 2>&1 && ok "浮窗翻页器醒目度（宽大高对比 / 边槽让位 / 响应式不淡出 / 目录键不重叠）" || { node tests/test-float-pager-visibility.js | tail -12; bad "浮窗翻页器醒目度"; }
node tests/test-unified-layout.js >/dev/null 2>&1 && ok "统一布局模式（数字主体 / 浮窗收纳 / 同源交互 / 绿码不回退）" || { node tests/test-unified-layout.js | tail -10; bad "统一布局模式"; }
python3 scripts/audit_number_layout.py >/dev/null 2>&1 && ok "全站数字列巡查（多数字隐藏浮窗 / 覆盖层无豁免 / 列直不堆叠）" || { python3 scripts/audit_number_layout.py | tail -12; bad "全站数字列巡查"; }
node tests/test-collapse-float.js >/dev/null 2>&1 && ok "折叠操作浮窗（数据行下方 / 点折叠条临时展开不改偏好 / 点浮窗手动收起 / 切页刷新自动回 25 行）" || { node tests/test-collapse-float.js | tail -10; bad "折叠操作浮窗"; }

node tests/test-safe-binding.js >/tmp/verify_safebinding.log 2>&1 && ok "安全绑定（分区按 category/id 判定，插页不漂移）" || { tail -10 /tmp/verify_safebinding.log; bad "安全绑定"; }
# 纯 AST 语法检查：py_compile 会写 __pycache__/*.pyc，会话内若已存在同名 pyc
# 会被文件策略拒绝覆盖（Operation not permitted），产生与代码无关的假失败。
python3 -c 'import ast,sys; [ast.parse(open(f,encoding="utf-8").read(),filename=f) for f in sys.argv[1:]]' \
  scripts/build_s_layouts.py scripts/fetch_ssq_daily.py scripts/import_s_docs.py \
  scripts/fetch_ssq_kill_authors.py scripts/import_ssq_kill_authors.py \
  scripts/cwl_draws.py scripts/fetch_daily.py scripts/fetch_ssq_history.py \
  scripts/draw_link.py scripts/draw_publish_check.py scripts/guard_manual_edits.py \
  scripts/apply_shape_marks.py scripts/sync_cz89_sd1.py scripts/push_live_snapshot.py \
  scripts/fill_missing_columns.py \
  scripts/fetch_ssq_blue_authors.py scripts/import_ssq_blue_authors.py \
  scripts/fetch_ssq_red_dan_authors.py scripts/import_ssq_red_dan_authors.py \
  scripts/judge_stat_columns.py \
  >/dev/null 2>&1 && ok "布局解析 / 开奖号 / 联动 / 导入脚本语法" || bad "Python 脚本语法"
zsh -n scripts/sync_pipeline.sh >/dev/null 2>&1 && ok "launchd 管道脚本语法" || bad "sync_pipeline.sh shell 语法错误（11-12 事故闸门）"
python3 tests/test_cwl_draws.py >/tmp/verify_cwl.log 2>&1 && ok "福彩官网开奖号解析（3D/双色球/坏数据拒绝）" || { tail -8 /tmp/verify_cwl.log; bad "福彩官网开奖号解析"; }
# 12-03 事故闸门：index.json 被写成测试夹具（1 条 2026305=123），
# 三个权威 --check 把已打的 right 误判为应留空、verify 假失败 6 项。
python3 scripts/heal_daily_index.py --self-test >/tmp/verify_index.log 2>&1 \
  && python3 scripts/heal_daily_index.py --check >>/tmp/verify_index.log 2>&1 \
  && ok "3D 开奖索引闸门（记录数/最新期/开奖号三项一致）" \
  || { tail -6 /tmp/verify_index.log; bad "3D 开奖索引闸门（疑似夹具覆盖或期号回退）"; }
python3 tests/test_bake_prediction_history.py && ok "3D 胆码自动判定（命中与未命中）" || bad "3D 胆码自动判定"
# 12-02 判定方向反转事故闸门：杀跨/杀尾/绝杀一码列必须与 judge_kill 口径一致
python3 scripts/rejudge_kill_direction.py --self-test >/tmp/verify_killdir.log 2>&1 \
  && python3 scripts/rejudge_kill_direction.py >>/tmp/verify_killdir.log 2>&1 \
  && grep -q "需重判 0 格" /tmp/verify_killdir.log \
  && ok "杀号专家列判定方向（12-02 反转事故闸门）" \
  || { tail -8 /tmp/verify_killdir.log; bad "杀号专家列判定方向反转"; }
# 12-02 P24 源站串位事故闸门：百十个SH 号码必须与已开奖权威原文逐格一致
python3 scripts/fix_p24_authority.py --self-test >/tmp/verify_p24.log 2>&1 \
  && python3 scripts/fix_p24_authority.py --check >>/tmp/verify_p24.log 2>&1 \
  && grep -q "待修正 0 格" /tmp/verify_p24.log \
  && ok "第24页百十个号码权威基线（12-02 源站串位事故闸门）" \
  || { tail -8 /tmp/verify_p24.log; bad "第24页百十个号码偏离权威基线"; }
# 12-03 陈华三胆事故闸门：cmw163 已停更（12-19 用户裁定），脚本保留修复能力，
# 无生产列时合法输出「合计需修正 0 期」；复更后自动恢复逐期校验。
python3 scripts/fix_chenhua_p4.py --self-test >/tmp/verify_p4chenhua.log 2>&1 \
  && python3 scripts/fix_chenhua_p4.py --check >>/tmp/verify_p4chenhua.log 2>&1 \
  && grep -q "合计需修正 0 期" /tmp/verify_p4chenhua.log \
  && ok "陈华三胆修复闸门（cmw163 停更合法跳过 / 复更自动恢复）" \
  || { tail -8 /tmp/verify_p4chenhua.log; bad "陈华三胆修复闸门失效"; }
# 12-04 陈华权威闸门（12-19 改单实例）：cmw163 停更删除后仅校验 800820 赌胆陈华，
# 禁止原串回退/站点串页/喂错值；cmw163 采集路径入记忆，复更再恢复双实例。
python3 scripts/guard_chenhua_authority.py --self-test >/tmp/verify_chenhua_guard.log 2>&1 \
  && python3 tests/test_chenhua_feed_guard.py >>/tmp/verify_chenhua_guard.log 2>&1 \
  && python3 scripts/guard_chenhua_authority.py --check >>/tmp/verify_chenhua_guard.log 2>&1 \
  && ok "陈华单实例权威闸门（12-04 串页根治 + 12-19 停更改单实例）" \
  || { tail -12 /tmp/verify_chenhua_guard.log; bad "陈华号码/站点偏离权威"; }
# 12-03 第11页南列（南辕北辙）事故闸门：311/320/323 必须与 swk 权威原文逐期一致
python3 scripts/fix_p11_tail1.py --self-test >/tmp/verify_p11tail1.log 2>&1 \
  && python3 scripts/fix_p11_tail1.py --check >>/tmp/verify_p11tail1.log 2>&1 \
  && grep -q "合计需修正 0 期" /tmp/verify_p11tail1.log \
  && ok "第11页南列权威基线（12-03 swk 事故闸门）" \
  || { tail -8 /tmp/verify_p11tail1.log; bad "第11页南列偏离权威基线"; }
# 12-02 全域逐数字核对闸门：号码层/结构/判定一致，真错必须为 0（DUP_ROW 源站重复已定性）
python3 scripts/audit_all_pages.py --self-test >/tmp/verify_audit.log 2>&1 \
  && { python3 scripts/audit_all_pages.py --json >/tmp/audit-result.json 2>/dev/null || true; } \
  && python3 -c "
import json
d=json.load(open('/tmp/audit-result.json'))
k=d['byKind']
assert k.get('AUTHORITY_NUM_MISMATCH',0)==0, k
assert k.get('JUDGE_MISMATCH',0)==0, k
assert k.get('MARK_NO_VALUE',0)==0, k
assert k.get('DUP_ID',0)==0 and k.get('ROW_WIDTH',0)==0 and k.get('MARK_WIDTH',0)==0, k
" >>/tmp/verify_audit.log 2>&1 \
  && ok "全域逐数字核对（号码层/结构/判定零真错）" \
  || { tail -8 /tmp/verify_audit.log; bad "全域逐数字核对发现真错"; }
# 12-03 曲扬定案：逐页逐行逐数字权威核对（统一基线 + 全历史快照 + 形态污染）
python3 scripts/audit_cell_authority.py --self-test >/tmp/verify_cellauth.log 2>&1 \
  && { python3 scripts/audit_cell_authority.py --json >/tmp/cellauth-result.json 2>/dev/null || true; } \
  && python3 -c "
import json
d=json.load(open('/tmp/cellauth-result.json'))
assert d['errorCount']==0, d['errors'][:5]
assert d['coverage']['authorityCells']>0 and d['coverage']['snapshotCells']>0, d['coverage']
" >>/tmp/verify_cellauth.log 2>&1 \
  && ok "逐格权威核对（真错 0，疑点仅记录）" \
  || { tail -8 /tmp/verify_cellauth.log; bad "逐格权威核对发现真错"; }
python3 tests/test_genuine_gaps.py >/tmp/verify_gaps.log 2>&1 && ok "整页空缺判定（第 20 页空表事故闸门）" || { tail -8 /tmp/verify_gaps.log; bad "整页空缺判定"; }
python3 tests/test_gap_retry.py >/tmp/verify_gapretry.log 2>&1 && ok "整页缺口定向补抓（源站晚发不等 60 分钟）" || { tail -8 /tmp/verify_gapretry.log; bad "整页缺口定向补抓"; }
python3 tests/test_draw_wait.py >/tmp/verify_drawwait.log 2>&1 && ok "开奖窗口就地等号（号码一公布即判定，不等下一轮）" || { tail -10 /tmp/verify_drawwait.log; bad "开奖窗口就地等号"; }
python3 tests/test_feed_reconcile.py >/tmp/verify_reconcile.log 2>&1 && ok "feed 记账对齐（假缺口闸门）" || { tail -8 /tmp/verify_reconcile.log; bad "feed 记账对齐"; }
python3 tests/test_inspection_windows.py >/tmp/verify_inspect.log 2>&1 && ok "定时巡检窗口（3D 12:00/14:30、双色球二四日 09:40/11:00/11:20/14:00）" || { tail -8 /tmp/verify_inspect.log; bad "定时巡检窗口"; }
python3 tests/test_finalize_window.py >/tmp/verify_finalize.log 2>&1 && ok "15:00 收口（14:30 起补、14:58 截止、缺口定位到页/列/站）" || { tail -10 /tmp/verify_finalize.log; bad "15:00 收口窗口"; }
python3 tests/test_issue_guard.py >/tmp/verify_issueguard.log 2>&1 && ok "期号单调保护（旧期号不覆盖当期 + 抓取写盘串行）" || { tail -10 /tmp/verify_issueguard.log; bad "期号单调保护"; }
python3 tests/test_issue_refill.py >/tmp/verify_issuerefill.log 2>&1 && ok "骨架稿回访（标题当期、正文上一期 → 按间隔回访补齐）" || { tail -12 /tmp/verify_issuerefill.log; bad "骨架稿回访"; }
python3 tests/test_ssq_coverage.py >/tmp/verify_ssqcov.log 2>&1 && ok "双色球收口口径（11:30 定论 / 缺口定位到页与作者 / 待发稿单列）" || { tail -12 /tmp/verify_ssqcov.log; bad "双色球收口口径"; }
python3 tests/test_publish_tracker.py >/tmp/verify_ptracker.log 2>&1 && ok "发布时间跟踪（区块化：高频时段+独立作者区块 / 100% 完成才静默 / 时段外暂歇进时段自动激活 / 开奖联动重新激活）" || { tail -14 /tmp/verify_ptracker.log; bad "发布时间跟踪"; }
python3 tests/test_stale_future_rows.py >/tmp/verify_stale.log 2>&1 && ok "远期残留清退（预览浏览器幽灵数据 / 激活窗口+2 / 无锚点不清退）" || { tail -10 /tmp/verify_stale.log; bad "远期残留清退"; }
python3 tests/test_fast_history.py >/tmp/verify_fasthistory.log 2>&1 && ok "快源落号补 history / 体检当期不被官网滞后带偏 / 判定自检" || { tail -12 /tmp/verify_fasthistory.log; bad "快源落号与判定自检"; }
python3 tests/test_sync_watchdog.py >/tmp/verify_watchdog.log 2>&1 && ok "同步时效看门狗（10 分钟补推 / 30 分钟告警）" || { tail -8 /tmp/verify_watchdog.log; bad "同步看门狗"; }
python3 tests/test_source_decide.py >/tmp/verify_source.log 2>&1 && ok "选源决策（分钟/秒不混用，取中位领先最大者）" || { tail -8 /tmp/verify_source.log; bad "选源决策"; }
python3 tests/test_manual_overrides.py >/tmp/verify_manual.log 2>&1 && ok "手工改名保留（发布前守卫）" || { tail -8 /tmp/verify_manual.log; bad "手工改名保留守卫"; }
python3 tests/test_sd1_shape_link.py >/tmp/verify_sd1_shape.log 2>&1 && ok "26/31 页开奖号联动（cz89 复盘 + 形态勾写回 + 主链接入）" || { tail -14 /tmp/verify_sd1_shape.log; bad "26/31 页开奖号联动"; }
python3 tests/test_live_snapshot.py >/tmp/verify_snapshot.log 2>&1 && ok "免发版通道（云端快照构造 + 前端优先读库 + 流水线接入）" || { tail -12 /tmp/verify_snapshot.log; bad "免发版通道"; }
node tests/test-cloud-auto-sync.js >/tmp/verify_autosync.log 2>&1 && ok "云端发布后自动同步（不再手动点立即同步）" || { tail -8 /tmp/verify_autosync.log; bad "云端自动同步"; }
node tests/test-live-refresh.js >/tmp/verify_liverefresh.log 2>&1 && ok "联动探针（后台降频探 5 分钟 / 回前台强拉 / 自愈）" || { tail -12 /tmp/verify_liverefresh.log; bad "联动探针"; }
node tests/test-coverage-chip.js >/tmp/verify_covchip.log 2>&1 && ok "状态徽标 15:00 收口（已齐/缺 N 格/隔夜不残留）" || { tail -10 /tmp/verify_covchip.log; bad "收口徽标文案"; }
python3 tests/test_deadlock_guard.py >/tmp/verify_deadlock.log 2>&1 && ok "死寂防线（3 页抓取 + 抓完即推 + 60 秒探针心跳）" || { tail -10 /tmp/verify_deadlock.log; bad "死寂防线"; }
node tests/test-clock-normalize.js >/tmp/verify_clock.log 2>&1 && ok "时间统一按北京时间 + 服务器钟算「多久前」（设备钟差一小时不误导）" || { tail -8 /tmp/verify_clock.log; bad "时钟归一"; }
python3 tests/test_draw_latency.py >/tmp/verify_latency.log 2>&1 && ok "开奖时延账本（首次落地记账、重复不覆盖、缺口可查、补记标推算）" || { tail -8 /tmp/verify_latency.log; bad "时延账本"; }
python3 tests/test_pipeline_script.py >/tmp/verify_pipelinescript.log 2>&1 && ok "流水线脚本体检（语法/阶段齐全/重定向不粘连/退出码有默认值）" || { tail -10 /tmp/verify_pipelinescript.log; bad "流水线脚本体检"; }
python3 tests/test_fetch_quota.py >/tmp/verify_quota.log 2>&1 && ok "抓取配额 / 失败不扣额 / 缺列告警（11-13 六页缺数整改）" || { tail -12 /tmp/verify_quota.log; bad "抓取配额与缺列告警"; }
python3 tests/test_fetch_scope.py >/tmp/verify_scope.log 2>&1 && ok "抓取范围（满编不跑、缺格只抓供数站）" || { tail -10 /tmp/verify_scope.log; bad "抓取范围闸门"; }
python3 tests/test_cell_audit.py >/tmp/verify_cellaudit.log 2>&1 && ok "全站缺格体检（LATE/STALE/UNMAPPED/PENDING 四态判定，每轮流水线必跑）" || { tail -10 /tmp/verify_cellaudit.log; bad "缺格体检判定"; }
python3 scripts/stale_column_scan.py --self-test >/tmp/verify_stale.log 2>&1 && ok "全站作者列断更扫描（永久发现机制，每轮流水线必跑）" || { tail -10 /tmp/verify_stale.log; bad "断更扫描自测"; }
python3 tests/test_stale_guard.py >/tmp/verify_staleguard.log 2>&1 && ok "断更永久闸门回归（digits=0/Cookie/两胆挂流水线/不静默）" || { tail -10 /tmp/verify_staleguard.log; bad "断更永久闸门回归"; }
python3 scripts/future_issue_scan.py --self-test >/tmp/verify_future.log 2>&1 && ok "未来期数值永久闸门（>当期+1 必报 / 当期+1 提前发稿列明）" || { tail -10 /tmp/verify_future.log; bad "未来期数值闸门"; }
python3 scripts/fill_s13_gaps.py --self-test >/tmp/verify_s13gaps.log 2>&1 && ok "S13杀红只补格不重排闸门（800820索引刷新+已有作者缺口）" || { tail -10 /tmp/verify_s13gaps.log; bad "S13杀红补缺闸门"; }
python3 scripts/vulnerability_gate_check.py --check >/tmp/verify_vulgates.log 2>&1 && ok "漏洞总闸门（条数由单一事实源自报，含记忆闭环自检）" || { tail -10 /tmp/verify_vulgates.log; bad "漏洞总闸门"; }
python3 scripts/future_issue_scan.py --check >/dev/null 2>&1 && ok "全站未来期异常行（当期+1 之后无意外号码）" || { python3 scripts/future_issue_scan.py | tail -10; bad "全站未来期异常行"; }
python3 tests/test_ssq_judge.py >/tmp/verify_ssqjudge.log 2>&1 && ok "双色球判定覆盖（3D 段后有号码必有对错符号，分析页按 id 排除）" || { tail -10 /tmp/verify_ssqjudge.log; bad "双色球判定覆盖体检"; }
python3 tests/test_fill_timing.py >/tmp/verify_filltiming.log 2>&1 && ok "每页发满时刻观测（首次记账不覆盖、30 天窗口）" || { tail -10 /tmp/verify_filltiming.log; bad "发稿时刻观测"; }
python3 tests/test_fetch_cache.py && ok "采集列表请求去重" || bad "采集列表请求去重"
python3 tests/test_blue_authors.py >/tmp/verify_blue.log 2>&1 && ok "杀蓝作者表 SL1+（区间/解析/1–3 码/26 列/分页）" || { tail -12 /tmp/verify_blue.log; bad "杀蓝作者表"; }
python3 tests/test_red_dan_authors.py >/tmp/verify_reddan.log 2>&1 && ok "红球定胆作者表 SHD1+（解析/12 列两组/组重复号统计）" || { tail -12 /tmp/verify_reddan.log; bad "红球定胆作者表"; }
python3 tests/test_prediction_author_mapping.py && ok "诸葛/南充预测作者映射" || bad "预测作者映射"
python3 scripts/author_streak.py --self-test >/tmp/verify_streak.log 2>&1 && ok "作者连错清退范围（仅1-8/31-35页，导入跨尾不清）" || { tail -10 /tmp/verify_streak.log; bad "清退范围闸门"; }
python3 scripts/author_streak.py --check >/tmp/verify_streak_fresh.log 2>&1 && ok "作者着色台账与当前判定一致" || { tail -10 /tmp/verify_streak_fresh.log; bad "作者着色台账陈旧"; }
python3 tests/test_auto_update_runner.py && ok "采集进度实时显示与超时报错" || bad "采集进度实时显示与超时"
python3 tests/test_stat_columns.py >/tmp/verify_statcols.log 2>&1 && ok "统计列补齐（数字汇总口径 + 符号齐全）" || { tail -10 /tmp/verify_statcols.log; bad "统计列补齐"; }

step "3/5 解析器离线回归（真实页面固件）"
# 用例数从测试输出里读，别再写死（写死过一次，文案与实际 67 项长期不一致）
if python3 tests/test_parsers.py >/tmp/verify_parsers.log 2>&1; then
  count=$(tail -3 /tmp/verify_parsers.log | sed -n 's/.*：[[:space:]]*\([0-9][0-9]*\) 通过.*/\1/p' | tail -1)
  ok "解析器 ${count:-全部} 项"
else
  tail -12 /tmp/verify_parsers.log
  bad "解析器回归"
fi
# 加表工具在临时沙箱上跑，不动真实数据
if python3 tests/test_add_page.py >/tmp/verify_addpage.log 2>&1; then
  count=$(tail -2 /tmp/verify_addpage.log | sed -n 's/.*：[[:space:]]*\([0-9][0-9]*\) 通过.*/\1/p' | tail -1)
  ok "add_page 加表工具 ${count:-全部} 项"
else
  tail -12 /tmp/verify_addpage.log
  bad "add_page 测试"
fi
# 800820 专家三胆：同一字段有四五种标签写法，全靠这份固件兜住
if python3 tests/test_ssq_experts.py >/tmp/verify_experts.log 2>&1; then
  count=$(tail -2 /tmp/verify_experts.log | sed -n 's/.*：[[:space:]]*\([0-9][0-9]*\) 通过.*/\1/p' | tail -1)
  ok "800820 专家三胆解析 ${count:-全部} 项"
else
  tail -12 /tmp/verify_experts.log
  bad "专家三胆解析测试"
fi
# 杀号作者表：双格式文章解析 + 26 列布局 + 排名规则（v72）
if python3 tests/test_kill_authors.py >/tmp/verify_kill.log 2>&1; then
  count=$(tail -2 /tmp/verify_kill.log | sed -n 's/.*：[[:space:]]*\([0-9][0-9]*\) 通过.*/\1/p' | tail -1)
  ok "杀号作者表（解析/布局/排名） ${count:-全部} 项"
else
  tail -12 /tmp/verify_kill.log
  bad "杀号作者表测试"
fi

# 43/51/52 页逐格体检（2026-11-15 缺数事故）：区分「源站未发」「漏抓」「漏导入」。
# 只有「库里有号码、页面没写」才算确定性缺陷；漏抓可能是刚发稿、下一轮流水线才补，
# 故只提示不判失败，避免每 15 分钟窗口误报。
if python3 scripts/audit_kill_pages.py >/tmp/verify_killpages.log 2>&1; then
  ok "杀号作者页缺口体检（43/51/52 无漏抓、无漏导入）"
elif grep -qE "漏导入\(要修\)[[:space:]]*[1-9]" /tmp/verify_killpages.log; then
  tail -10 /tmp/verify_killpages.log
  bad "杀号作者页漏导入（库里有号码但页面没写）"
else
  ok "杀号作者页缺口体检（仅源站未发/待抓窗口）"
fi

# 第46页 S8-3 反向拟合定胆公式（2026-12-23 曲扬定「参考71/72公式模式、反向思维定胆」）：
# 12条公式由2098期历史发现集筛出、复制集验证，逐格三码邻域+共识5胆汇总列；
# import_ssq_s8.py 已停止重建 S8-3，唯一滚动入口 ssq_p46_dan_advance.py。
python3 scripts/ssq_p46_dan_advance.py --audit >/tmp/verify_p46.log 2>&1 && \
ok "第46页反向拟合定胆公式（12式+共识5胆逐格一致）" || { tail -8 /tmp/verify_p46.log; bad "第46页定胆公式审计"; }

# 第71/72页公式按胜率降序跨页统一重排（2026-12-22 曲扬定）：
# 号码/判定零改动、meta.expr 与列严格一致；新期胜率漂移后须重跑 sort_stage_fit_by_winrate.py --apply。
python3 scripts/sort_stage_fit_by_winrate.py --audit >/tmp/verify_winsort.log 2>&1 && \
ok "第71/72页公式胜率降序与meta一致" || { tail -8 /tmp/verify_winsort.log; bad "第71/72页公式胜率排序审计"; }

# 第51页 S8-3优化定胆公式逐期同步（2026-12-19 曲扬定「按公式正常同步更新」）：
# 旧 advance 脚本写死 140/141 两行，已由通用 ssq_dan_sync.py 取代（按页面12条公式
# 滚动推进到最新开奖期，幂等）。self-test 锁 140/141 历史锚点防口径漂移，audit 锁
# 全区间逐格一致（当前 141-145 回填、146 预测）。行变须显式改口径，别为过测试改这里。
python3 scripts/ssq_dan_sync.py --self-test >/tmp/verify_danadvance.log 2>&1 && \
python3 scripts/ssq_dan_sync.py --audit >>/tmp/verify_danadvance.log 2>&1 && \
ok "第51页S8-3优化定胆逐期同步（公式口径+全区间逐格一致）" || { tail -8 /tmp/verify_danadvance.log; bad "第51页定胆逐期同步审计"; }

# 第 37 页「智能定胆」六组口径（2026-11-23 定案）：参考页/六组定义/判定/门槛/天花板/互补性。
# 改口径先改用户口径再改断言，别为了过测试改这里。
if python3 tests/test_dan_predictor.py >/tmp/verify_danpred.log 2>&1; then
  count=$(tail -1 /tmp/verify_danpred.log | sed -n 's/.*：[[:space:]]*\([0-9][0-9]*\) 通过.*/\1/p')
  ok "智能定胆口径（参考页/六组/判定/门槛/天花板） ${count:-全部} 项"
else
  tail -12 /tmp/verify_danpred.log
  bad "智能定胆口径测试"
fi

# 第 38 页「智能杀号」口径（2026-11-23 固化为操作标准）：范围/常量/判定/天花板/剔人。
# 改口径必须先改用户口径再改这里，别为了过测试改断言。
if python3 tests/test_kill_predictor.py >/tmp/verify_killpred.log 2>&1; then
  count=$(tail -1 /tmp/verify_killpred.log | sed -n 's/.*：[[:space:]]*\([0-9][0-9]*\) 通过.*/\1/p')
  ok "智能杀号口径（范围/常量/判定/剔人/天花板） ${count:-全部} 项"
else
  tail -12 /tmp/verify_killpred.log
  bad "智能杀号口径测试"
fi

# V45 牛人说彩四栏目接入（第21/26/31/36页）+ 自动排序/跨页排序与新判定口径
if python3 scripts/fetch_fumayunshu_niuren.py --self-test >/tmp/verify_niuren.log 2>&1 \
  && python3 scripts/fetch_fumayunshu_niuren.py --check >>/tmp/verify_niuren.log 2>&1; then
  ok "牛人说彩四栏目接入（21/26/31/36 列结构/保真判定/50大底/自动排序）"
else
  tail -12 /tmp/verify_niuren.log
  bad "牛人说彩接入闸门"
fi

# V49 3D之家 PC 站（www.ssqzj.com）按历史数据核算胜率达人落表与插页
if python3 scripts/fetch_ssqzj_pc.py --self-test >/tmp/verify_ssqzj_pc.log 2>&1 \
  && python3 scripts/apply_ssqzj_pc.py --self-test >>/tmp/verify_ssqzj_pc.log 2>&1 \
  && python3 scripts/apply_ssqzj_pc.py --check >>/tmp/verify_ssqzj_pc.log 2>&1; then
  ok "3D之家 PC 历史胜率达人（3D替换+双色球杀红杀蓝定胆新页）"
else
  tail -12 /tmp/verify_ssqzj_pc.log
  bad "ssqzj PC 达人闸门"
fi

# V50 全站停更列自动删除（12-25 曲扬定）：手术保真自测 + 预演清零 + 应用 --check
if python3 scripts/prune_stalled_columns.py --self-test >>/tmp/verify_prune.log 2>&1 \
  && python3 scripts/prune_stalled_columns.py --check >>/tmp/verify_prune.log 2>&1 \
  && grep -q "待删 0 列" /tmp/verify_prune.log; then
  ok "停更列自动删除（判定/豁免/手术保真/预演清零）"
else
  tail -12 /tmp/verify_prune.log
  bad "停更列删除闸门"
fi

# V52 距锚点三期未更→源稿池认证→确认后自动删除 + 删后同类作者按胜率补位加入排序
if python3 scripts/refill_same_category.py --self-test >>/tmp/verify_refill.log 2>&1 \
  && python3 scripts/refill_same_category.py --check >>/tmp/verify_refill.log 2>&1 \
  && python3 scripts/backfill_extended_authors.py --check >>/tmp/verify_refill.log 2>&1; then
  ok "停更三期认证删除+同类补位（STALL_K=3/源稿池认证/增量回填/胜率补位）"
else
  tail -12 /tmp/verify_refill.log
  bad "三期认证删除与同类补位闸门"
fi

# SHD 红胆分组（2026-11-24 用户定案）：AG(2,4) 20 组/胆码 3–4/冻结选组/幂等发布。
# 页序由用户自主排序，断言按 id 相对顺序判定，不写死 65–69 页。
if python3 tests/test_shd_group_predictor.py >/tmp/verify_shg.log 2>&1; then
  ok "SHD 红胆分组口径（20 候选组/胆码 3–4/判定/幂等发布/SHD→SHG 按 id 相邻）"
else
  tail -12 /tmp/verify_shg.log
  bad "SHD 红胆分组口径测试"
fi

step "4/5 版本一致性（index / BOOT / SW / APP）"
python3 - <<'PY' || FAIL=$((FAIL + 1))
import pathlib, re, sys
html = pathlib.Path("index.html").read_text()
sw = pathlib.Path("sw.js").read_text()
app_v = re.search(r"app\.js\?v=(\d+)", html)
css_v = re.search(r"styles\.css\?v=(\d+)", html)
boot = re.search(r'BOOT_VERSION = "(\d+)"', html)
cache = re.search(r"table-archive-reader-v(\d+)", sw)
appver = re.search(r'APP_VERSION = "(\d+)"', sw)
got = {m.group(1) if m else None for m in (app_v, css_v, boot, cache, appver)}
if len(got) == 1 and None not in got:
    print(f"  ✓ 五处版本一致：v{got.pop()}")
else:
    print(f"  ✗ 版本不一致：app={app_v and app_v.group(1)} css={css_v and css_v.group(1)} "
          f"boot={boot and boot.group(1)} cache={cache and cache.group(1)} sw={appver and appver.group(1)}")
    sys.exit(1)
PY

step "5/5 数据完整性"
python3 scripts/order_3d_authors.py --guard >/tmp/verify_authororder_guard.log 2>&1 && ok "3D作者列序闸门（停更页新顺序未被同步链路改回）" || { tail -8 /tmp/verify_authororder_guard.log; bad "3D作者列序被改动"; }
python3 scripts/order_bx_page.py --guard >/tmp/verify_bxguard.log 2>&1 && ok "第25页BX列序闸门（同步链路未把字母作者列改回）" || { tail -8 /tmp/verify_bxguard.log; bad "第25页BX列序被改回"; }
# V53 3D 跨页整体排序（doc id 分组/每期数据更新排序/结构页保护）
python3 scripts/global_order_3d.py --self-test >/tmp/verify_gorder.log 2>&1 \
  && python3 scripts/global_order_3d.py --guard >>/tmp/verify_gorder.log 2>&1 \
  && ok "3D跨页整体排序闸门（doc id 分组/两胆质合智胆不入池/列序未改回）" \
  || { tail -10 /tmp/verify_gorder.log; bad "3D跨页整体排序闸门"; }
# V54/V55 第1-8页（A组）严格按制定规则跨页整体排序（含成熟样本门槛30），永久遵守
python3 scripts/global_order_3d.py --check-a >/tmp/verify_gorder_a.log 2>&1 \
  && ok "第1-8页A组严格按制定规则有序（成熟门槛/综合键/停更沉底/0搬移）" \
  || { tail -10 /tmp/verify_gorder_a.log; bad "第1-8页A组排序规则偏离"; }
python3 - <<'PY' || FAIL=$((FAIL + 1))
import json, pathlib, sys
docs = json.loads(pathlib.Path("data/documents.json").read_text())
pred = json.loads(pathlib.Path("data/predictions/latest.json").read_text())
sources = json.loads(pathlib.Path("data/sources.json").read_text())
exempt = set(sources.get("fillExempt") or [])
# 导入器供数列（图带 OCR / 专用导入器直写）不进 latest.json，不能算进分母
column_exempt = {k: set(v if isinstance(v, list) else ["*"])
                 for k, v in (sources.get("columnExempt") or {}).items()}
issues = []
for doc in docs:
    width = len(doc["columns"])
    for i, row in enumerate(doc.get("rows") or []):
        if len(row) != width:
            issues.append(f"{doc['id']} 第 {i} 行 {len(row)} 列，应为 {width}")
            break
need = filled = 0
for doc in docs:
    if doc["id"] in exempt:
        continue
    skip = column_exempt.get(doc["id"]) or set()
    if "*" in skip:
        continue
    # 空列名是分位页/占位列（如新 27 页的两处空列），不是可填格，不进分母
    cols = [c for c in doc["columns"]
            if str(c).strip() and c not in ("编号", "统计") and not str(c).startswith("统计")
            and c not in skip]
    need += len(cols)
    got = len(((pred["documents"].get(doc["id"]) or {}).get("cells")) or {})
    filled += min(got, len(cols))
if issues:
    print("  ✗ " + "; ".join(issues[:3]))
    sys.exit(1)
print(f"  ✓ 列宽一致；{pred['issue']} 期完整度 {filled}/{need}（{filled / max(1, need):.0%}）")
PY

printf "\n"
if [ "$FAIL" -eq 0 ]; then
  if [ "$BASELINE_FAIL" -eq 0 ]; then
    printf "\033[32m全部通过\033[0m\n"
  else
    printf "\033[32m新增失败 0 项；历史基线失败 %d 项（写死期号/快照，绊线保留）\033[0m\n" "$BASELINE_FAIL"
  fi
else
  printf "\033[31m新增失败 %d 项（另有历史基线 %d 项）\033[0m\n" "$FAIL" "$BASELINE_FAIL"
fi
exit "$FAIL"
