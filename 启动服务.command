#!/bin/zsh
# 表格随身查：手动启动本地服务（桌面快捷方式打不开时双击本文件）
cd /Users/apple/WorkBuddy/archive-reader || exit 1
if curl -s --noproxy '*' -o /dev/null --max-time 2 http://127.0.0.1:4173/; then
  echo "服务已在运行。"
else
  nohup /usr/bin/python3 /Users/apple/WorkBuddy/archive-reader/scripts/local_server.py 4173 > /tmp/tablearchive-server.log 2>&1 &
  sleep 2
  echo "服务已启动。"
fi
open http://127.0.0.1:4173/
exit 0
