#!/bin/bash
# pgbench 压测脚本 —— 通过 kubectl run 启动临时客户端 Pod 压测 PostgreSQL
#
# 用法：
#   ./pgbench-load.sh init [scale]      初始化 pgbench 数据（默认 scale=10，约 150MB）
#   ./pgbench-load.sh run [clients] [seconds]   持续负载（默认 25 连接 600 秒）
#   ./pgbench-load.sh marker            写入标记行（阶段三驱逐前执行）
#   ./pgbench-load.sh check             查询标记行（Pod 重建后验证数据未丢）
#
# 加压建议：连接数越多，每个 backend 进程占内存越大，VPA 内存推荐值涨得越快。
# 分阶段加压示例：
#   ./pgbench-load.sh run 10 300 && ./pgbench-load.sh run 25 300 && ./pgbench-load.sh run 50 600
set -euo pipefail

PGHOST="postgres-vpa-svc" # headless Service，直接解析到 Pod IP
PGUSER="postgres"
PGPASSWORD="postgres123"
PGDB="postgres"
IMAGE="postgres:16-alpine"

# 在集群内起一个一次性客户端 Pod 执行命令
pg_exec() {
  kubectl run pgbench-client --rm -i --restart=Never \
    --image="$IMAGE" \
    --env="PGPASSWORD=$PGPASSWORD" \
    -- "$@"
}

cmd="${1:-help}"

case "$cmd" in
  init)
    scale="${2:-10}"
    echo ">>> 初始化 pgbench 数据, scale=$scale"
    pg_exec pgbench -h "$PGHOST" -U "$PGUSER" -i -s "$scale" "$PGDB"
    ;;
  run)
    clients="${2:-25}"
    seconds="${3:-600}"
    echo ">>> 压测: clients=$clients, duration=${seconds}s"
    pg_exec pgbench -h "$PGHOST" -U "$PGUSER" -c "$clients" -j 4 -T "$seconds" -P 10 "$PGDB"
    ;;
  marker)
    echo ">>> 写入标记行 vpa_marker"
    pg_exec psql -h "$PGHOST" -U "$PGUSER" -d "$PGDB" -c \
      "CREATE TABLE IF NOT EXISTS vpa_marker(id int primary key, note text, ts timestamptz default now());
       INSERT INTO vpa_marker VALUES (1, 'before-vpa-rescale') ON CONFLICT (id) DO NOTHING;"
    ;;
  check)
    echo ">>> 查询标记行（Pod 重建后数据应在）"
    pg_exec psql -h "$PGHOST" -U "$PGUSER" -d "$PGDB" -c \
      "SELECT * FROM vpa_marker;"
    ;;
  *)
    sed -n '2,12p' "$0"
    exit 1
    ;;
esac
