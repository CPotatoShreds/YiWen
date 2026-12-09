#!/usr/bin/env bash
# ynfight 一键部署（git 拉取式）：服务器 pull 最新代码 → 构建启动
#
# 用法：
#   SERVER=user@server-ip ./deploy/deploy.sh
#
# 前置（仅首次，见 deploy/README.md）：
#   1. 服务器安装 Docker + Docker Compose plugin，并配置 git 拉取凭据（deploy key / PAT）
#   2. 首次运行自动从本地 origin 克隆到 ~/ynfight；若该目录是旧 tar 部署残留会整体备份并迁移 .env.production
#   3. 首次部署前配置服务器上的 deploy/.env.production 和 deploy/.env.gateway
set -euo pipefail

SERVER="${SERVER:?用法: SERVER=user@host ./deploy/deploy.sh}"

# 远端仓库地址（首次自动克隆用）：取本地 origin
REMOTE_URL="$(git remote get-url origin)"

ssh "$SERVER" '
set -euo pipefail

# 首次部署：~/ynfight 不是 git 仓库时克隆
if [ ! -d ~/ynfight/.git ]; then
  if [ -e ~/ynfight ] && [ -n "$(ls -A ~/ynfight 2>/dev/null)" ]; then
    # 旧 tar 部署残留：整体备份，clone 新代码，再把服务器密钥迁回
    echo "[deploy] 检测到旧部署残留，备份为 ~/ynfight.tar-backup 后克隆新代码"
    mv ~/ynfight ~/ynfight.tar-backup
    git clone -q '"$REMOTE_URL"' ~/ynfight
    if [ -f ~/ynfight.tar-backup/deploy/.env.production ]; then
      mv ~/ynfight.tar-backup/deploy/.env.production ~/ynfight/deploy/
      echo "[deploy] 已迁移 .env.production（旧目录保留在 ~/ynfight.tar-backup）"
    fi
  else
    git clone -q '"$REMOTE_URL"' ~/ynfight
  fi
fi

cd ~/ynfight
git pull -q

# 首次部署：服务器上还没有 .env.production 时从模板复制（之后请自行编辑密匙）
if [ ! -f deploy/.env.production ]; then
  cp deploy/.env.production.example deploy/.env.production
  echo "[deploy] 已生成 deploy/.env.production，请填写数据库口令和网关服务凭证"
fi
if [ ! -f deploy/.env.gateway ]; then
  cp .env.gateway.example deploy/.env.gateway
  chmod 600 deploy/.env.gateway
  echo "[deploy] 已生成 deploy/.env.gateway，请按部署文档配置模型、预算和专用数据库账号后重试"
  exit 1
fi

# 远端构建并启动（SSE 走 Redis 总线，多副本可用；默认单副本起步）
docker compose --env-file deploy/.env.production -f deploy/docker-compose.prod.yml up -d --build
'

echo "[deploy] 完成。站点 http://$SERVER:8102 （health: http://$SERVER:8102/api/health）"
