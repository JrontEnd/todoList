# 工作规划 TodoList · Orca 插件 (`local.todolist-planner`)

`trusted-worker` + `components` 侧边栏插件，与网页版 TodoList 共享同一份本地持久化数据文件：

- 默认共享文件：`~/.local/share/todolist-planner/planner.json`（位于 Git 工作区之外，不受分支切换或 worktree 清理影响）
- 数据安全机制：跨进程互斥锁 (`.planner.lock`) + SHA-256 校验和 + 原子写入 (`tmp -> fsync -> rename`) + 滚动备份 (`backups/`, 保留最近 50 份) + 永久快照 (`backups/snapshots/`) + 损坏隔离恢复 (`corrupted/` + `last-good.json`)
- Orca 集成能力：侧边栏任务查看/创建/状态切换/子任务拆分、底部状态栏待办计数、一键派发任务给 Orca Agent、Agent 完成/阻塞桌面提醒、一键创建永久快照

## 本地校验与加载

```bash
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
```

加载为开发插件（首次加载会展示权限清单并要求批准指纹）：

```bash
orca plugin dev load . --json
# 按提示核对权限后执行：
orca plugin dev load . --approve <fingerprint> --json
orca plugin open local.todolist-planner --panel planner
```
