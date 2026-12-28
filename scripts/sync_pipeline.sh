#!/bin/zsh
# 表格随身查 · 原生同步管道（launchd 驱动）
# 目标：不依赖 WorkBuddy 应用是否开启；关机错过的调度由 launchd 在开机/唤醒后补跑。
# 链路：auto_update（抓取+烘焙+判定+update-status+推云端快照）→ verify → sync_public → backup
# 线上数据由 push_live_snapshot.py 直接写云库（网页端读库），因此日常数据更新不再需要发版；
# 只有改前端代码（app.js / index.html / sw.js）时才需要走 WorkBuddy 会话部署。
set -u
# V41：launchd 环境与会话环境必须同解释器/同编码。
# 系统 /usr/bin/python3 3.9.6 缺 numpy，且对 >8KB 长行误报 Non-UTF-8
# （merge_browser_edits.py 第49行），导致定时链 verify 假失败 10 项而会话内 EXIT=0。
# 动态选取 WorkBuddy 最新 Python 3.x，不写死补丁版本号。
export LANG="en_US.UTF-8"
export LC_ALL="en_US.UTF-8"
export PYTHONUTF8=1
WB_PY_DIR="$(ls -d "$HOME"/.workbuddy/binaries/python/versions/3.*/bin 2>/dev/null | sort -V | tail -1)"
if [ -n "$WB_PY_DIR" ] && [ -x "$WB_PY_DIR/python3" ]; then
  export PATH="$WB_PY_DIR:$PATH"
fi
ROOT="/Users/apple/WorkBuddy/archive-reader"
LOG="$ROOT/data/pipeline.log"
LOCK="$ROOT/data/.auto-update.lock"

log() { echo "[$(date '+%F %T')] $*" >> "$LOG"; }

# 日志超 5MB 轮转，防止无限增长
if [ -f "$LOG" ] && [ "$(stat -f %z "$LOG" 2>/dev/null || echo 0)" -gt 5242880 ]; then
  mv "$LOG" "$LOG.1"
fi

cd "$ROOT" || { log "致命错误：项目目录不存在"; exit 1; }
trigger="$1"
case "$trigger" in
  launchd) trigger="定时任务" ;;
  manual) trigger="手动运行" ;;
esac
log "=== 流水线开始（触发方式：${trigger}）==="

# ---- 0. 8123 局域网静态服务（缩水工坊 dice-tool）守护 ----
# 2026-11-22：dsh 手机端方案放弃（iOS 内核缺 API，polyfill 补不完），
# 8123 端口还给缩水工坊；原 dsh web 守护步已下线，脚本保留在 ~/.dsh/ 备查。
if ! /usr/sbin/lsof -iTCP:8123 -sTCP:LISTEN -P >/dev/null 2>&1; then
  "$ROOT/scripts/dice_lan_guard.sh" >/dev/null 2>&1 || true
fi

# ---- 0b. 4173 本机验收服务守护（V43：必须带云 REST 同源代理）----
# 禁止再裸跑 python3 -m http.server：没有 /.cloud/database/rest 代理时探针必 404，
# 3 次后徽标会永久误报「云端连接失败」。launchctl 域受限无法即时 bootstrap 时，
# 由本定时链兜底拉起，保证 4173 常驻且通道与线上一致。
if ! /usr/bin/python3 -c 'import socket,sys; s=socket.socket(); s.settimeout(0.4); sys.exit(0 if s.connect_ex(("127.0.0.1",4173))==0 else 1)' 2>/dev/null; then
  /usr/bin/python3 -c 'import subprocess,sys; subprocess.Popen(["/usr/bin/python3",sys.argv[1],"4173"], stdin=subprocess.DEVNULL, stdout=open("/tmp/tablearchive-server.log","a"), stderr=subprocess.STDOUT, start_new_session=True)' "$ROOT/scripts/local_server.py"
  log "已拉起 4173 本地服务（带云 REST 同源代理，V43）"
fi

# 正有 WorkBuddy 场次在跑（锁未过期）→ 让位，避免读到半程数据
# 2026-11-14：锁里带 pid 后，先清掉「进程已死」的残留锁——否则一次被 kill 的运行
# 会让流水线空转到锁过期（最长 60 分钟），开奖号也就跟着晚一小时。
if [ -f "$LOCK" ]; then
  lock_pid="$(sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' "$LOCK" 2>/dev/null | head -1)"
  if [ -n "$lock_pid" ] && ! kill -0 "$lock_pid" 2>/dev/null; then
    log "清理残留锁：pid $lock_pid 已不存在"
    rm -f "$LOCK"
  fi
fi

if [ -f "$LOCK" ]; then
  log "跳过：自动更新锁已存在（另一实例正在运行），本轮让位"
  log "=== 流水线结束（本轮跳过）==="
  exit 0
fi

python3 scripts/sync_watchdog.py >> "$LOG" 2>&1
# 看门狗只做两件事：本地已变但云端未变超过 10 分钟就补推一次；超 30 分钟记告警。
# 它不写业务数据、失败不影响主链路（退出码恒 0）。

# V58（2026-12-27 22:56 第 348 期事故）：晚间次期首抓快通道。
# 先于双色球 1d–1k 长采集抓 3D 次期预测并即时 bake/推云，避免新期号被长链压 20+ 分钟；
# 同日同期只跑一次，失败不动生产数据、不阻断主链。
python3 scripts/early_next_issue.py >> "$LOG" 2>&1

python3 scripts/auto_update.py >> "$LOG" 2>&1
rc=$?
log "自动更新退出码=$rc"
if [ "${rc:-1}" -ne 0 ]; then
  log "auto_update 失败，终止本场（不发布未校验的数据）"
  log "=== 流水线结束（失败）==="
  exit $rc
fi

# 选源复核：样本≥2、零不一致、中位领先最大者胜出；无证据时拒绝写入（保触发源不回退）
python3 scripts/draw_source_decide.py --apply >> "$LOG" 2>&1
decide_rc=$?
if [ "${decide_rc:-1}" -eq 2 ]; then
  log "选源复核：比对数据缺失/损坏，已拒绝写入，触发源保持不变"
elif [ "${decide_rc:-1}" -ne 0 ]; then
  log "选源复核异常（退出码=${decide_rc}），不影响本轮"
else
  log "选源复核完成"
fi

# 开奖时延账本：首次落地由 auto_update 记账（note_from_record），这里汇总最近几期
# 写进流水线日志，方便回溯「开奖 → 首见 → 落地」各用了多久
# --check：账本启用后开过奖却没记实测的期要报出来（退出码 2），否则统计会静默断档
python3 scripts/draw_latency.py --check >> "$LOG" 2>&1
latency_rc=$?
if [ "$latency_rc" -eq 2 ]; then
  log "时延账本有缺口：最近 7 天开过奖却没记实测落地，详见日志 [时延缺口]"
elif [ "$latency_rc" -ne 0 ]; then
  log "时延账本异常（退出码=${latency_rc}），不影响本轮"
fi

bash scripts/verify.sh >> "$LOG" 2>&1
verify_rc=$?
if [ "${verify_rc:-1}" -ne 0 ]; then
  log "校验失败（退出码=${verify_rc}），记录告警但继续同步数据目录"
else
  log "数据校验通过"
fi

python3 scripts/sync_public.py >> "$LOG" 2>&1
sync_rc=$?
if [ "${sync_rc:-1}" -ne 0 ]; then
  log "本机发布目录同步失败（退出码=${sync_rc}），终止本轮"
  log "=== 流水线结束（失败）==="
  exit $sync_rc
fi
log "本机发布目录同步完成（云端快照已在 auto_update 内推送，网页端读库即最新）"

# 静态兜底体检：云端推了、静态没部署时，浏览器一旦退回静态就会看到旧数据
# （2026-11-16 第 20 页事故）。只告警不阻断；需要部署时由会话发起。
python3 scripts/check_static_freshness.py >> "$LOG" 2>&1
fresh_rc=$?
if [ "${fresh_rc:-1}" -ne 0 ]; then
  log "静态体检：线上静态落后于本机，需要在会话里部署一次（数据本身已在云端）"
fi

# 3D 胆码预测报告：开奖判定后按排位/连错规则出下期推荐（2026-11-22 用户定案规则）
# 只出报告不阻断主链路；文件 data/daily/dan-prediction.json
python3 scripts/dan_predictor.py --quiet >> "$LOG" 2>&1 || log "胆码预测报告异常（不影响本轮）"

# 3D 智能杀号（第 38 页）：杀跨/和尾各两档（3 码、4 码），按「推荐次数」累计排序取码
# 文件 data/daily/kill-prediction.json；页面写入 documents.json
python3 scripts/kill_predictor.py --quiet >> "$LOG" 2>&1 || log "杀号预测报告异常（不影响本轮）"

python3 scripts/backup_data.py --no-wait >> "$LOG" 2>&1
log "备份退出码=$?"

log "=== 流水线结束（成功）==="
