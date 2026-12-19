import './protocol'
import os from 'node:os'
import path from 'node:path'
import { clearInterval as nodeClearInterval, setInterval as nodeSetInterval } from 'node:timers'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import {
  buildModel,
  createEmptyPlannerData,
  extractOrcaSessionId,
  formatAgentTaskTitle,
  sortDispatches,
  STATUS_LABEL,
  stripSessionPrefix,
  type BranchMode,
  type BranchOption,
  type DispatchPrefEntry,
  type DispatchPrefs,
  type DispatchRecord,
  type EffortLevel,
  type LaunchSurface,
  type PlannerOperation,
  type PlannerStatePayload,
  type ProjectOption,
  type Subtask,
  type TaskModel,
  type WorkspaceOption
} from './model'
import {
  createWorktreeAndLaunchViaCli,
  DEFAULT_MODEL_CATALOG,
  ensureProjectRegisteredInOrca,
  FALLBACK_AGENTS,
  focusAgentViaCli,
  launchAgentViaCli,
  listGitBranches,
  listInstalledAgents,
  listModelCatalog,
  resolveCliModelAndEffort,
  setAgentTitleViaCli,
  validateNewBranchName
} from './orcaCli'
import {
  CorruptedStoreError,
  createManualSnapshot,
  expandHome,
  isMemoryPath,
  mutatePlannerStore,
  readPlannerStore,
  readSharedDispatches,
  resolveDataFilePath,
  statDispatchesSignature,
  statSignature,
  writeSharedDispatches
} from './storage'

const DISPATCHES_KEY = 'dispatches'
const DISPATCH_PREFS_KEY = 'dispatchPrefs'
const MAX_DISPATCHES = 50
const POLL_INTERVAL_MS = 2500

interface PluginSettings {
  dataFilePath: string
  webAppUrl: string
  defaultAgent: string
  notifyOnAgentDone: boolean
  autoMoveDoingOnDispatch: boolean
  autoMarkDoneOnAgentSuccess: boolean
}

let pollTimer: NodeJS.Timeout | null = null

async function readSettings(orca: OrcaWorkerApi): Promise<PluginSettings> {
  const all = await orca.settings.get()
  return {
    dataFilePath: typeof all.dataFilePath === 'string' ? all.dataFilePath : '',
    webAppUrl:
      typeof all.webAppUrl === 'string' && all.webAppUrl.trim()
        ? all.webAppUrl.trim()
        : 'http://localhost:3000',
    defaultAgent:
      typeof all.defaultAgent === 'string' && all.defaultAgent.trim()
        ? all.defaultAgent.trim()
        : 'claude',
    notifyOnAgentDone:
      typeof all.notifyOnAgentDone === 'boolean' ? all.notifyOnAgentDone : true,
    autoMoveDoingOnDispatch:
      typeof all.autoMoveDoingOnDispatch === 'boolean' ? all.autoMoveDoingOnDispatch : true,
    autoMarkDoneOnAgentSuccess:
      typeof all.autoMarkDoneOnAgentSuccess === 'boolean'
        ? all.autoMarkDoneOnAgentSuccess
        : false
  }
}

function parseDispatches(raw: JsonValue | null): DispatchRecord[] {
  if (!Array.isArray(raw)) return []
  const out: DispatchRecord[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const r = item as Record<string, unknown>
    if (
      typeof r.terminalId === 'string' &&
      typeof r.taskId === 'string' &&
      typeof r.taskTitle === 'string' &&
      typeof r.workspaceId === 'string' &&
      typeof r.workspaceName === 'string' &&
      typeof r.agent === 'string' &&
      (r.agentState === 'working' ||
        r.agentState === 'blocked' ||
        r.agentState === 'waiting' ||
        r.agentState === 'done' ||
        r.agentState === 'closed') &&
      typeof r.launchedAt === 'number' &&
      typeof r.updatedAt === 'number'
    ) {
      out.push({
        terminalId: r.terminalId,
        orcaSessionId: typeof r.orcaSessionId === 'string' ? r.orcaSessionId : undefined,
        paneKey: typeof r.paneKey === 'string' ? r.paneKey : undefined,
        taskId: r.taskId,
        taskTitle: r.taskTitle,
        subId: typeof r.subId === 'string' ? r.subId : undefined,
        subtaskTitle: typeof r.subtaskTitle === 'string' ? r.subtaskTitle : undefined,
        workspaceId: r.workspaceId,
        workspaceName: r.workspaceName,
        projectPath: typeof r.projectPath === 'string' ? r.projectPath : undefined,
        branch: typeof r.branch === 'string' ? r.branch : undefined,
        createdBranch: typeof r.createdBranch === 'boolean' ? r.createdBranch : undefined,
        agent: r.agent,
        effort: typeof r.effort === 'string' ? r.effort : undefined,
        model: typeof r.model === 'string' ? r.model : undefined,
        surface:
          r.surface === 'chat' || r.surface === 'terminal' ? r.surface : undefined,
        agentState: r.agentState,
        outcome: typeof r.outcome === 'string' ? r.outcome : undefined,
        statusMessage: typeof r.statusMessage === 'string' ? r.statusMessage : undefined,
        toolName: typeof r.toolName === 'string' ? r.toolName : undefined,
        isLive: typeof r.isLive === 'boolean' ? r.isLive : undefined,
        source: r.source === 'discovered' ? 'discovered' : undefined,
        launchedAt: r.launchedAt,
        updatedAt: r.updatedAt
      })
    }
  }
  return out.slice(0, MAX_DISPATCHES)
}

function dispatchMatchesEvent(
  record: DispatchRecord,
  payload: { terminalId?: string; sessionId?: string; paneKey?: string }
): boolean {
  if (payload.terminalId && record.terminalId === payload.terminalId) return true
  const payloadSid = stripSessionPrefix(payload.sessionId)
  const recordSid =
    stripSessionPrefix(record.orcaSessionId) ??
    extractOrcaSessionId(record.terminalId) ??
    extractOrcaSessionId(record.paneKey)
  if (payloadSid && recordSid && payloadSid === recordSid) return true
  if (payload.paneKey && record.paneKey && record.paneKey === payload.paneKey) return true
  return false
}

async function loadDispatches(
  orca: OrcaWorkerApi,
  filePath?: string
): Promise<DispatchRecord[]> {
  if (filePath && !isMemoryPath(filePath)) {
    try {
      const sig = await statDispatchesSignature(filePath)
      if (sig !== 'missing') {
        const shared = await readSharedDispatches(filePath)
        return sortDispatches(shared).slice(0, MAX_DISPATCHES)
      }
    } catch {
      // Fall back to plugin storage if shared file cannot be read.
    }
  }
  try {
    return sortDispatches(parseDispatches(await orca.storage.get(DISPATCHES_KEY))).slice(
      0,
      MAX_DISPATCHES
    )
  } catch {
    return []
  }
}

async function saveDispatches(
  orca: OrcaWorkerApi,
  records: DispatchRecord[],
  filePath?: string
): Promise<void> {
  const capped = records.slice(0, MAX_DISPATCHES)
  const serialized: JsonValue = capped.map((d) => ({
    terminalId: d.terminalId,
    ...(d.orcaSessionId !== undefined ? { orcaSessionId: d.orcaSessionId } : {}),
    ...(d.paneKey !== undefined ? { paneKey: d.paneKey } : {}),
    taskId: d.taskId,
    taskTitle: d.taskTitle,
    ...(d.subId !== undefined ? { subId: d.subId } : {}),
    ...(d.subtaskTitle !== undefined ? { subtaskTitle: d.subtaskTitle } : {}),
    workspaceId: d.workspaceId,
    workspaceName: d.workspaceName,
    ...(d.projectPath !== undefined ? { projectPath: d.projectPath } : {}),
    ...(d.branch !== undefined ? { branch: d.branch } : {}),
    ...(d.createdBranch !== undefined ? { createdBranch: d.createdBranch } : {}),
    agent: d.agent,
    ...(d.effort !== undefined ? { effort: d.effort } : {}),
    ...(d.model !== undefined ? { model: d.model } : {}),
    ...(d.surface !== undefined ? { surface: d.surface } : {}),
    agentState: d.agentState,
    ...(d.outcome !== undefined ? { outcome: d.outcome } : {}),
    ...(d.statusMessage !== undefined ? { statusMessage: d.statusMessage } : {}),
    ...(d.toolName !== undefined ? { toolName: d.toolName } : {}),
    ...(d.isLive !== undefined ? { isLive: d.isLive } : {}),
    ...(d.source !== undefined ? { source: d.source } : {}),
    launchedAt: d.launchedAt,
    updatedAt: d.updatedAt
  }))
  await orca.storage.set(DISPATCHES_KEY, serialized)
  if (filePath && !isMemoryPath(filePath)) {
    await writeSharedDispatches(capped, filePath).catch(() => {
      // Keep plugin storage updated even if shared file lock contends briefly.
    })
  }
}

function isEffortValue(value: unknown): value is '' | EffortLevel {
  return (
    value === '' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'xhigh' ||
    value === 'max'
  )
}

function isBranchModeValue(value: unknown): value is BranchMode {
  return value === 'new' || value === 'existing'
}

function parsePrefEntry(raw: unknown): DispatchPrefEntry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const r = raw as Record<string, unknown>
  return {
    ...(typeof r.projectPath === 'string' && r.projectPath.trim()
      ? { projectPath: r.projectPath.trim() }
      : {}),
    ...(typeof r.branch === 'string' && r.branch.trim() ? { branch: r.branch.trim() } : {}),
    ...(isBranchModeValue(r.branchMode) ? { branchMode: r.branchMode } : {}),
    ...(typeof r.agent === 'string' && r.agent.trim() ? { agent: r.agent.trim() } : {}),
    ...(isEffortValue(r.effort) ? { effort: r.effort } : {}),
    ...(typeof r.model === 'string' ? { model: r.model.trim() } : {})
  }
}

async function loadDispatchPrefs(orca: OrcaWorkerApi): Promise<DispatchPrefs> {
  try {
    const raw = await orca.storage.get(DISPATCH_PREFS_KEY)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const obj = raw as Record<string, unknown>
    const base = parsePrefEntry(obj)
    const byLine: Record<string, DispatchPrefEntry> = {}
    if (obj.byLine && typeof obj.byLine === 'object' && !Array.isArray(obj.byLine)) {
      for (const [k, v] of Object.entries(obj.byLine as Record<string, unknown>)) {
        byLine[k] = parsePrefEntry(v)
      }
    }
    return { ...base, byLine }
  } catch {
    return {}
  }
}

async function saveDispatchPrefs(
  orca: OrcaWorkerApi,
  lineId: string,
  entry: DispatchPrefEntry
): Promise<void> {
  const prev = await loadDispatchPrefs(orca)
  const nextByLine: Record<string, JsonValue> = {}
  for (const [k, v] of Object.entries(prev.byLine ?? {})) {
    nextByLine[k] = {
      ...(v.projectPath ? { projectPath: v.projectPath } : {}),
      ...(v.branch ? { branch: v.branch } : {}),
      ...(v.branchMode ? { branchMode: v.branchMode } : {}),
      ...(v.agent ? { agent: v.agent } : {}),
      ...(v.effort !== undefined ? { effort: v.effort } : {}),
      ...(v.model !== undefined ? { model: v.model } : {})
    }
  }
  nextByLine[lineId] = {
    ...(entry.projectPath ? { projectPath: entry.projectPath } : {}),
    ...(entry.branch ? { branch: entry.branch } : {}),
    ...(entry.branchMode ? { branchMode: entry.branchMode } : {}),
    ...(entry.agent ? { agent: entry.agent } : {}),
    ...(entry.effort !== undefined ? { effort: entry.effort } : {}),
    ...(entry.model !== undefined ? { model: entry.model } : {})
  }
  const serialized: JsonValue = {
    ...(entry.projectPath ? { projectPath: entry.projectPath } : {}),
    ...(entry.branch ? { branch: entry.branch } : {}),
    ...(entry.branchMode ? { branchMode: entry.branchMode } : {}),
    ...(entry.agent ? { agent: entry.agent } : {}),
    ...(entry.effort !== undefined ? { effort: entry.effort } : {}),
    ...(entry.model !== undefined ? { model: entry.model } : {}),
    byLine: nextByLine
  }
  await orca.storage.set(DISPATCH_PREFS_KEY, serialized)
}

function buildAgentPrompt(
  task: TaskModel,
  subtask?: Subtask,
  extraPrompt?: string
): string {
  const extra = extraPrompt?.trim()
  if (subtask) {
    const lines: string[] = [
      `请帮我完成以下 TodoList 子任务：`,
      `- 当前目标子任务：${subtask.title}`,
      `- 所属父任务：${task.title}`,
      `- 所属工作线：${task.lineName}`,
      `- 父任务进度：${STATUS_LABEL[task.status]}（${task.doneCount}/${task.total} 子任务，${task.pct}%）`,
      `- 计划时间：${task.start} 至 ${task.end}`
    ]
    if (task.subtasks.length > 1) {
      lines.push(`- 完整子任务上下文：`)
      for (const s of task.subtasks) {
        const mark = s.id === subtask.id ? '👉 [当前目标]' : s.done ? '[x]' : '[ ]'
        lines.push(`  - ${mark} ${s.title}`)
      }
    }
    if (extra) {
      lines.push(`- 补充要求：${extra}`)
    }
    lines.push(
      ``,
      `请聚焦完成「${subtask.title}」这一步子任务，避免超出范围改动无关项；先检查当前工作区上下文再执行，如有阻塞或关键决策需要确认，请及时停下来向我说明。`
    )
    return lines.join('\n')
  }

  const lines: string[] = [
    `请帮我推进以下 TodoList 任务：`,
    `- 任务标题：${task.title}`,
    `- 所属工作线：${task.lineName}`,
    `- 当前状态：${STATUS_LABEL[task.status]}（进度 ${task.pct}%）`,
    `- 计划时间：${task.start} 至 ${task.end}`
  ]
  if (task.subtasks.length > 0) {
    lines.push(`- 子任务清单：`)
    for (const sub of task.subtasks) {
      lines.push(`  - [${sub.done ? 'x' : ' '}] ${sub.title}`)
    }
  }
  if (extra) {
    lines.push(`- 补充要求：${extra}`)
  }
  lines.push(
    ``,
    `请先检查当前工作区上下文，制定简洁的实现/执行步骤并推进未完成项；如有阻塞或关键决策需要确认，请及时停下来向我说明。`
  )
  return lines.join('\n')
}

async function loadStatePayload(
  orca: OrcaWorkerApi,
  filePath: string
): Promise<PlannerStatePayload> {
  const dispatches = await loadDispatches(orca, filePath)
  try {
    const store = await readPlannerStore(filePath)
    return {
      data: store.envelope.data,
      revision: store.envelope.revision,
      updatedAt: store.envelope.updatedAt,
      filePath: store.filePath,
      backupCount: store.backupCount,
      snapshotCount: store.snapshotCount,
      recoveredFromBackup: store.recoveredFromBackup ?? null,
      corruptedError: null,
      dispatches
    }
  } catch (err) {
    if (err instanceof CorruptedStoreError) {
      return {
        data: createEmptyPlannerData(),
        revision: 0,
        updatedAt: '',
        filePath,
        backupCount: 0,
        snapshotCount: 0,
        recoveredFromBackup: null,
        corruptedError: err.message,
        dispatches
      }
    }
    throw err
  }
}

async function updateStatusBar(
  orca: OrcaWorkerApi,
  state: PlannerStatePayload
): Promise<void> {
  let text = '待办 0'
  let tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' = 'neutral'
  let tooltip = `工作规划 TodoList（${state.filePath}）`

  if (state.corruptedError) {
    text = '待办 校验异常'
    tone = 'danger'
    tooltip = state.corruptedError
  } else {
    const { tasks } = buildModel(state.data)
    const doing = tasks.filter((t) => t.status === 'doing').length
    const todo = tasks.filter((t) => t.status === 'todo').length
    const done = tasks.filter((t) => t.status === 'done').length
    if (tasks.length === 0) {
      text = '待办 0'
      tone = 'neutral'
    } else if (doing === 0 && todo === 0) {
      text = `已完成 ${done}`
      tone = 'success'
    } else if (doing > 0) {
      text = `进行中 ${doing} · 待办 ${todo}`
      tone = 'accent'
    } else {
      text = `待办 ${todo}`
      tone = 'neutral'
    }
    if (state.recoveredFromBackup) {
      tone = 'warning'
      tooltip = `已从备份 ${state.recoveredFromBackup} 恢复 · ${tooltip}`
    } else {
      tooltip = `进行中 ${doing} · 待开始 ${todo} · 已完成 ${done}（rev ${state.revision}，点击刷新）`
    }
  }

  try {
    await orca.host.call('statusBar.update', {
      id: 'todo-summary',
      text,
      tone,
      tooltip
    })
  } catch {
    // statusBar.update may be unavailable in headless or test environments without desktop window.
  }
}

function isInternalOrcaPath(absPath: string): boolean {
  const norm = absPath.replace(/\\/g, '/')
  return norm.includes('/.orca/bots/') || norm.endsWith('/.orca/bots')
}

function makeWorktreeSlug(title: string, branch: string): string {
  const ascii = `${branch}-${title}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
  const stamp = Date.now().toString(36).slice(-4)
  return `${ascii || 'task'}-${stamp}`
}

function makeWorktreeName(
  title: string,
  baseBranch: string,
  customNewBranch?: string
): string {
  const trimmed = customNewBranch?.trim()
  if (trimmed) {
    const clean = trimmed
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
    if (clean) return clean
  }
  return makeWorktreeSlug(title, baseBranch || 'task')
}

async function buildProjectsAndWorkspaces(
  orca: OrcaWorkerApi,
  focusedWorkspaceId: string | null,
  skipGitProbe: boolean
): Promise<{ projects: ProjectOption[]; workspaces: WorkspaceOption[] }> {
  let rawWorkspaces: Array<{
    id: string
    name: string
    path: string
    branch: string | null
    kind: 'worktree' | 'folder'
    project: string | null
    projectId: string | null
  }> = []

  try {
    const list = await orca.host.call('workspace.list')
    rawWorkspaces = list.workspaces
      .map((w) => ({
        id: w.id,
        name: w.name,
        path: path.resolve(expandHome(w.path)),
        branch: w.branch ? w.branch.replace(/^refs\/heads\//, '') || null : null,
        kind: w.kind,
        project: w.project?.trim() || null,
        projectId: w.projectId ?? null
      }))
      .filter((w) => !isInternalOrcaPath(w.path))
  } catch {
    rawWorkspaces = []
  }

  let rawProjects: Array<{
    id: string
    name: string
    path: string
    kind: 'git' | 'folder'
  }> = []

  if (orca.host.has('project.list')) {
    try {
      const list = await orca.host.call('project.list')
      rawProjects = list.projects
        .filter((p) => !p.hidden)
        .map((p) => ({
          id: p.id,
          name: p.name.trim() || path.basename(p.path),
          path: path.resolve(expandHome(p.path)),
          kind: p.kind
        }))
        .filter((p) => !isInternalOrcaPath(p.path))
    } catch {
      rawProjects = []
    }
  }

  // Fallback when project.list is unavailable (e.g. minimal test mock host): group workspaces by project/path.
  if (rawProjects.length === 0 && rawWorkspaces.length > 0) {
    const grouped = new Map<
      string,
      { id: string; name: string; path: string; kind: 'git' | 'folder' }
    >()
    for (const w of rawWorkspaces) {
      if (w.id.includes('::workspace:')) continue
      const key = w.projectId || w.project || w.path
      if (!grouped.has(key)) {
        grouped.set(key, {
          id: w.projectId || w.id,
          name: w.project || w.name,
          path: w.path,
          kind: w.kind === 'worktree' ? 'git' : 'folder'
        })
      }
    }
    rawProjects = [...grouped.values()]
  }

  const homeDir = path.resolve(os.homedir())

  // Deduplicated workspaces by path (backwards compatibility).
  const wsByPath = new Map<string, { option: WorkspaceOption; primary: boolean }>()
  for (const w of rawWorkspaces) {
    const primary = !w.id.includes('::workspace:')
    const displayName = (primary && w.project) || w.name || w.project || path.basename(w.path)
    const option: WorkspaceOption = {
      id: w.id,
      name: displayName,
      path: w.path,
      branch: w.branch,
      kind: w.kind,
      project: w.project
    }
    const existing = wsByPath.get(w.path)
    if (!existing || (!existing.primary && primary)) {
      wsByPath.set(w.path, { option, primary })
    }
  }
  const workspaces = [...wsByPath.values()]
    .map((e) => e.option)
    .sort((a, b) => {
      const aHome = a.path === homeDir ? 1 : 0
      const bHome = b.path === homeDir ? 1 : 0
      if (aHome !== bHome) return aHome - bHome
      return a.name.localeCompare(b.name, 'zh-CN')
    })

  // Build unique ProjectOption[] with separate BranchOption[] per project.
  const projects = await Promise.all(
    rawProjects.map(async (proj): Promise<ProjectOption> => {
      const ownWts = rawWorkspaces.filter(
        (w) =>
          !w.id.includes('::workspace:') &&
          (w.projectId === proj.id || w.path === proj.path || w.project === proj.name)
      )
      const isActive = rawWorkspaces.some(
        (w) =>
          w.id === focusedWorkspaceId &&
          (w.projectId === proj.id || w.path === proj.path || w.project === proj.name)
      )

      const gitInfo =
        skipGitProbe || proj.path === homeDir
          ? { isGit: proj.kind === 'git', currentBranch: null, branches: [] as string[] }
          : await listGitBranches(proj.path)

      const branchMap = new Map<string, BranchOption>()
      for (const wt of ownWts) {
        if (!wt.branch) continue
        const wtActive = wt.id === focusedWorkspaceId
        const prev = branchMap.get(wt.branch)
        if (!prev || wtActive) {
          branchMap.set(wt.branch, {
            branch: wt.branch,
            worktreeId: wt.id,
            worktreeName: wt.name,
            worktreePath: wt.path,
            isCurrentHead: gitInfo.currentBranch === wt.branch,
            isActive: wtActive,
            hasWorktree: true
          })
        }
      }

      for (const b of gitInfo.branches) {
        if (branchMap.has(b)) continue
        const isCurrent = gitInfo.currentBranch === b
        const rootWt = ownWts.find((w) => w.path === proj.path)
        branchMap.set(b, {
          branch: b,
          ...(isCurrent && rootWt
            ? {
                worktreeId: rootWt.id,
                worktreeName: rootWt.name,
                worktreePath: rootWt.path
              }
            : {}),
          isCurrentHead: isCurrent,
          isActive: false,
          hasWorktree: isCurrent && Boolean(rootWt)
        })
      }

      const branches = [...branchMap.values()].sort((a, b) => {
        if (Boolean(a.isActive) !== Boolean(b.isActive)) return a.isActive ? -1 : 1
        if (a.hasWorktree !== b.hasWorktree) return a.hasWorktree ? -1 : 1
        if (Boolean(a.isCurrentHead) !== Boolean(b.isCurrentHead)) {
          return a.isCurrentHead ? -1 : 1
        }
        return a.branch.localeCompare(b.branch, 'zh-CN')
      })

      const rootWt = ownWts.find((w) => w.path === proj.path) ?? ownWts[0]
      return {
        id: proj.id,
        name: proj.path === homeDir ? '主目录 (~)' : proj.name,
        path: proj.path,
        kind: proj.kind,
        isGit: proj.kind === 'git' || gitInfo.isGit,
        isActive,
        ...(rootWt ? { rootWorktreeId: rootWt.id } : {}),
        branches
      }
    })
  )

  projects.sort((a, b) => {
    const aHome = a.path === homeDir ? 1 : 0
    const bHome = b.path === homeDir ? 1 : 0
    if (aHome !== bHome) return aHome - bHome
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-CN')
  })

  return { projects, workspaces }
}

export default function activate(orca: OrcaWorkerApi): void {
  let lastSig = ''
  let lastDispatchSig = ''
  let lastFilePath = ''

  async function currentFilePath(): Promise<string> {
    const settings = await readSettings(orca)
    return resolveDataFilePath(settings.dataFilePath)
  }

  async function refreshAndBroadcast(forceBroadcast: boolean): Promise<PlannerStatePayload> {
    const filePath = await currentFilePath()
    const state = await loadStatePayload(orca, filePath)
    lastFilePath = filePath
    lastSig = await statSignature(filePath)
    lastDispatchSig = await statDispatchesSignature(filePath)
    await updateStatusBar(orca, state)
    if (forceBroadcast) {
      orca.panels.post('planner.changed', state)
    }
    return state
  }

  // Initial status bar sync (read-only: never creates or overwrites user data on startup).
  void refreshAndBroadcast(false).catch((err) => {
    orca.log(`initial sync failed: ${err instanceof Error ? err.message : String(err)}`)
  })

  // Lightweight stat-based watcher (avoids Linux fs.inotify instance exhaustion).
  if (pollTimer) nodeClearInterval(pollTimer)
  pollTimer = nodeSetInterval(() => {
    void (async () => {
      const filePath = await currentFilePath()
      if (isMemoryPath(filePath)) return
      const [sig, dispatchSig] = await Promise.all([
        statSignature(filePath),
        statDispatchesSignature(filePath)
      ])
      if (filePath !== lastFilePath || sig !== lastSig) {
        lastFilePath = filePath
        lastSig = sig
        lastDispatchSig = dispatchSig
        const state = await loadStatePayload(orca, filePath)
        await updateStatusBar(orca, state)
        orca.panels.post('planner.changed', state)
      } else if (dispatchSig !== lastDispatchSig) {
        lastDispatchSig = dispatchSig
        const dispatches = await loadDispatches(orca, filePath)
        orca.panels.post('planner.dispatchUpdated', { dispatches })
      }
    })().catch(() => {})
  }, POLL_INTERVAL_MS)
  pollTimer.unref()

  orca.settings.onDidChange(({ key }) => {
    if (key === 'dataFilePath') {
      void refreshAndBroadcast(true).catch(() => {})
    }
  })

  orca.panels.handle('planner.get', async () => {
    const filePath = await currentFilePath()
    const state = await loadStatePayload(orca, filePath)
    lastFilePath = filePath
    lastSig = await statSignature(filePath)
    lastDispatchSig = await statDispatchesSignature(filePath)
    await updateStatusBar(orca, state)
    return state
  })

  orca.panels.handle('planner.mutate', async ({ op }: { op: PlannerOperation }) => {
    const filePath = await currentFilePath()
    const result = await mutatePlannerStore(op, filePath)
    const dispatches = await loadDispatches(orca, filePath)
    const state: PlannerStatePayload = {
      data: result.envelope.data,
      revision: result.envelope.revision,
      updatedAt: result.envelope.updatedAt,
      filePath: result.filePath,
      backupCount: result.backupCount,
      snapshotCount: result.snapshotCount,
      recoveredFromBackup: result.recoveredFromBackup ?? null,
      corruptedError: null,
      dispatches
    }
    lastFilePath = filePath
    lastSig = await statSignature(filePath)
    lastDispatchSig = await statDispatchesSignature(filePath)
    await updateStatusBar(orca, state)
    orca.panels.post('planner.changed', state)
    return state
  })

  orca.panels.handle('planner.backup', async (input) => {
    const filePath = await currentFilePath()
    const label = input?.label?.trim() || 'orca-panel'
    const snap = await createManualSnapshot(label, filePath)
    const state = await loadStatePayload(orca, filePath)
    await updateStatusBar(orca, state)
    orca.panels.post('planner.changed', state)
    return snap
  })

  orca.panels.handle('planner.workspaces', async () => {
    const settings = await readSettings(orca)
    const filePath = resolveDataFilePath(settings.dataFilePath)
    let focusedWorkspaceId: string | null = null

    try {
      const ctx = await orca.host.call('workspace.readContext')
      focusedWorkspaceId = ctx?.workspaceId ?? null
    } catch {
      focusedWorkspaceId = null
    }

    const skipCliProbe = isMemoryPath(filePath)
    const [{ projects, workspaces }, agents, modelCatalog, prefs] = await Promise.all([
      buildProjectsAndWorkspaces(orca, focusedWorkspaceId, skipCliProbe),
      skipCliProbe ? Promise.resolve(FALLBACK_AGENTS) : listInstalledAgents(),
      skipCliProbe ? Promise.resolve(DEFAULT_MODEL_CATALOG) : listModelCatalog(),
      loadDispatchPrefs(orca)
    ])

    return {
      focusedWorkspaceId,
      projects,
      workspaces,
      agents,
      modelCatalog,
      defaultAgent: settings.defaultAgent,
      webAppUrl: settings.webAppUrl,
      prefs
    }
  })

  orca.panels.handle('planner.branches', async ({ projectPath }) => {
    const trimmed = projectPath.trim()
    if (!trimmed) return { isGit: false, branches: [] }
    const absPath = path.resolve(expandHome(trimmed))
    const { projects } = await buildProjectsAndWorkspaces(orca, null, false)
    const matched =
      projects.find((p) => p.path === absPath) ??
      projects.find((p) => p.branches.some((b) => b.worktreePath === absPath))
    if (matched) return { isGit: matched.isGit, branches: matched.branches }

    const gitInfo = await listGitBranches(absPath)
    if (!gitInfo.isGit) return { isGit: false, branches: [] }
    const branches: BranchOption[] = gitInfo.branches
      .map((b) => ({
        branch: b,
        isCurrentHead: gitInfo.currentBranch === b,
        hasWorktree: false
      }))
      .sort((a, b) => {
        if (Boolean(a.isCurrentHead) !== Boolean(b.isCurrentHead)) {
          return a.isCurrentHead ? -1 : 1
        }
        return a.branch.localeCompare(b.branch, 'zh-CN')
      })
    return { isGit: true, branches }
  })

  orca.panels.handle(
    'planner.dispatch',
    async ({
      taskId,
      subId,
      workspaceId,
      projectPath,
      branch,
      branchMode,
      newBranch,
      agent,
      effort,
      model,
      surface,
      extraPrompt,
      focus
    }) => {
      const settings = await readSettings(orca)
      const filePath = resolveDataFilePath(settings.dataFilePath)
      const before = await loadStatePayload(orca, filePath)
      if (before.corruptedError) {
        throw new Error(before.corruptedError)
      }

      const { tasks } = buildModel(before.data)
      const task = tasks.find((t) => t.id === taskId)
      if (!task) {
        throw new Error(`未找到任务 ${taskId}`)
      }

      let subtask: Subtask | undefined
      if (subId) {
        subtask = task.subtasks.find((s) => s.id === subId)
        if (!subtask) {
          throw new Error(`未找到子任务 ${subId}`)
        }
      }

      const cleanedNewBranch = newBranch?.trim() || ''
      const branchValidationError = validateNewBranchName(cleanedNewBranch)
      if (branchValidationError) {
        throw new Error(branchValidationError)
      }

      const chosenAgent = agent?.trim() || settings.defaultAgent
      const catalog = isMemoryPath(filePath)
        ? DEFAULT_MODEL_CATALOG
        : await listModelCatalog()
      const resolved = resolveCliModelAndEffort(chosenAgent, catalog, model, effort)

      let wsList: Array<{
        id: string
        name: string
        path: string
        branch: string | null
        kind: 'worktree' | 'folder'
        projectId: string | null
      }> = []
      try {
        const list = await orca.host.call('workspace.list')
        wsList = list.workspaces.map((w) => ({
          id: w.id,
          name: w.name,
          path: path.resolve(expandHome(w.path)),
          branch: w.branch ? w.branch.replace(/^refs\/heads\//, '') || null : null,
          kind: w.kind,
          projectId: w.projectId ?? null
        }))
      } catch {
        wsList = []
      }

      const trimmedPath = projectPath?.trim() || ''
      const normalizedInputPath = trimmedPath ? path.resolve(expandHome(trimmedPath)) : ''

      const { projects } = await buildProjectsAndWorkspaces(
        orca,
        null,
        isMemoryPath(filePath)
      )
      const matchedProject = normalizedInputPath
        ? (projects.find((p) => p.path === normalizedInputPath) ??
          projects.find((p) => p.branches.some((b) => b.worktreePath === normalizedInputPath)))
        : undefined
      const matchedWorktreeBranch =
        matchedProject && matchedProject.path !== normalizedInputPath
          ? matchedProject.branches.find((b) => b.worktreePath === normalizedInputPath)
          : undefined
      const chosenBranch = branch?.trim() || matchedWorktreeBranch?.branch || ''
      const branchMatch =
        chosenBranch && matchedProject
          ? matchedProject.branches.find((b) => b.branch === chosenBranch)
          : undefined

      let matchedWorkspace = branchMatch?.worktreeId
        ? wsList.find((w) => w.id === branchMatch.worktreeId)
        : matchedWorktreeBranch?.worktreeId
          ? wsList.find((w) => w.id === matchedWorktreeBranch.worktreeId)
          : matchedProject?.rootWorktreeId
            ? wsList.find((w) => w.id === matchedProject.rootWorktreeId)
            : workspaceId
              ? wsList.find((w) => w.id === workspaceId)
              : undefined

      if (!matchedWorkspace && normalizedInputPath) {
        matchedWorkspace =
          wsList.find(
            (w) => !w.id.includes('::workspace:') && w.path === normalizedInputPath
          ) ?? wsList.find((w) => w.path === normalizedInputPath)
      }

      const repoPath =
        matchedProject?.path ||
        normalizedInputPath ||
        (matchedWorkspace ? matchedWorkspace.path : '')
      const resolvedProjectPath =
        normalizedInputPath ||
        (matchedWorkspace ? matchedWorkspace.path : '')
      if (!matchedWorkspace && !resolvedProjectPath) {
        throw new Error('请指定项目地址或选择一个 Orca 项目')
      }

      const prompt = buildAgentPrompt(task, subtask, extraPrompt)
      const gitInfo =
        !isMemoryPath(filePath) && repoPath
          ? await listGitBranches(repoPath)
          : { isGit: false, currentBranch: null, branches: [] as string[] }

      const effectiveBranchMode: BranchMode =
        branchMode ?? (cleanedNewBranch ? 'new' : 'existing')

      let registeredProject: {
        absPath: string
        selector: string
        autoAdded: boolean
        kind: 'git' | 'folder'
      } | null = null
      if (!matchedProject && !matchedWorkspace && resolvedProjectPath) {
        const knownPaths = new Set(wsList.map((w) => w.path))
        registeredProject = await ensureProjectRegisteredInOrca(
          resolvedProjectPath,
          knownPaths,
          gitInfo.isGit
        )
      }

      const projectKind: 'git' | 'folder' =
        matchedProject?.kind ??
        registeredProject?.kind ??
        (matchedWorkspace?.kind === 'worktree' ? 'git' : gitInfo.isGit ? 'git' : 'folder')
      const supportsGitWorktree = projectKind === 'git'

      if (effectiveBranchMode === 'new') {
        if (!gitInfo.isGit && projectKind !== 'git') {
          throw new Error('当前项目不是 Git 仓库，无法创建新分支。')
        }
        if (!supportsGitWorktree) {
          throw new Error(
            '该项目在 Orca 中是以普通文件夹（folder）方式导入的，暂不支持创建 Git 新分支 worktree；请在 Orca 中以 Git 仓库重新导入，或切换为「已有工作区」模式。'
          )
        }
      }

      const shouldCreateWorktreeForBranch =
        supportsGitWorktree &&
        (effectiveBranchMode === 'new' ||
          (Boolean(chosenBranch) &&
            !branchMatch?.hasWorktree &&
            gitInfo.currentBranch !== chosenBranch))

      const needsCliLaunch =
        shouldCreateWorktreeForBranch ||
        Boolean(resolved.cliEffort) ||
        Boolean(resolved.cliModel) ||
        Boolean(surface) ||
        Boolean(focus) ||
        !matchedWorkspace

      let terminalId = ''
      let launchedSessionId: string | undefined
      let launchedSurface: LaunchSurface | undefined = surface
      let resolvedWorkspaceId = matchedWorkspace?.id ?? resolvedProjectPath
      let workspaceName =
        matchedProject?.name ??
        matchedWorkspace?.name ??
        (path.basename(resolvedProjectPath) || resolvedProjectPath)
      let dispatchProjectPath = matchedWorkspace?.path ?? resolvedProjectPath
      let dispatchBranch = chosenBranch || gitInfo.currentBranch || ''
      let createdBranch = false

      if (shouldCreateWorktreeForBranch) {
        createdBranch = true
        const baseBranch = chosenBranch || gitInfo.currentBranch || ''
        const targetRepoPath =
          matchedProject?.path ?? registeredProject?.absPath ?? repoPath
        const launched = await createWorktreeAndLaunchViaCli({
          repoSelector: `path:${targetRepoPath}`,
          name: makeWorktreeName(
            subtask?.title ?? task.title,
            baseBranch,
            cleanedNewBranch || undefined
          ),
          baseBranch: baseBranch || undefined,
          newBranch: cleanedNewBranch || undefined,
          agent: chosenAgent,
          prompt,
          model: resolved.cliModel,
          effort: resolved.cliEffort,
          surface,
          focus: focus === true
        })
        terminalId = launched.handle
        launchedSessionId = launched.orcaSessionId
        launchedSurface = launched.surface ?? launchedSurface
        if (launched.worktreeId) resolvedWorkspaceId = launched.worktreeId
        if (launched.worktreePath) dispatchProjectPath = launched.worktreePath
        if (launched.worktreeName) workspaceName = launched.worktreeName
        if (launched.branch) dispatchBranch = launched.branch
      } else if (needsCliLaunch) {
        let selector: string
        let fallbackPathSelector: string | null = null
        if (matchedWorkspace) {
          const matchedAbs = matchedWorkspace.path
          if (
            matchedWorkspace.id.startsWith('identity:') ||
            matchedWorkspace.id.startsWith('folder:')
          ) {
            selector = matchedWorkspace.id
            fallbackPathSelector = `path:${matchedAbs}`
          } else if (matchedWorkspace.id.includes('::')) {
            selector = `id:${matchedWorkspace.id}`
            fallbackPathSelector = `path:${matchedAbs}`
          } else {
            selector = `path:${matchedAbs}`
          }
        } else if (registeredProject) {
          selector = registeredProject.selector
        } else {
          const knownPaths = new Set(wsList.map((w) => w.path))
          const registered = await ensureProjectRegisteredInOrca(
            resolvedProjectPath,
            knownPaths,
            gitInfo.isGit
          )
          selector = registered.selector
        }

        let launched
        try {
          launched = await launchAgentViaCli({
            worktreeSelector: selector,
            agent: chosenAgent,
            prompt,
            model: resolved.cliModel,
            effort: resolved.cliEffort,
            surface,
            focus: focus === true
          })
        } catch (err) {
          if (
            fallbackPathSelector &&
            err instanceof Error &&
            err.message.includes('selector_not_found')
          ) {
            launched = await launchAgentViaCli({
              worktreeSelector: fallbackPathSelector,
              agent: chosenAgent,
              prompt,
              model: resolved.cliModel,
              effort: resolved.cliEffort,
              surface,
              focus: focus === true
            })
          } else {
            throw err
          }
        }
        terminalId = launched.handle
        launchedSessionId = launched.orcaSessionId
        launchedSurface = launched.surface ?? launchedSurface
      } else {
        const launched = await orca.host.call('agent.launch', {
          workspaceId: matchedWorkspace!.id,
          agent: chosenAgent,
          prompt
        })
        terminalId = launched.terminalId
        launchedSurface = 'terminal'
      }

      await saveDispatchPrefs(orca, task.lineId, {
        projectPath: repoPath || undefined,
        branch: chosenBranch || undefined,
        ...(supportsGitWorktree ? { branchMode: effectiveBranchMode } : {}),
        agent: chosenAgent,
        effort: resolved.displayEffort ?? '',
        model: model?.trim() || ''
      }).catch(() => {})

      const now = Date.now()
      const inferredSid =
        stripSessionPrefix(launchedSessionId) ??
        extractOrcaSessionId(terminalId) ??
        (launchedSurface === 'chat' && terminalId && !terminalId.startsWith('term_')
          ? stripSessionPrefix(terminalId)
          : undefined)

      const agentTitle = formatAgentTaskTitle(task.title, subtask?.title)
      if (!isMemoryPath(filePath) && agentTitle) {
        await setAgentTitleViaCli({
          handle: terminalId,
          orcaSessionId: inferredSid,
          surface: launchedSurface,
          title: agentTitle
        }).catch(() => false)
      }

      const dispatch: DispatchRecord = {
        terminalId,
        ...(inferredSid ? { orcaSessionId: inferredSid } : {}),
        taskId: task.id,
        taskTitle: task.title,
        ...(subtask ? { subId: subtask.id, subtaskTitle: subtask.title } : {}),
        workspaceId: resolvedWorkspaceId,
        workspaceName,
        ...(dispatchProjectPath ? { projectPath: dispatchProjectPath } : {}),
        ...(dispatchBranch ? { branch: dispatchBranch } : {}),
        ...(createdBranch ? { createdBranch: true } : {}),
        agent: chosenAgent,
        ...(resolved.displayEffort ? { effort: resolved.displayEffort } : {}),
        ...(resolved.displayModel ? { model: resolved.displayModel } : {}),
        ...(launchedSurface ? { surface: launchedSurface } : {}),
        agentState: 'working',
        isLive: true,
        source: 'dispatch',
        launchedAt: now,
        updatedAt: now
      }

      const existing = await loadDispatches(orca, filePath)
      const nextDispatches = [
        dispatch,
        ...existing.filter((d) => d.terminalId !== dispatch.terminalId)
      ].slice(0, MAX_DISPATCHES)
      await saveDispatches(orca, nextDispatches, filePath)
      lastDispatchSig = await statDispatchesSignature(filePath)

      // Optionally move todo -> doing using atomic locked mutation.
      let finalState: PlannerStatePayload
      if (settings.autoMoveDoingOnDispatch && task.status === 'todo') {
        const mutated = await mutatePlannerStore(
          { op: 'moveTask', taskId: task.id, lineId: task.lineId, status: 'doing' },
          filePath
        )
        finalState = {
          data: mutated.envelope.data,
          revision: mutated.envelope.revision,
          updatedAt: mutated.envelope.updatedAt,
          filePath: mutated.filePath,
          backupCount: mutated.backupCount,
          snapshotCount: mutated.snapshotCount,
          recoveredFromBackup: mutated.recoveredFromBackup ?? null,
          corruptedError: null,
          dispatches: nextDispatches
        }
        lastFilePath = filePath
        lastSig = await statSignature(filePath)
      } else {
        finalState = { ...before, dispatches: nextDispatches }
      }

      await updateStatusBar(orca, finalState)
      orca.panels.post('planner.changed', finalState)
      orca.panels.post('planner.dispatchUpdated', { dispatches: nextDispatches })
      return {
        terminalId,
        dispatch,
        state: finalState
      }
    }
  )

  orca.panels.handle('planner.focus', async ({ terminalId, workspaceId, projectPath }) => {
    return focusAgentViaCli({
      handle: terminalId,
      worktreeId: workspaceId,
      projectPath
    })
  })

  orca.events.on('agent.status.changed', async (payload) => {
    if (!payload.terminalId && !payload.sessionId && !payload.paneKey) return
    const filePath = await currentFilePath()
    const existing = await loadDispatches(orca, filePath)
    const idx = existing.findIndex((d) => dispatchMatchesEvent(d, payload))
    if (idx === -1) return

    const current = existing[idx]
    const outcome = payload.mainAgent?.outcome
    const nextSid = stripSessionPrefix(payload.sessionId) ?? current.orcaSessionId
    const nextPaneKey = payload.paneKey?.trim() || current.paneKey
    const updated: DispatchRecord = {
      ...current,
      ...(nextSid ? { orcaSessionId: nextSid } : {}),
      ...(nextPaneKey ? { paneKey: nextPaneKey } : {}),
      agentState: payload.state,
      outcome: outcome ?? current.outcome,
      isLive: true,
      updatedAt: payload.receivedAt || Date.now()
    }
    const nextDispatches = existing.map((d, i) => (i === idx ? updated : d))
    await saveDispatches(orca, nextDispatches, filePath)
    lastDispatchSig = await statDispatchesSignature(filePath)
    orca.panels.post('planner.dispatchUpdated', { dispatches: nextDispatches })

    const settings = await readSettings(orca)
    let autoCompleted = false

    if (
      payload.state === 'done' &&
      outcome === 'success' &&
      settings.autoMarkDoneOnAgentSuccess
    ) {
      const filePath = resolveDataFilePath(settings.dataFilePath)
      try {
        const currentStore = await readPlannerStore(filePath)
        const target = currentStore.envelope.data.tasks.find(
          (t) => t.id === updated.taskId
        )
        if (target) {
          if (updated.subId) {
            await mutatePlannerStore(
              {
                op: 'setSubtaskDone',
                taskId: target.id,
                subId: updated.subId,
                done: true
              },
              filePath
            )
          } else {
            await mutatePlannerStore(
              { op: 'moveTask', taskId: target.id, lineId: target.lineId, status: 'done' },
              filePath
            )
          }
          autoCompleted = true
          await refreshAndBroadcast(true)
        }
      } catch (err) {
        orca.log(
          `auto-complete failed: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    if (
      settings.notifyOnAgentDone &&
      (payload.state === 'done' || payload.state === 'blocked')
    ) {
      const subjectLabel = updated.subtaskTitle
        ? `子任务「${updated.subtaskTitle}」（${updated.taskTitle}）`
        : `任务「${updated.taskTitle}」`
      const title =
        payload.state === 'done'
          ? `${updated.subtaskTitle ? '子任务' : '任务'} Agent 已完成：${updated.subtaskTitle ?? updated.taskTitle}`
          : `${updated.subtaskTitle ? '子任务' : '任务'} Agent 等待确认：${updated.subtaskTitle ?? updated.taskTitle}`
      const body =
        payload.state === 'done'
          ? autoCompleted
            ? `${updated.agent} 在 ${updated.workspaceName} 完成${subjectLabel}，已自动勾选完成。`
            : `${updated.agent} 在 ${updated.workspaceName} 执行结束（${outcome ?? 'done'}）：${subjectLabel}，请在工作规划中复核结果。`
          : `${updated.agent} 在 ${updated.workspaceName} 推进${subjectLabel}时需要你确认下一步操作。`
      try {
        await orca.host.call('notifications.show', { title, body })
      } catch {
        // Ignore notification errors in non-desktop test hosts.
      }
    }
  })

  orca.commands.register('todolist.refresh', async () => {
    const state = await refreshAndBroadcast(true)
    if (state.corruptedError) return `校验异常：${state.corruptedError}`
    const { tasks } = buildModel(state.data)
    const doing = tasks.filter((t) => t.status === 'doing').length
    const todo = tasks.filter((t) => t.status === 'todo').length
    const done = tasks.filter((t) => t.status === 'done').length
    return `工作规划已刷新：进行中 ${doing} · 待开始 ${todo} · 已完成 ${done}（rev ${state.revision}）`
  })

  orca.commands.register('todolist.backup', async () => {
    const filePath = await currentFilePath()
    const snap = await createManualSnapshot('orca-command', filePath)
    const state = await refreshAndBroadcast(true)
    try {
      await orca.host.call('notifications.show', {
        title: '工作规划已创建永久备份快照',
        body: `${snap.snapshotName}（rev ${state.revision}）`
      })
    } catch {
      // Ignore notification errors.
    }
    return `已创建永久备份快照：${snap.snapshotPath}`
  })
}

export function deactivate(): void {
  if (pollTimer) {
    nodeClearInterval(pollTimer)
    pollTimer = null
  }
}
