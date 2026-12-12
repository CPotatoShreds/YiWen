# 异闻录 (ynfight)

异闻师创作奇术、装配奇人，在小天下集向公开刻印发起挑战。模型推演行迹，挑战者依据行迹与点评看破对方奇术。

- Python 3.12 + FastAPI 维护账号、资产、卷与刻印。Go AI 服务负责对局、猜词、关卡、模型方案和点数。详见 [执行架构与实测](docs/ai-execution.md)。
- **前端**：React
- **现役玩法**：小天下集。传统对战、名望、见闻、好友和通知等历史玩法已下线。
- **用户资产**：用户直接拥有奇人和奇术；奇人可按顺序绑定最多 4 门自有奇术，所有字段均可随时修改，无发布或版本控制。

## 项目结构

```
ynfight/
├── app/
│   ├── api/          # API 路由
│   ├── core/         # 配置、安全
│   ├── db/           # 数据库引擎与会话
│   ├── models/       # ORM 模型（用户、奇术、奇人、行迹…）
│   ├── schemas/      # Pydantic 校验模型
│   └── services/     # 账号服务、事务任务写入、公开视图和冻结模板
├── gateway/          # Go AI 执行器、SSE、供应商 SDK 和账务
├── migrations/       # Alembic 数据库迁移
├── tests/            # pytest 测试
├── frontend/         # React 前端（古镇纸墨风格）
├── scripts/          # 运维与种子脚本（备份/恢复、开发造数）
├── deploy/           # 服务器部署历史材料
├── docs/             # 产品设计、数据模型与接口、运维文档
├── pyproject.toml    # uv 项目配置与依赖
└── .python-version   # Python 3.12
```

## 开发

```bash
# 安装依赖
uv sync
cd frontend && npm ci
cd ..

# 从 .env.gateway.example 创建 .env.gateway，按模板设置存储密钥。
# dev.bat 使用本地 ynfight_dev，应用 Alembic 基线，再启动 Go、FastAPI 和 Vite。
dev.bat

# 测试需本机 Go 工具链、PostgreSQL 和 Redis。使用独立的 ynfight_test。
uv run pytest tests/ -q
cd gateway
go test -race ./...
go vet ./...
```

开发时浏览器访问 http://localhost:5174 。Vite 把平台请求送到 8102，AI 请求送到 8111。8110 仅提供内部健康检查和受保护的指标。未创建 `.env.gateway` 时，开发脚本只启动平台功能。

平台路由文档在 http://localhost:8102/api/docs 。完整接口清单见 [当前数据模型与接口](docs/current-model-api.md)。服务器发布材料保留为历史记录，正式部署时另行更新。
