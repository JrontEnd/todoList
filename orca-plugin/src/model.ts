export type Status = 'todo' | 'doing' | 'done'

export const STATUS_ORDER: Status[] = ['todo', 'doing', 'done']

export const STATUS_LABEL: Record<Status, string> = {
  todo: '待开始',
  doing: '进行中',
  done: '已完成'
}

export const LINE_COLORS = [
  '#2F5BEA',
  '#C2570C',
  '#0F7D72',
  '#6D44C9',
  '#B4235A',
  '#3F7D20',
  '#8A6D00',
  '#1F6FB2'
]

export interface Subtask {
  id: string
  title: string
  done: boolean
}

export interface Task {
  id: string
  lineId: string
  title: string
  owner: string
  start: string
  end: string
  subtasks: Subtask[]
  manualStatus: Status
}

export interface Line {
  id: string
  name: string
  color: string
  lead: string
}

export interface PlannerData {
  version: 1
  lines: Line[]
  tasks: Task[]
}

export interface PlannerEnvelope {
  schemaVersion: 1
  revision: number
  updatedAt: string
  checksum: string
  data: PlannerData
}

export type PlannerOperation =
  | { op: 'addLine'; id?: string; name: string; lead: string }
  | {
      op: 'addTask'
      id?: string
      lineId: string
      title: string
      owner: string
      start: string
      end: string
    }
  | { op: 'removeTask'; taskId: string }
  | { op: 'moveTask'; taskId: string; lineId: string; status: Status }
  | { op: 'setTaskDates'; taskId: string; start: string; end: string }
  | { op: 'setManualStatus'; taskId: string; status: Status }
  | { op: 'toggleSubtask'; taskId: string; subId: string }
  | { op: 'setSubtaskDone'; taskId: string; subId: string; done: boolean }
  | { op: 'addSubtask'; id?: string; taskId: string; title: string }
  | { op: 'removeSubtask'; taskId: string; subId: string }
  | { op: 'importMerge'; data: PlannerData }
  | { op: 'clearAll' }

export interface TaskModel extends Task {
  status: Status
  pct: number
  doneCount: number
  total: number
  color: string
  lineName: string
}

export interface LineModel extends Line {
  pct: number
  taskCount: number
  openCount: number
}

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type EffortChoice = 'default' | EffortLevel
export type LaunchSurface = 'chat' | 'terminal'
export type BranchMode = 'new' | 'existing'

export const EFFORT_LABEL: Record<EffortLevel, string> = {
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大'
}

export interface ModelFamilyOption {
  id: string
  label: string
  efforts: EffortLevel[]
  defaultEffort?: EffortLevel
  effortModelIds?: Partial<Record<EffortLevel, string>>
}

export interface AgentOption {
  id: string
  name: string
  installed: boolean
  isDefault: boolean
  supportsModelSelection?: boolean
}

export interface BranchOption {
  branch: string
  worktreeId?: string
  worktreeName?: string
  worktreePath?: string
  isCurrentHead?: boolean
  isActive?: boolean
  hasWorktree: boolean
}

export interface ProjectOption {
  id: string
  name: string
  path: string
  kind: 'git' | 'folder'
  isGit: boolean
  isActive: boolean
  rootWorktreeId?: string
  branches: BranchOption[]
}

export interface DispatchPrefEntry {
  projectPath?: string
  branch?: string
  branchMode?: BranchMode
  agent?: string
  effort?: '' | EffortLevel
  model?: string
}

export interface DispatchPrefs extends DispatchPrefEntry {
  byLine?: Record<string, DispatchPrefEntry>
}

export type AgentLiveState = 'working' | 'blocked' | 'waiting' | 'done' | 'closed'

export interface DispatchRecord {
  terminalId: string
  orcaSessionId?: string
  paneKey?: string
  taskId: string
  taskTitle: string
  subId?: string
  subtaskTitle?: string
  workspaceId: string
  workspaceName: string
  projectPath?: string
  branch?: string
  createdBranch?: boolean
  agent: string
  effort?: string
  model?: string
  surface?: LaunchSurface
  agentState: AgentLiveState
  outcome?: string
  statusMessage?: string
  toolName?: string
  isLive?: boolean
  source?: 'dispatch' | 'discovered'
  launchedAt: number
  updatedAt: number
}

export function stripSessionPrefix(raw?: string | null): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('orca_session_id:')) {
    const cleaned = trimmed.slice('orca_session_id:'.length).trim()
    return cleaned || undefined
  }
  if (trimmed.startsWith('structured-agent-session-')) {
    const withoutPrefix = trimmed.slice('structured-agent-session-'.length)
    const colonIdx = withoutPrefix.indexOf(':')
    const cleaned = (colonIdx >= 0 ? withoutPrefix.slice(0, colonIdx) : withoutPrefix).trim()
    return cleaned || undefined
  }
  return trimmed
}

export function extractOrcaSessionId(raw?: string | null): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  if (
    trimmed.startsWith('orca_session_id:') ||
    trimmed.startsWith('structured-agent-session-')
  ) {
    return stripSessionPrefix(trimmed)
  }
  return undefined
}

const MAX_AGENT_TITLE_LENGTH = 120

export function formatAgentTaskTitle(
  taskTitle: string,
  subtaskTitle?: string | null
): string {
  const raw = (subtaskTitle?.trim() || taskTitle?.trim() || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!raw) return ''
  if (raw.length <= MAX_AGENT_TITLE_LENGTH) return raw
  return `${raw.slice(0, MAX_AGENT_TITLE_LENGTH - 1).trimEnd()}…`
}

export function buildOrcaRenameArgs(input: {
  handle?: string | null
  orcaSessionId?: string | null
  surface?: LaunchSurface
  title: string
}): { kind: 'chat' | 'terminal'; args: string[] } | null {
  const cleanTitle = input.title.replace(/\s+/g, ' ').trim()
  if (!cleanTitle) return null

  const handle = input.handle?.trim() ?? ''
  if (handle.startsWith('term_')) {
    return {
      kind: 'terminal',
      args: ['terminal', 'rename', '--terminal', handle, `--title=${cleanTitle}`]
    }
  }

  const isChat =
    input.surface === 'chat' ||
    handle.startsWith('orca_session_id:') ||
    handle.startsWith('structured-agent-session-')

  if (isChat) {
    const sessionId =
      stripSessionPrefix(input.orcaSessionId) ??
      extractOrcaSessionId(handle) ??
      (handle ? stripSessionPrefix(handle) : undefined)
    if (!sessionId) return null
    return {
      kind: 'chat',
      args: ['chat', 'rename', '--session', sessionId, `--name=${cleanTitle}`]
    }
  }

  return null
}

export function agentStatePriority(state: AgentLiveState): number {
  switch (state) {
    case 'blocked':
      return 5
    case 'working':
      return 4
    case 'waiting':
      return 3
    case 'done':
      return 2
    case 'closed':
      return 1
  }
}

export function sortDispatches(records: DispatchRecord[]): DispatchRecord[] {
  return [...records].sort((a, b) => {
    const pDiff = agentStatePriority(b.agentState) - agentStatePriority(a.agentState)
    if (pDiff !== 0) return pDiff
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
    return b.launchedAt - a.launchedAt
  })
}

export interface WorkspaceOption {
  id: string
  name: string
  path: string
  branch: string | null
  kind: 'worktree' | 'folder'
  project: string | null
}

export interface PlannerStatePayload {
  data: PlannerData
  revision: number
  updatedAt: string
  filePath: string
  backupCount: number
  snapshotCount: number
  recoveredFromBackup: string | null
  corruptedError: string | null
  dispatches: DispatchRecord[]
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function createEmptyPlannerData(): PlannerData {
  return { version: 1, lines: [], tasks: [] }
}

export function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

export function isStatus(value: unknown): value is Status {
  return value === 'todo' || value === 'doing' || value === 'done'
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export function taskProgress(task: Task): {
  status: Status
  pct: number
  doneCount: number
  total: number
} {
  const total = task.subtasks.length
  const doneCount = task.subtasks.filter((s) => s.done).length
  let status: Status
  let pct: number
  if (total > 0) {
    if (doneCount === total) {
      status = task.manualStatus === 'doing' ? 'doing' : 'done'
    } else if (doneCount > 0) {
      status = 'doing'
    } else {
      status = task.manualStatus === 'doing' ? 'doing' : 'todo'
    }
    pct = Math.round((doneCount / total) * 100)
  } else {
    status = task.manualStatus
    pct = status === 'done' ? 100 : 0
  }
  return { status, pct, doneCount, total }
}

export function buildModel(data: PlannerData): { lines: LineModel[]; tasks: TaskModel[] } {
  const lineById = new Map(data.lines.map((l) => [l.id, l]))
  const tasks: TaskModel[] = data.tasks.flatMap((t) => {
    const line = lineById.get(t.lineId)
    if (!line) return []
    return [{ ...t, ...taskProgress(t), color: line.color, lineName: line.name }]
  })
  const lines: LineModel[] = data.lines.map((l) => {
    const own = tasks.filter((t) => t.lineId === l.id)
    const pct = own.length
      ? Math.round(own.reduce((sum, t) => sum + t.pct, 0) / own.length)
      : 0
    return {
      ...l,
      pct,
      taskCount: own.length,
      openCount: own.filter((t) => t.status !== 'done').length
    }
  })
  return { lines, tasks }
}

export function validatePlannerData(
  value: unknown
): { ok: true; data: PlannerData } | { ok: false; error: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: '数据根节点必须是对象' }
  }
  const v = value as Record<string, unknown>
  if (v.version !== 1) {
    return { ok: false, error: `不支持的数据版本: ${String(v.version)}` }
  }
  if (!Array.isArray(v.lines) || !Array.isArray(v.tasks)) {
    return { ok: false, error: 'lines 和 tasks 必须是数组' }
  }

  const lines: Line[] = []
  const lineIds = new Set<string>()
  for (let i = 0; i < v.lines.length; i++) {
    const raw = v.lines[i]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `lines[${i}] 格式无效` }
    }
    const item = raw as Record<string, unknown>
    if (
      !isNonEmptyString(item.id) ||
      typeof item.name !== 'string' ||
      typeof item.color !== 'string' ||
      typeof item.lead !== 'string'
    ) {
      return { ok: false, error: `lines[${i}] 缺少必要字段` }
    }
    if (lineIds.has(item.id)) {
      return { ok: false, error: `工作线 ID 重复: ${item.id}` }
    }
    lineIds.add(item.id)
    lines.push({
      id: item.id,
      name: item.name,
      color: item.color,
      lead: item.lead
    })
  }

  const tasks: Task[] = []
  const taskIds = new Set<string>()
  for (let i = 0; i < v.tasks.length; i++) {
    const raw = v.tasks[i]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `tasks[${i}] 格式无效` }
    }
    const item = raw as Record<string, unknown>
    if (
      !isNonEmptyString(item.id) ||
      !isNonEmptyString(item.lineId) ||
      typeof item.title !== 'string' ||
      typeof item.owner !== 'string' ||
      typeof item.start !== 'string' ||
      !DATE_RE.test(item.start) ||
      typeof item.end !== 'string' ||
      !DATE_RE.test(item.end) ||
      !isStatus(item.manualStatus) ||
      !Array.isArray(item.subtasks)
    ) {
      return { ok: false, error: `tasks[${i}] 字段不合法` }
    }
    if (taskIds.has(item.id)) {
      return { ok: false, error: `任务 ID 重复: ${item.id}` }
    }
    taskIds.add(item.id)

    const subtasks: Subtask[] = []
    const subIds = new Set<string>()
    for (let j = 0; j < item.subtasks.length; j++) {
      const rawSub = item.subtasks[j]
      if (!rawSub || typeof rawSub !== 'object' || Array.isArray(rawSub)) {
        return { ok: false, error: `tasks[${i}].subtasks[${j}] 格式无效` }
      }
      const sub = rawSub as Record<string, unknown>
      if (
        !isNonEmptyString(sub.id) ||
        typeof sub.title !== 'string' ||
        typeof sub.done !== 'boolean'
      ) {
        return { ok: false, error: `tasks[${i}].subtasks[${j}] 字段不合法` }
      }
      if (subIds.has(sub.id)) {
        return { ok: false, error: `子任务 ID 重复: ${sub.id}` }
      }
      subIds.add(sub.id)
      subtasks.push({ id: sub.id, title: sub.title, done: sub.done })
    }

    tasks.push({
      id: item.id,
      lineId: item.lineId,
      title: item.title,
      owner: item.owner,
      start: item.start,
      end: item.end,
      subtasks,
      manualStatus: item.manualStatus
    })
  }

  return { ok: true, data: { version: 1, lines, tasks } }
}

function statusFromSubtasks(subtasks: Subtask[], fallback: Status): Status {
  if (subtasks.length === 0) return fallback
  const doneCount = subtasks.filter((s) => s.done).length
  if (doneCount === subtasks.length) return 'done'
  if (doneCount > 0) return 'doing'
  return 'todo'
}

export function applyPlannerOperation(
  data: PlannerData,
  operation: PlannerOperation
): { next: PlannerData; changed: boolean; createdId?: string } {
  switch (operation.op) {
    case 'addLine': {
      const name = operation.name.trim()
      if (!name) return { next: data, changed: false }
      const id = operation.id ?? newId('l')
      if (data.lines.some((l) => l.id === id)) {
        return { next: data, changed: false, createdId: id }
      }
      const lead = operation.lead.trim() || '我'
      const used = new Set(data.lines.map((l) => l.color))
      const color =
        LINE_COLORS.find((c) => !used.has(c)) ??
        LINE_COLORS[data.lines.length % LINE_COLORS.length]
      return {
        next: { ...data, lines: [...data.lines, { id, name, lead, color }] },
        changed: true,
        createdId: id
      }
    }

    case 'addTask': {
      const title = operation.title.trim()
      if (!title) return { next: data, changed: false }
      if (!data.lines.some((l) => l.id === operation.lineId)) {
        return { next: data, changed: false }
      }
      if (operation.end < operation.start) {
        return { next: data, changed: false }
      }
      const id = operation.id ?? newId('t')
      if (data.tasks.some((t) => t.id === id)) {
        return { next: data, changed: false, createdId: id }
      }
      const owner = operation.owner.trim() || '我'
      return {
        next: {
          ...data,
          tasks: [
            ...data.tasks,
            {
              id,
              lineId: operation.lineId,
              title,
              owner,
              start: operation.start,
              end: operation.end,
              subtasks: [],
              manualStatus: 'todo'
            }
          ]
        },
        changed: true,
        createdId: id
      }
    }

    case 'removeTask': {
      const nextTasks = data.tasks.filter((t) => t.id !== operation.taskId)
      if (nextTasks.length === data.tasks.length) {
        return { next: data, changed: false }
      }
      return { next: { ...data, tasks: nextTasks }, changed: true }
    }

    case 'moveTask': {
      const target = data.tasks.find((t) => t.id === operation.taskId)
      if (!target || !data.lines.some((l) => l.id === operation.lineId)) {
        return { next: data, changed: false }
      }
      const currentStatus = taskProgress(target).status
      if (target.lineId === operation.lineId && currentStatus === operation.status) {
        return { next: data, changed: false }
      }
      return {
        next: {
          ...data,
          tasks: data.tasks.map((t) => {
            if (t.id !== operation.taskId) return t
            if (currentStatus === operation.status) {
              return { ...t, lineId: operation.lineId }
            }
            let subtasks = t.subtasks
            if (subtasks.length > 0 && operation.status === 'done') {
              subtasks = subtasks.map((s) => (s.done ? s : { ...s, done: true }))
            } else if (subtasks.length > 0 && operation.status === 'todo') {
              subtasks = subtasks.map((s) => (s.done ? { ...s, done: false } : s))
            }
            return {
              ...t,
              lineId: operation.lineId,
              subtasks,
              manualStatus: operation.status
            }
          })
        },
        changed: true
      }
    }

    case 'setTaskDates': {
      if (!isValidIsoDate(operation.start) || !isValidIsoDate(operation.end)) {
        return { next: data, changed: false }
      }
      if (operation.end < operation.start) {
        return { next: data, changed: false }
      }
      let changed = false
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t
        if (t.start === operation.start && t.end === operation.end) return t
        changed = true
        return { ...t, start: operation.start, end: operation.end }
      })
      return { next: changed ? { ...data, tasks } : data, changed }
    }

    case 'setManualStatus': {
      let changed = false
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t
        if (t.manualStatus === operation.status) return t
        changed = true
        return { ...t, manualStatus: operation.status }
      })
      return { next: changed ? { ...data, tasks } : data, changed }
    }

    case 'toggleSubtask': {
      let changed = false
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t
        if (!t.subtasks.some((s) => s.id === operation.subId)) return t
        changed = true
        const subtasks = t.subtasks.map((s) =>
          s.id === operation.subId ? { ...s, done: !s.done } : s
        )
        return {
          ...t,
          subtasks,
          manualStatus: statusFromSubtasks(subtasks, t.manualStatus)
        }
      })
      return { next: changed ? { ...data, tasks } : data, changed }
    }

    case 'setSubtaskDone': {
      let changed = false
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t
        const targetSub = t.subtasks.find((s) => s.id === operation.subId)
        if (!targetSub || targetSub.done === operation.done) return t
        changed = true
        const subtasks = t.subtasks.map((s) =>
          s.id === operation.subId ? { ...s, done: operation.done } : s
        )
        return {
          ...t,
          subtasks,
          manualStatus: statusFromSubtasks(subtasks, t.manualStatus)
        }
      })
      return { next: changed ? { ...data, tasks } : data, changed }
    }

    case 'addSubtask': {
      const title = operation.title.trim()
      if (!title) return { next: data, changed: false }
      let changed = false
      let createdId: string | undefined
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t
        const subId = operation.id ?? newId('s')
        if (t.subtasks.some((s) => s.id === subId)) {
          createdId = subId
          return t
        }
        changed = true
        createdId = subId
        const subtasks = [...t.subtasks, { id: subId, title, done: false }]
        const doneCount = subtasks.filter((s) => s.done).length
        const manualStatus: Status =
          doneCount > 0 ? 'doing' : t.manualStatus === 'doing' ? 'doing' : 'todo'
        return { ...t, subtasks, manualStatus }
      })
      return { next: changed ? { ...data, tasks } : data, changed, createdId }
    }

    case 'removeSubtask': {
      let changed = false
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t
        const subtasks = t.subtasks.filter((s) => s.id !== operation.subId)
        if (subtasks.length === t.subtasks.length) return t
        changed = true
        return {
          ...t,
          subtasks,
          manualStatus: statusFromSubtasks(subtasks, t.manualStatus)
        }
      })
      return { next: changed ? { ...data, tasks } : data, changed }
    }

    case 'importMerge': {
      const checked = validatePlannerData(operation.data)
      if (!checked.ok) return { next: data, changed: false }
      const existingLineIds = new Set(data.lines.map((l) => l.id))
      const addedLines = checked.data.lines.filter((l) => !existingLineIds.has(l.id))
      const mergedLines = [...data.lines, ...addedLines]
      const validLineIds = new Set(mergedLines.map((l) => l.id))

      const existingTaskIds = new Set(data.tasks.map((t) => t.id))
      const addedTasks = checked.data.tasks.filter(
        (t) => !existingTaskIds.has(t.id) && validLineIds.has(t.lineId)
      )
      if (addedLines.length === 0 && addedTasks.length === 0) {
        return { next: data, changed: false }
      }
      return {
        next: {
          version: 1,
          lines: mergedLines,
          tasks: [...data.tasks, ...addedTasks]
        },
        changed: true
      }
    }

    case 'clearAll': {
      if (data.lines.length === 0 && data.tasks.length === 0) {
        return { next: data, changed: false }
      }
      return { next: createEmptyPlannerData(), changed: true }
    }
  }
}

export function todayIsoDate(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
}

export function formatMD(iso: string): string {
  const parts = iso.split('-')
  if (parts.length !== 3) return iso
  return `${Number(parts[1])}/${Number(parts[2])}`
}
