# 工作规划 · 多线任务

按「工作线」规划任务的小工具，用 Next.js（App Router）+ React + TypeScript + Tailwind CSS 实现。

## 功能

- **三个视图**，顶部切换：
  - **泳道**：每条工作线一行，左侧是线名、完成度和负责人，右侧分「待开始 / 进行中 / 已完成」三列，同一格任务多了自动换行；支持拖动任务卡片跨列切换状态或跨工作线移动。
    「待开始」每格最多显示 3 项，按开始时间排、最近的在前，只显示标题和开始日期，其余收成「还有 N 项」，点开展开、再点收起。
    底部可以「+ 添加工作线」。
  - **列表**：任务可以展开成子任务，直接在表格里打勾。
  - **时间线**：按工作线分组的甘特条，红线标出今天；至少显示 8 周，任务跨度更长时自动加宽；支持拖动任务条左右两端按天调整开始/截止日期，拖动中间整体平移（亦支持手柄焦点下方向键按天微调）。
- **拆分子任务**：右侧详情面板里勾选或新增子任务。勾了一部分，任务自动进「进行中」；全部勾完，进「已完成」。还没拆分的任务可以手动设置状态。
- **新建任务**：填标题、工作线、负责人、开始和截止日期。
- **安全共享持久化（网页端 ⇄ Orca 共用）**：
  - 默认存放在 Git 工作区之外的 `~/.local/share/todolist-planner/planner.json`（可通过环境变量 `TODOLIST_DATA_FILE` 或插件设置自定义），避免分支切换或 worktree 清理误删个人数据。
  - 每次写入均经跨进程互斥锁（`.planner.lock`）、SHA-256 校验和、临时文件 `fsync + rename` 原子替换，并在写入前自动保存滚动备份（`backups/`，保留最近 50 份）与 `last-good.json`；执行「清空数据」或「合并导入」前还会额外生成永不自动清理的快照（`backups/snapshots/`）。
  - 首次升级加载时，会自动将浏览器旧版 `localStorage` 中尚未同步的个人数据按 ID 非破坏性合并迁移至共享文件，同时在浏览器保留一份迁移备份。
  - 若检测到主文件损坏，不会以空数据覆盖，而是先隔离至 `corrupted/` 并自动从最近有效备份恢复。
- **Orca 集成插件**（`orca-plugin/`）：`trusted-worker` + 原生 `components` 侧边栏面板，支持侧边栏增删改查任务与子任务、状态栏待办计数、一键派发任务给 Orca Agent、Agent 完成/等待确认提醒，以及一键创建永久快照。

## 本地与局域网运行

需要 Node.js 20 或更新版本。

```bash
npm install
npm run dev
```

默认监听 `0.0.0.0:3000`，本机可访问 http://localhost:3000 ，同局域网设备可通过 `http://<本机局域网IP>:3000` 访问（开发模式已自动放行常见私有网段 `10.x`、`172.16-31.x`、`192.168.x`、`*.local` 及本机网卡地址的 `allowedDevOrigins`，如需额外域名可通过环境变量 `ALLOWED_DEV_ORIGINS=host1,host2` 补充）。

如需改端口或仅限本机访问，可覆盖默认参数：

```bash
npm run dev -- -p 4000          # 指定端口（也可设置 PORT=4000）
npm run dev -- -H 127.0.0.1     # 仅监听本机回环地址
```

其他命令：

```bash
npm run build   # 生产构建
npm start       # 运行构建产物（默认同样监听 0.0.0.0:3000）
npm run lint    # 代码检查
```

## 目录

```
src/
  app/
    api/planner/        共享存储读写与备份/快照导出 API
    page.tsx            主页面入口
  components/           Planner 主界面、三种视图、详情面板、新建任务弹窗
  lib/
    types.ts            数据类型
    plannerOps.ts       纯函数数据校验与操作归约（前后端共用）
    plannerStorage.ts   原子写入、互斥锁、校验和、滚动备份与损坏恢复引擎
    store.ts            乐观更新 + localStorage 无损迁移 + 后端同步仓库
    derive.ts           由子任务推算状态和进度
    dates.ts            日期工具
orca-plugin/            Orca trusted-worker + components 侧边栏插件
```
