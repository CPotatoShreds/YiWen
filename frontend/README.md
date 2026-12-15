# 异闻录 · 前端

「异闻录」AI 奇术对战平台（小天下集玩法）的 React 单页应用。古镇纸墨视觉：宣纸暖白、暖炭墨、朱砂印章红；命中态克制使用墨绿。禁止 emoji 与紫蓝渐变，图标一律用 `src/components/icons.tsx` 的内联 SVG。

## 水墨江湖 · 百景素材集

用浏览器直接打开 [artwork/index.html](artwork/index.html)，也可以在开发服务器访问 [图册](http://localhost:5174/artwork/index.html)。图册独立于游戏首页，不随生产构建发布。

「景致大全」按六组画题取景，默认只看景。带人物的画题可勾选「点景人物」，切换画题时保留选择，下载时按当前选择导出。「素材大全」可调整大小与浓淡。下载的场景保留底纸，单件素材使用透明背景。暂停仅影响预览，导出的 SVG 保留动效并遵循系统的减少动态效果偏好。

[纸上声色](artwork/soundscape/index.html) 提供两幅 2∶1 留白背景、两段循环环境声和四组操作动效与短音。可直接引用同目录的 WebP、透明 SVG 和 WAV。SVG 用作图片时自行播放，双鱼循环，其余只播一次。音效由用户点击触发，项目首页保持原样。

## 技术栈

- React 19 + TypeScript（strict，`tsc -b` 全量类型检查）
- Vite 8 构建，开发端口 `5174`。平台请求代理到 FastAPI `8102`，AI 请求代理到 Go 网关 `8111`。
- react-router-dom v7 路由
- oxlint 做 lint（`npm run lint`）
- 样式为单一全局 `src/index.css`（纯 CSS，无框架）

## 常用命令

```bash
npm ci            # 严格按 package-lock.json 安装（不要用 pnpm）
npm run dev       # 开发服务器
npm run build     # tsc -b && vite build，产物在 dist/
npm run lint      # oxlint
```

## 目录速览

```
src/
├── main.tsx / App.tsx      # 入口与全部路由（App.tsx 的 <Route> 表是页面清单的唯一事实）
├── api.ts                  # fetch 封装：Cookie 会话、统一错误、超时重试、GET 内存缓存
├── auth.tsx                # 登录态 Context（AuthProvider / useAuth）
├── types.ts                # 跨页面共享的 API 类型与 parseUnderstanding 解析
├── sse.ts                  # SSE 流式订阅（挑战推演实时流）
├── scenarioChallenge.ts    # 发起挑战的客户端流程
├── scenarioModel.ts        # 挑战阶段模型（阶段文案、步骤、进行中判定）
├── components/             # 复用组件（图标、水墨装饰、管理布局、用户菜单、模型方案等）
└── pages/                  # 路由页面；admin/ 为管理后台子页
```

## 后端联调

运行仓库根目录的 `dev.bat` 建立 `ynfight_dev` 并应用 Alembic，再启动服务。平台接口文档在 `http://localhost:8102/api/docs`，AI 接口见 [当前数据模型与接口](../docs/current-model-api.md)。
