import './protocol'
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  Collapsible,
  EmptyState,
  Field,
  Heading,
  IconButton,
  Input,
  on,
  plugin,
  Progress,
  RadioGroup,
  read,
  Row,
  Select,
  Separator,
  set,
  shell,
  Spinner,
  Stack,
  Text,
  Textarea,
  update,
  type PanelContext
} from 'orca'
import {
  addDaysIso,
  buildModel,
  EFFORT_LABEL,
  formatMD,
  sortDispatches,
  STATUS_LABEL,
  todayIsoDate,
  type AgentOption,
  type BranchMode,
  type BranchOption,
  type DispatchPrefs,
  type DispatchRecord,
  type EffortLevel,
  type LaunchSurface,
  type ModelFamilyOption,
  type PlannerOperation,
  type PlannerStatePayload,
  type ProjectOption,
  type Status,
  type Subtask,
  type TaskModel,
  type WorkspaceOption
} from './model'

type StatusFilter = 'open' | 'all' | Status

interface DispatchTarget {
  taskId: string
  lineId: string
  lineName: string
  taskTitle: string
  subId?: string
  subtaskTitle?: string
}

const FALLBACK_AGENT_OPTIONS: AgentOption[] = [
  { id: 'claude', name: 'Claude Code', installed: false, isDefault: false },
  { id: 'codex', name: 'Codex', installed: false, isDefault: false },
  { id: 'antigravity', name: 'Antigravity', installed: false, isDefault: false },
  { id: 'gemini', name: 'Gemini', installed: false, isDefault: false },
  { id: 'opencode', name: 'OpenCode', installed: false, isDefault: false },
  { id: 'cursor', name: 'Cursor', installed: false, isDefault: false }
]

const STATUS_FILTER_OPTIONS = [
  { value: 'open', label: '未完成' },
  { value: 'doing', label: '进行中' },
  { value: 'todo', label: '待开始' },
  { value: 'done', label: '已完成' },
  { value: 'all', label: '全部任务' }
]

const plannerState = atom<PlannerStatePayload | null>(null)
const loading = atom<boolean>(true)
const busy = atom<boolean>(false)
const errorMessage = atom<string | null>(null)
const noticeMessage = atom<string | null>(null)

const projects = atom<ProjectOption[]>([])
const workspaces = atom<WorkspaceOption[]>([])
const focusedWorkspaceId = atom<string | null>(null)
const availableAgents = atom<AgentOption[]>(FALLBACK_AGENT_OPTIONS)
const modelCatalog = atom<Record<string, ModelFamilyOption[]>>({})
const defaultAgentSetting = atom<string>('claude')
const savedPrefs = atom<DispatchPrefs>({})
const webAppUrl = atom<string>('http://localhost:3000')

// Dispatch popup dialog state (null when closed).
const dispatchTarget = atom<DispatchTarget | null>(null)
const dispatchProjectId = atom<string>('__custom__')
const dispatchProjectPath = atom<string>('')
const dispatchBranch = atom<string>('')
const dispatchBranchMode = atom<BranchMode>('new')
const dispatchNewBranch = atom<string>('')
const dispatchCustomBranches = atom<{ path: string; isGit: boolean; branches: BranchOption[] } | null>(null)
const dispatchAgent = atom<string>('antigravity')
const dispatchModel = atom<string>('')
const dispatchEffort = atom<'' | EffortLevel>('')
const dispatchExtraPrompt = atom<string>('')
const dispatchError = atom<string | null>(null)

// Persisted filter preferences across panel reloads.
const statusFilter = atom<StatusFilter>('statusFilter', 'open', { persist: 'plugin' })
const lineFilter = atom<string>('lineFilter', 'all', { persist: 'plugin' })
const searchQuery = atom<string>('searchQuery', '')

// Draft inputs for quick creation.
const newLineName = atom<string>('newLineName', '')
const newLineLead = atom<string>('newLineLead', '我')
const newTaskTitle = atom<string>('newTaskTitle', '')
const newTaskLineId = atom<string>('newTaskLineId', '')
const newTaskOwner = atom<string>('newTaskOwner', '我')

// Per-task expanded subtasks & drafts & delete confirmation.
const expandedTaskIds = atom<string[]>([])
const subtaskDrafts = atom<Record<string, string>>({})
const confirmDeleteTaskId = atom<string | null>(null)
const confirmDeleteSubtaskKey = atom<string | null>(null)

function syncDefaultLine(state: PlannerStatePayload) {
  const lines = state.data.lines
  if (lines.length === 0) {
    set(newTaskLineId, '')
    return
  }
  const current = read(newTaskLineId)
  if (!current || !lines.some((l) => l.id === current)) {
    set(newTaskLineId, lines[0].id)
  }
  const currentFilter = read(lineFilter)
  if (currentFilter !== 'all' && !lines.some((l) => l.id === currentFilter)) {
    set(lineFilter, 'all')
  }
}

function resolveModelSelection(
  agent: string,
  rawModel?: string,
  rawEffort?: '' | EffortLevel
): { modelId: string; effort: '' | EffortLevel } {
  const families = read(modelCatalog)[agent] ?? []
  if (families.length === 0) return { modelId: rawModel?.trim() || '', effort: '' }
  const matched =
    families.find(
      (f) =>
        f.id === rawModel ||
        Object.values(f.effortModelIds ?? {}).includes(rawModel ?? '')
    ) ?? families[0]
  if (matched.efforts.length === 0) {
    return { modelId: matched.id, effort: '' }
  }
  const candidate = rawEffort || matched.defaultEffort || matched.efforts[0]
  const valid = matched.efforts.includes(candidate as EffortLevel)
    ? (candidate as EffortLevel)
    : (matched.defaultEffort ?? matched.efforts[matched.efforts.length - 1])
  return { modelId: matched.id, effort: valid }
}

function pickDefaultBranch(
  branches: BranchOption[],
  preferred?: string,
  mode: BranchMode = 'existing'
): string {
  if (branches.length === 0) return ''
  if (preferred && branches.some((b) => b.branch === preferred)) return preferred
  if (mode === 'new') {
    const mainLike = branches.find((b) => b.branch === 'main' || b.branch === 'master')
    if (mainLike) return mainLike.branch
    const current = branches.find((b) => b.isCurrentHead)
    if (current) return current.branch
    const active = branches.find((b) => b.isActive)
    if (active) return active.branch
    return branches[0].branch
  }
  const active = branches.find((b) => b.isActive)
  if (active) return active.branch
  const current = branches.find((b) => b.isCurrentHead)
  if (current) return current.branch
  return branches[0].branch
}

async function refreshMeta(): Promise<void> {
  try {
    const wsInfo = await plugin.request('planner.workspaces')
    set(projects, wsInfo.projects ?? [])
    set(workspaces, wsInfo.workspaces)
    set(focusedWorkspaceId, wsInfo.focusedWorkspaceId)
    if (wsInfo.agents.length > 0) set(availableAgents, wsInfo.agents)
    set(modelCatalog, wsInfo.modelCatalog ?? {})
    set(defaultAgentSetting, wsInfo.defaultAgent || 'claude')
    set(savedPrefs, wsInfo.prefs ?? {})
    set(webAppUrl, wsInfo.webAppUrl || 'http://localhost:3000')
  } catch {
    // Keep existing metadata if workspace refresh fails transiently.
  }
}

async function probeCustomBranches(projectPath: string): Promise<void> {
  const trimmed = projectPath.trim()
  if (!trimmed) return
  try {
    const res = await plugin.request('planner.branches', { projectPath: trimmed })
    set(dispatchCustomBranches, {
      path: trimmed,
      isGit: res.isGit,
      branches: res.branches
    })
    set(
      dispatchBranch,
      pickDefaultBranch(
        res.branches,
        read(dispatchBranch),
        res.isGit ? read(dispatchBranchMode) : 'existing'
      )
    )
  } catch {
    // Ignore branch probe errors on incomplete paths.
  }
}

async function loadAll(): Promise<void> {
  set(loading, true)
  set(errorMessage, null)
  try {
    const [state] = await Promise.all([
      plugin.request('planner.get'),
      refreshMeta()
    ])
    set(plannerState, state)
    syncDefaultLine(state)
  } catch (err) {
    set(
      errorMessage,
      err instanceof Error ? err.message : '读取工作规划数据失败'
    )
  } finally {
    set(loading, false)
  }
}

async function runMutation(op: PlannerOperation, feedback?: string): Promise<boolean> {
  set(busy, true)
  set(errorMessage, null)
  try {
    const next = await plugin.request('planner.mutate', { op })
    set(plannerState, next)
    syncDefaultLine(next)
    if (feedback) set(noticeMessage, feedback)
    return true
  } catch (err) {
    set(errorMessage, err instanceof Error ? err.message : '保存失败')
    return false
  } finally {
    set(busy, false)
  }
}

async function handleAddLine(): Promise<void> {
  const name = read(newLineName).trim()
  if (!name) return
  const lead = read(newLineLead).trim() || '我'
  const ok = await runMutation({ op: 'addLine', name, lead }, `已添加工作线「${name}」`)
  if (ok) {
    set(newLineName, '')
  }
}

async function handleAddTask(): Promise<void> {
  const title = read(newTaskTitle).trim()
  const lineId = read(newTaskLineId)
  if (!title || !lineId) return
  const start = todayIsoDate()
  const end = addDaysIso(start, 7)
  const owner = read(newTaskOwner).trim() || '我'
  const ok = await runMutation(
    { op: 'addTask', lineId, title, owner, start, end },
    `已新建任务「${title}」`
  )
  if (ok) {
    set(newTaskTitle, '')
  }
}

async function handleAddSubtask(taskId: string): Promise<void> {
  const title = (read(subtaskDrafts)[taskId] ?? '').trim()
  if (!title) return
  const ok = await runMutation({ op: 'addSubtask', taskId, title })
  if (ok) {
    update(subtaskDrafts, (prev) => ({ ...prev, [taskId]: '' }))
  }
}

async function handleBackupSnapshot(): Promise<void> {
  set(busy, true)
  set(errorMessage, null)
  try {
    const res = await plugin.request('planner.backup', { label: 'orca-manual' })
    set(noticeMessage, `已创建永久备份快照：${res.snapshotName}`)
  } catch (err) {
    set(errorMessage, err instanceof Error ? err.message : '创建备份快照失败')
  } finally {
    set(busy, false)
  }
}

function openDispatchDialog(task: TaskModel, subtask?: Subtask): void {
  const prefs = read(savedPrefs)
  const linePref = prefs.byLine?.[task.lineId]
  const projList = read(projects)
  const activeProj = projList.find((p) => p.isActive) ?? projList[0]

  const initialPath =
    linePref?.projectPath || prefs.projectPath || activeProj?.path || ''
  const matchedProj = initialPath
    ? projList.find((p) => p.path === initialPath)
    : activeProj
  const initialBranchMode: BranchMode =
    linePref?.branchMode ?? prefs.branchMode ?? 'new'
  const initialBranch = matchedProj
    ? pickDefaultBranch(
        matchedProj.branches,
        linePref?.branch ?? prefs.branch,
        matchedProj.kind === 'git' ? initialBranchMode : 'existing'
      )
    : (linePref?.branch ?? prefs.branch ?? '')

  const agents = read(availableAgents)
  const installedDefault = agents.find((a) => a.installed && a.isDefault)?.id
  const initialAgent =
    linePref?.agent || prefs.agent || installedDefault || read(defaultAgentSetting) || 'claude'
  const resolved = resolveModelSelection(
    initialAgent,
    linePref?.model ?? prefs.model,
    linePref?.effort ?? prefs.effort
  )

  set(confirmDeleteTaskId, null)
  set(confirmDeleteSubtaskKey, null)
  set(dispatchTarget, {
    taskId: task.id,
    lineId: task.lineId,
    lineName: task.lineName,
    taskTitle: task.title,
    ...(subtask ? { subId: subtask.id, subtaskTitle: subtask.title } : {})
  })
  set(dispatchProjectId, matchedProj?.id ?? '__custom__')
  set(dispatchProjectPath, initialPath)
  set(dispatchBranchMode, initialBranchMode)
  set(dispatchBranch, initialBranch)
  set(dispatchNewBranch, '')
  set(dispatchCustomBranches, null)
  set(dispatchAgent, initialAgent)
  set(dispatchModel, resolved.modelId)
  set(dispatchEffort, resolved.effort)
  set(dispatchExtraPrompt, '')
  set(dispatchError, null)

  // Refresh projects/agents in background so newly opened projects show up.
  void refreshMeta()
}

function closeDispatchDialog(): void {
  set(dispatchTarget, null)
  set(dispatchError, null)
}

function onDispatchAgentChange(nextAgent: string): void {
  set(dispatchAgent, nextAgent)
  const resolved = resolveModelSelection(nextAgent)
  set(dispatchModel, resolved.modelId)
  set(dispatchEffort, resolved.effort)
}

function onDispatchModelChange(nextModelId: string): void {
  const agent = read(dispatchAgent)
  set(dispatchModel, nextModelId)
  const families = read(modelCatalog)[agent] ?? []
  const fam = families.find((f) => f.id === nextModelId)
  if (!fam) return
  if (fam.efforts.length === 0) {
    set(dispatchEffort, '')
  } else {
    const cur = read(dispatchEffort)
    if (!cur || !fam.efforts.includes(cur)) {
      set(dispatchEffort, fam.defaultEffort ?? fam.efforts[fam.efforts.length - 1])
    }
  }
}

async function submitDispatchDialog(surface: LaunchSurface): Promise<void> {
  const target = read(dispatchTarget)
  if (!target) return

  const projectPath = read(dispatchProjectPath).trim()
  const rawBranch = read(dispatchBranch).trim()
  const branchMode = read(dispatchBranchMode)
  const newBranch = read(dispatchNewBranch).trim()
  const projList = read(projects)
  const matchedProj = projList.find((p) => p.path === projectPath) ?? null
  const customBranchState = read(dispatchCustomBranches)
  const activeBranches = matchedProj
    ? matchedProj.branches
    : customBranchState?.path === projectPath
      ? customBranchState.branches
      : []
  const branch = activeBranches.some((b) => b.branch === rawBranch)
    ? rawBranch
    : (activeBranches[0]?.branch ?? rawBranch)
  const canCreateNewBranch = matchedProj
    ? matchedProj.kind === 'git'
    : customBranchState?.path === projectPath
      ? customBranchState.isGit
      : false
  const effectiveBranchMode: BranchMode = canCreateNewBranch ? branchMode : 'existing'
  const agent = read(dispatchAgent).trim() || 'claude'
  const model = read(dispatchModel).trim()
  const effort = read(dispatchEffort)
  const extraPrompt = read(dispatchExtraPrompt).trim()

  if (!projectPath) {
    set(dispatchError, '请填写项目地址，或从下拉框选择一个已有 Orca 项目。')
    return
  }

  set(busy, true)
  set(dispatchError, null)
  try {
    const res = await plugin.request('planner.dispatch', {
      taskId: target.taskId,
      ...(target.subId ? { subId: target.subId } : {}),
      projectPath,
      ...(branch ? { branch } : {}),
      ...(canCreateNewBranch ? { branchMode: effectiveBranchMode } : {}),
      ...(effectiveBranchMode === 'new' && newBranch ? { newBranch } : {}),
      agent,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      surface,
      ...(extraPrompt ? { extraPrompt } : {}),
      focus: true
    })
    set(plannerState, res.state)
    update(savedPrefs, (prev) => ({
      ...prev,
      projectPath,
      branch: branch || undefined,
      ...(canCreateNewBranch ? { branchMode: effectiveBranchMode } : {}),
      agent,
      effort,
      model,
      byLine: {
        ...(prev.byLine ?? {}),
        [target.lineId]: {
          projectPath,
          branch: branch || undefined,
          ...(canCreateNewBranch ? { branchMode: effectiveBranchMode } : {}),
          agent,
          effort,
          model
        }
      }
    }))
    const effortNote = res.dispatch.effort
      ? ` · ${EFFORT_LABEL[res.dispatch.effort as EffortLevel] ?? res.dispatch.effort}`
      : ''
    const modelNote = res.dispatch.model ? ` · ${res.dispatch.model}` : ''
    const branchNote = res.dispatch.branch
      ? res.dispatch.createdBranch
        ? ` [新建分支 ${res.dispatch.branch}]`
        : ` [${res.dispatch.branch}]`
      : ''
    const subject = target.subtaskTitle
      ? `子任务「${target.subtaskTitle}」`
      : `任务「${target.taskTitle}」`
    set(
      noticeMessage,
      `已派发${subject}给 ${res.dispatch.agent}${modelNote}${effortNote} → ${res.dispatch.projectPath ?? res.dispatch.workspaceName}${branchNote}`
    )
    closeDispatchDialog()
  } catch (err) {
    set(dispatchError, err instanceof Error ? err.message : '派发 Agent 失败')
  } finally {
    set(busy, false)
  }
}

function statusTone(status: Status): 'neutral' | 'accent' | 'success' {
  if (status === 'done') return 'success'
  if (status === 'doing') return 'accent'
  return 'neutral'
}

function dispatchBadgeInfo(record: DispatchRecord): {
  label: string
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
} {
  const suffix = record.effort ? `·${record.effort}` : ''
  switch (record.agentState) {
    case 'working':
      return { label: `${record.agent}${suffix} 执行中`, tone: 'accent' }
    case 'blocked':
      return { label: `${record.agent}${suffix} 等待确认`, tone: 'warning' }
    case 'waiting':
      return { label: `${record.agent}${suffix} 空闲`, tone: 'neutral' }
    case 'done':
      if (record.outcome === 'failure') {
        return { label: `${record.agent}${suffix} 执行失败`, tone: 'danger' }
      }
      if (record.outcome === 'interruption' || record.outcome === 'cancellation') {
        return { label: `${record.agent}${suffix} 已中断`, tone: 'neutral' }
      }
      return { label: `${record.agent}${suffix} 已结束`, tone: 'success' }
    case 'closed':
      return { label: `${record.agent}${suffix} 已关闭`, tone: 'neutral' }
  }
}

async function handleFocusDispatch(record: DispatchRecord): Promise<void> {
  try {
    await plugin.request('planner.focus', {
      terminalId: record.terminalId,
      workspaceId: record.workspaceId,
      ...(record.projectPath ? { projectPath: record.projectPath } : {}),
      ...(record.surface ? { surface: record.surface } : {})
    })
  } catch (err) {
    set(errorMessage, err instanceof Error ? err.message : '跳转到关联 Agent 失败')
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('planner.changed', (next) => {
      set(plannerState, next)
      syncDefaultLine(next)
      set(loading, false)
    }),
    plugin.on('planner.dispatchUpdated', ({ dispatches }) => {
      update(plannerState, (prev) => (prev ? { ...prev, dispatches } : prev))
    }),
    on('workspace.changed', () => {
      void refreshMeta()
    })
  )
  void loadAll()
}

function renderDispatchDialog(target: DispatchTarget) {
  const isBusy = read(busy)
  const projList = read(projects)
  const agents = read(availableAgents)
  const projId = read(dispatchProjectId)
  const projectPath = read(dispatchProjectPath)
  const branch = read(dispatchBranch)
  const branchMode = read(dispatchBranchMode)
  const newBranch = read(dispatchNewBranch)
  const customBranchState = read(dispatchCustomBranches)
  const agent = read(dispatchAgent)
  const effort = read(dispatchEffort)
  const model = read(dispatchModel)
  const extraPrompt = read(dispatchExtraPrompt)
  const err = read(dispatchError)

  const trimmedPath = projectPath.trim()
  const matchedProj = projList.find((p) => p.path === trimmedPath) ?? null
  const activeIsGit = matchedProj
    ? matchedProj.isGit
    : customBranchState?.path === trimmedPath
      ? customBranchState.isGit
      : false
  const activeBranches: BranchOption[] = matchedProj
    ? matchedProj.branches
    : customBranchState?.path === trimmedPath
      ? customBranchState.branches
      : []
  const canCreateNewBranch = matchedProj
    ? matchedProj.kind === 'git'
    : activeIsGit
  const effectiveBranchMode: BranchMode = canCreateNewBranch ? branchMode : 'existing'

  const families = read(modelCatalog)[agent] ?? []
  const activeFamily = families.find((f) => f.id === model) ?? null
  const availableEfforts: EffortLevel[] = activeFamily ? activeFamily.efforts : []
  const shortPath = (raw: string) => raw.replace(/^\/home\/[^/]+/, '~')
  const projectSelectOptions = [
    { value: '__custom__', label: '手动输入自定义项目地址…' },
    ...projList.map((p) => ({
      value: p.id,
      label: `${p.name} · ${shortPath(p.path)}`
    }))
  ]

  const branchSelectOptions = activeBranches.map((b) => {
    const tag =
      effectiveBranchMode === 'new'
        ? b.isCurrentHead
          ? ' · 默认分支'
          : b.hasWorktree
            ? ' · 已有工作区'
            : ''
        : b.isActive
          ? ' · 当前活跃'
          : b.hasWorktree
            ? ' · 已有工作区'
            : b.isCurrentHead
              ? ' · 当前分支'
              : canCreateNewBranch
                ? ' · 新建隔离工作区'
                : ''
    return { value: b.branch, label: `${b.branch}${tag}` }
  })
  const effectiveBranch = branchSelectOptions.some((o) => o.value === branch)
    ? branch
    : (branchSelectOptions[0]?.value ?? '')

  const agentSelectOptions = agents.map((a) => ({
    value: a.id,
    label: a.installed ? `${a.name} (${a.id})${a.isDefault ? ' · 默认' : ''}` : `${a.name} (${a.id})`
  }))
  if (!agentSelectOptions.some((o) => o.value === agent)) {
    agentSelectOptions.unshift({ value: agent, label: agent })
  }

  const modelOptions = families.map((f) => ({ value: f.id, label: f.label }))
  const effortRadioOptions = availableEfforts.map((lv) => ({
    value: lv,
    label: EFFORT_LABEL[lv]
  }))
  const effectiveEffortValue = availableEfforts.includes(effort as EffortLevel)
    ? effort
    : (activeFamily?.defaultEffort ?? availableEfforts[0] ?? '')

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={2}>派发 Agent</Heading>
        <Button
          size="xs"
          variant="ghost"
          icon="close"
          disabled={isBusy}
          onPress={closeDispatchDialog}
        >
          返回列表
        </Button>
      </Row>

      <Card
        title={target.subtaskTitle ?? target.taskTitle}
        description={
          target.subtaskTitle
            ? `子任务 · 所属任务「${target.taskTitle}」 · ${target.lineName}`
            : `父任务 · ${target.lineName}`
        }
      >
        <Stack gap="sm">
          {err && (
            <Callout tone="danger" title="无法派发" icon="warning">
              <Text size="xs">{err}</Text>
            </Callout>
          )}

          {projList.length > 0 && (
            <Field label="选择项目">
              <Select
                label="选择项目"
                labelHidden
                value={projId}
                options={projectSelectOptions}
                disabled={isBusy}
                onChange={(nextId) => {
                  set(dispatchProjectId, nextId)
                  const found = projList.find((p) => p.id === nextId)
                  if (found) {
                    set(dispatchProjectPath, found.path)
                    set(
                      dispatchBranch,
                      pickDefaultBranch(
                        found.branches,
                        undefined,
                        found.kind === 'git' ? read(dispatchBranchMode) : 'existing'
                      )
                    )
                    set(dispatchNewBranch, '')
                  }
                }}
              />
            </Field>
          )}

          <Field
            label="项目地址"
            required
            description="支持本机绝对路径或 ~/ 路径；尚未加入 Orca 的目录会自动注册。"
          >
            <Row gap="xs" align="center">
              <Input
                label="项目地址"
                labelHidden
                placeholder="/home/xiangyu/Code/your-project"
                value={projectPath}
                disabled={isBusy}
                onChange={(val) => {
                  set(dispatchProjectPath, val)
                  const matched = projList.find((p) => p.path === val.trim())
                  set(dispatchProjectId, matched?.id ?? '__custom__')
                  if (matched) {
                    set(
                      dispatchBranch,
                      pickDefaultBranch(
                        matched.branches,
                        undefined,
                        matched.kind === 'git' ? read(dispatchBranchMode) : 'existing'
                      )
                    )
                  } else {
                    set(dispatchBranch, '')
                  }
                }}
              />
              {!matchedProj && trimmedPath.length > 0 && (
                <Button
                  size="xs"
                  variant="outline"
                  icon="branch"
                  disabled={isBusy}
                  onPress={() => void probeCustomBranches(trimmedPath)}
                >
                  读分支
                </Button>
              )}
            </Row>
          </Field>

          {canCreateNewBranch && (
            <Field label="分支模式">
              <RadioGroup
                label="分支模式"
                labelHidden
                orientation="horizontal"
                value={effectiveBranchMode}
                options={[
                  { value: 'new', label: '新建分支' },
                  { value: 'existing', label: '已有工作区' }
                ]}
                disabled={isBusy}
                onChange={(v) => set(dispatchBranchMode, v as BranchMode)}
              />
            </Field>
          )}

          {branchSelectOptions.length > 0 && (
            <Field
              label={effectiveBranchMode === 'new' ? '基于分支（Base Branch）' : '分支（Branch）'}
              description={
                effectiveBranchMode === 'new'
                  ? '将基于所选分支创建新分支与隔离 worktree 并启动 Agent。'
                  : activeIsGit && !canCreateNewBranch
                    ? '该项目在 Orca 中以普通文件夹方式导入，将在当前目录直接启动；如需新建 Git 分支请以 Git 仓库导入。'
                    : '已有工作区的分支会直接进入对应工作区；尚未创建工作区的分支会新建隔离 worktree 启动。'
              }
            >
              <Select
                label="分支"
                labelHidden
                value={effectiveBranch}
                options={branchSelectOptions}
                disabled={isBusy}
                onChange={(v) => set(dispatchBranch, v)}
              />
            </Field>
          )}

          {canCreateNewBranch && effectiveBranchMode === 'new' && (
            <Field
              label="新分支名 [可选]"
              description={`将基于「${effectiveBranch || '默认分支'}」创建隔离 worktree${newBranch.trim() ? `（${newBranch.trim()}）` : '（留空由 Orca 自动命名）'}`}
            >
              <Input
                label="新分支名"
                labelHidden
                placeholder="留空自动生成（如 JrontEnd/task-xxxx），或填 feat/xxx"
                value={newBranch}
                disabled={isBusy}
                onChange={(v) => set(dispatchNewBranch, v)}
              />
            </Field>
          )}

          <Field label="代理" required>
            <Select
              label="Agent"
              labelHidden
              value={agent}
              options={agentSelectOptions}
              disabled={isBusy}
              onChange={onDispatchAgentChange}
            />
          </Field>

          {modelOptions.length > 0 && (
            <Field label="模型">
              <Select
                label="模型"
                labelHidden
                value={modelOptions.some((o) => o.value === model) ? model : modelOptions[0].value}
                options={modelOptions}
                disabled={isBusy}
                onChange={onDispatchModelChange}
              />
            </Field>
          )}

          {effortRadioOptions.length > 0 && (
            <Field label="思考强度（Effort）">
              <RadioGroup
                label="Effort"
                labelHidden
                orientation="horizontal"
                value={effectiveEffortValue}
                options={effortRadioOptions}
                disabled={isBusy}
                onChange={(v) => set(dispatchEffort, v as EffortLevel)}
              />
            </Field>
          )}

          <Field label="补充说明 [可选]">
            <Textarea
              label="补充说明"
              labelHidden
              rows={2}
              placeholder="补充给 Agent 的额外上下文或限制…"
              value={extraPrompt}
              disabled={isBusy}
              onChange={(v) => set(dispatchExtraPrompt, v)}
            />
          </Field>

          <Row justify="between" gap="xs" wrap>
            <Button
              size="sm"
              variant="outline"
              icon="terminal"
              disabled={isBusy || !projectPath.trim()}
              onPress={() => void submitDispatchDialog('terminal')}
            >
              Open as terminal
            </Button>
            <Button
              size="sm"
              variant="solid"
              tone="accent"
              icon="bot"
              disabled={isBusy || !projectPath.trim()}
              onPress={() => void submitDispatchDialog('chat')}
            >
              {isBusy ? '启动中…' : 'Open as chat'}
            </Button>
          </Row>
        </Stack>
      </Card>
    </Stack>
  )
}

export default function Panel() {
  const activeDialog = read(dispatchTarget)
  if (activeDialog) {
    return renderDispatchDialog(activeDialog)
  }

  const state = read(plannerState)
  const isLoading = read(loading)
  const isBusy = read(busy)
  const err = read(errorMessage)
  const notice = read(noticeMessage)
  const url = read(webAppUrl)

  const currentStatusFilter = read(statusFilter)
  const currentLineFilter = read(lineFilter)
  const query = read(searchQuery).trim().toLowerCase()

  const openTaskIds = new Set(read(expandedTaskIds))
  const drafts = read(subtaskDrafts)
  const deleteConfirmId = read(confirmDeleteTaskId)
  const deleteSubtaskConfirmKey = read(confirmDeleteSubtaskKey)

  if (isLoading && !state) {
    return (
      <Stack gap="md" align="center">
        <Spinner label="正在加载工作规划…" />
        <Text muted size="sm">
          正在读取本地共享规划文件…
        </Text>
      </Stack>
    )
  }

  const data = state?.data ?? { version: 1 as const, lines: [], tasks: [] }
  const { lines, tasks } = buildModel(data)
  const doingCount = tasks.filter((t) => t.status === 'doing').length
  const todoCount = tasks.filter((t) => t.status === 'todo').length
  const doneCount = tasks.filter((t) => t.status === 'done').length

  const taskById = new Map(tasks.map((t) => [t.id, t]))
  const latestDispatchByTask = new Map<string, DispatchRecord>()
  const latestDispatchBySubtask = new Map<string, DispatchRecord>()
  for (const rec of sortDispatches(state?.dispatches ?? [])) {
    const matchedTask = taskById.get(rec.taskId)
    if (!matchedTask) continue
    if (rec.subId) {
      if (!matchedTask.subtasks.some((s) => s.id === rec.subId)) continue
      const key = `${rec.taskId}:${rec.subId}`
      if (!latestDispatchBySubtask.has(key)) {
        latestDispatchBySubtask.set(key, rec)
      }
    } else if (!latestDispatchByTask.has(rec.taskId)) {
      latestDispatchByTask.set(rec.taskId, rec)
    }
  }
  const activeSubDispatchesByTask = new Map<string, DispatchRecord[]>()
  for (const rec of latestDispatchBySubtask.values()) {
    if (rec.agentState === 'working' || rec.agentState === 'blocked') {
      const list = activeSubDispatchesByTask.get(rec.taskId) ?? []
      list.push(rec)
      activeSubDispatchesByTask.set(rec.taskId, list)
    }
  }

  const filteredTasks = tasks
    .filter((t) => {
      if (currentStatusFilter === 'open' && t.status === 'done') return false
      if (
        currentStatusFilter !== 'open' &&
        currentStatusFilter !== 'all' &&
        t.status !== currentStatusFilter
      ) {
        return false
      }
      if (currentLineFilter !== 'all' && t.lineId !== currentLineFilter) return false
      if (
        query &&
        !t.title.toLowerCase().includes(query) &&
        !t.owner.toLowerCase().includes(query) &&
        !t.lineName.toLowerCase().includes(query)
      ) {
        return false
      }
      return true
    })
    .sort((a, b) => {
      const rank = (s: Status) => (s === 'doing' ? 0 : s === 'todo' ? 1 : 2)
      const diff = rank(a.status) - rank(b.status)
      if (diff !== 0) return diff
      return a.start < b.start ? -1 : a.start > b.start ? 1 : 0
    })

  const lineFilterOptions = [
    { value: 'all', label: `全部工作线 (${lines.length})` },
    ...lines.map((l) => ({ value: l.id, label: `${l.name} (${l.openCount} 未完)` }))
  ]

  const lineCreateOptions = lines.map((l) => ({ value: l.id, label: l.name }))

  return (
    <Stack gap="sm">
      <Row justify="between" align="center" wrap>
        <Heading level={2}>工作规划</Heading>
        <Row gap="xs" align="center">
          <IconButton
            icon="refresh"
            label="刷新数据"
            tooltip="从本地共享文件刷新"
            size="sm"
            variant="ghost"
            disabled={isBusy}
            onPress={() => void loadAll()}
          />
          <IconButton
            icon="database"
            label="创建永久备份快照"
            tooltip="立即保存一份永久快照到 backups/snapshots/"
            size="sm"
            variant="ghost"
            disabled={isBusy || !!state?.corruptedError}
            onPress={() => void handleBackupSnapshot()}
          />
          <Button
            size="xs"
            variant="outline"
            icon="open-external"
            tooltip="在浏览器打开完整泳道与时间线看板"
            onPress={() => void shell.openExternal(url)}
          >
            网页看板
          </Button>
        </Row>
      </Row>

      <Row gap="xs" wrap>
        <Badge tone="accent">进行中 {doingCount}</Badge>
        <Badge tone="neutral">待开始 {todoCount}</Badge>
        <Badge tone="success">已完成 {doneCount}</Badge>
      </Row>

      {state?.corruptedError && (
        <Callout tone="danger" title="主数据文件校验异常（已保护未覆盖）" icon="error">
          <Text size="xs">{state.corruptedError}</Text>
        </Callout>
      )}

      {state?.recoveredFromBackup && (
        <Callout tone="warning" title="已自动从备份恢复" icon="warning">
          <Text size="xs">
            检测到主文件损坏或缺失，已自动加载 {state.recoveredFromBackup}，异常原文件已隔离至 corrupted/ 目录。
          </Text>
        </Callout>
      )}

      {err && (
        <Callout tone="danger" title="操作失败" icon="warning">
          <Row justify="between" align="center" gap="xs">
            <Text size="xs">{err}</Text>
            <Button size="xs" variant="ghost" onPress={() => set(errorMessage, null)}>
              关闭
            </Button>
          </Row>
        </Callout>
      )}

      {notice && (
        <Callout tone="success" title="提示" icon="check">
          <Row justify="between" align="center" gap="xs">
            <Text size="xs">{notice}</Text>
            <Button size="xs" variant="ghost" onPress={() => set(noticeMessage, null)}>
              知道了
            </Button>
          </Row>
        </Callout>
      )}

      <Collapsible
        title="快速新建任务 / 工作线"
        description={lines.length === 0 ? '先建一条工作线即可开始记录任务' : undefined}
        defaultOpen={lines.length === 0}
      >
        <Stack gap="sm">
          {lines.length > 0 && (
            <Stack gap="xs">
              <Text size="xs" weight="semibold">
                新建任务
              </Text>
              <Input
                label="任务标题"
                labelHidden
                placeholder="输入任务标题，回车创建…"
                value={read(newTaskTitle)}
                disabled={isBusy || !!state?.corruptedError}
                onChange={(v) => set(newTaskTitle, v)}
                onSubmit={() => void handleAddTask()}
              />
              <Row gap="xs" wrap>
                <Select
                  label="所属工作线"
                  labelHidden
                  value={read(newTaskLineId)}
                  options={lineCreateOptions}
                  disabled={isBusy}
                  onChange={(v) => set(newTaskLineId, v)}
                />
                <Button
                  size="sm"
                  icon="add"
                  disabled={isBusy || !read(newTaskTitle).trim() || !!state?.corruptedError}
                  onPress={() => void handleAddTask()}
                >
                  添加任务
                </Button>
              </Row>
            </Stack>
          )}

          {lines.length > 0 && <Separator />}

          <Stack gap="xs">
            <Text size="xs" weight="semibold">
              新建工作线
            </Text>
            <Row gap="xs" wrap>
              <Input
                label="工作线名称"
                labelHidden
                placeholder="工作线名称（如：产品迭代）"
                value={read(newLineName)}
                disabled={isBusy || !!state?.corruptedError}
                onChange={(v) => set(newLineName, v)}
                onSubmit={() => void handleAddLine()}
              />
              <Button
                size="sm"
                variant="outline"
                icon="add"
                disabled={isBusy || !read(newLineName).trim() || !!state?.corruptedError}
                onPress={() => void handleAddLine()}
              >
                添加工作线
              </Button>
            </Row>
          </Stack>
        </Stack>
      </Collapsible>

      <Stack gap="xs">
        <Row gap="xs" wrap>
          <Select
            label="按状态筛选"
            labelHidden
            value={currentStatusFilter}
            options={STATUS_FILTER_OPTIONS}
            onChange={(v) => set(statusFilter, v as StatusFilter)}
          />
          {lines.length > 0 && (
            <Select
              label="按工作线筛选"
              labelHidden
              value={currentLineFilter}
              options={lineFilterOptions}
              onChange={(v) => set(lineFilter, v)}
            />
          )}
        </Row>
        {tasks.length > 0 && (
          <Input
            label="搜索任务"
            labelHidden
            type="search"
            placeholder="搜索任务标题、工作线或负责人…"
            value={read(searchQuery)}
            onChange={(v) => set(searchQuery, v)}
          />
        )}
      </Stack>

      {filteredTasks.length === 0 ? (
        <EmptyState
          icon="check"
          title={tasks.length === 0 ? '还没有任务' : '当前筛选下没有任务'}
          description={
            tasks.length === 0
              ? '在上方快速新建一条工作线和任务，或打开网页端泳道看板录入；两边实时共享同一份本地文件。'
              : '切换状态/工作线筛选或清空搜索词试试。'
          }
        />
      ) : (
        <Stack gap="xs">
          {filteredTasks.map((task) => {
            const expanded = openTaskIds.has(task.id)
            const latestDispatch = latestDispatchByTask.get(task.id)
            const dispatchBadge = latestDispatch
              ? dispatchBadgeInfo(latestDispatch)
              : null
            const activeSubs = activeSubDispatchesByTask.get(task.id) ?? []
            const hasBlockedSub = activeSubs.some((d) => d.agentState === 'blocked')
            const draftForTask = drafts[task.id] ?? ''

            return (
              <Box
                key={task.id}
                border
                radius="md"
                padding="sm"
                background="card"
                direction="column"
                gap="xs"
              >
                <Row justify="between" align="start" gap="xs">
                  <Text weight="semibold" size="sm">
                    {task.title}
                  </Text>
                  <Badge tone={statusTone(task.status)}>
                    {STATUS_LABEL[task.status]}
                  </Badge>
                </Row>

                <Row gap="xs" wrap align="center">
                  <Text size="xs" muted>
                    {task.lineName} · {formatMD(task.start)}–{formatMD(task.end)} · {task.owner}
                  </Text>
                  {task.total > 0 && (
                    <Text size="xs" muted>
                      · 子任务 {task.doneCount}/{task.total}
                    </Text>
                  )}
                  {dispatchBadge && (
                    <Badge tone={dispatchBadge.tone}>{dispatchBadge.label}</Badge>
                  )}
                  {latestDispatch && latestDispatch.isLive !== false && latestDispatch.agentState !== 'closed' && (
                    <Button
                      size="xs"
                      variant="ghost"
                      icon="open-external"
                      tooltip={`跳转到 ${latestDispatch.workspaceName}${latestDispatch.branch ? ` (${latestDispatch.branch})` : ''}`}
                      onPress={() => void handleFocusDispatch(latestDispatch)}
                    >
                      查看
                    </Button>
                  )}
                  {!expanded && activeSubs.length > 0 && (
                    <Badge tone={hasBlockedSub ? 'warning' : 'accent'}>
                      {hasBlockedSub
                        ? `子任务 Agent 等待确认 (${activeSubs.length})`
                        : `子任务 Agent 执行中 (${activeSubs.length})`}
                    </Badge>
                  )}
                </Row>

                {latestDispatch && (latestDispatch.statusMessage || latestDispatch.branch) && (
                  <Text size="xs" muted>
                    {[
                      latestDispatch.branch ? `分支 ${latestDispatch.branch}` : '',
                      latestDispatch.toolName && latestDispatch.agentState === 'working'
                        ? `正在 ${latestDispatch.toolName}`
                        : '',
                      latestDispatch.statusMessage ?? ''
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                )}

                {task.total > 0 && (
                  <Progress
                    label={`${task.title} 完成度`}
                    labelHidden
                    value={task.pct}
                  />
                )}

                <Row gap="xs" wrap align="center">
                  {task.status === 'todo' && (
                    <Button
                      size="xs"
                      variant="outline"
                      icon="play"
                      disabled={isBusy}
                      onPress={() =>
                        void runMutation({
                          op: 'moveTask',
                          taskId: task.id,
                          lineId: task.lineId,
                          status: 'doing'
                        })
                      }
                    >
                      开始
                    </Button>
                  )}
                  {task.status !== 'done' ? (
                    <Button
                      size="xs"
                      variant="outline"
                      tone="success"
                      icon="check"
                      disabled={isBusy}
                      onPress={() =>
                        void runMutation({
                          op: 'moveTask',
                          taskId: task.id,
                          lineId: task.lineId,
                          status: 'done'
                        })
                      }
                    >
                      完成
                    </Button>
                  ) : (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={isBusy}
                      onPress={() =>
                        void runMutation({
                          op: 'moveTask',
                          taskId: task.id,
                          lineId: task.lineId,
                          status: 'doing'
                        })
                      }
                    >
                      重开
                    </Button>
                  )}

                  {task.status === 'doing' && (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={isBusy}
                      onPress={() =>
                        void runMutation({
                          op: 'moveTask',
                          taskId: task.id,
                          lineId: task.lineId,
                          status: 'todo'
                        })
                      }
                    >
                      退回待办
                    </Button>
                  )}

                  <Button
                    size="xs"
                    variant="ghost"
                    icon={expanded ? 'collapse' : 'expand'}
                    onPress={() => {
                      set(confirmDeleteTaskId, null)
                      set(confirmDeleteSubtaskKey, null)
                      update(expandedTaskIds, (prev) =>
                        prev.includes(task.id)
                          ? prev.filter((id) => id !== task.id)
                          : [...prev, task.id]
                      )
                    }}
                  >
                    {task.total > 0 ? `子任务 (${task.doneCount}/${task.total})` : '拆分子任务'}
                  </Button>

                  <Button
                    size="xs"
                    variant="solid"
                    tone="accent"
                    icon="bot"
                    disabled={isBusy || !!state?.corruptedError}
                    tooltip="打开配置弹窗，指定项目地址、Agent 与 Effort 后派发"
                    onPress={() => openDispatchDialog(task)}
                  >
                    派发 Agent
                  </Button>

                  <IconButton
                    icon="delete"
                    label={`删除主任务「${task.title}」`}
                    tooltip="删除主任务"
                    size="xs"
                    variant="ghost"
                    tone="danger"
                    disabled={isBusy || !!state?.corruptedError}
                    onPress={() => {
                      set(confirmDeleteSubtaskKey, null)
                      set(
                        confirmDeleteTaskId,
                        deleteConfirmId === task.id ? null : task.id
                      )
                    }}
                  />
                </Row>

                {deleteConfirmId === task.id && (
                  <Box
                    border
                    radius="sm"
                    padding="xs"
                    background="muted"
                    direction="column"
                    gap="xs"
                  >
                    <Text size="xs" tone="danger">
                      {task.subtasks.length > 0
                        ? `确认删除主任务「${task.title}」及其 ${task.subtasks.length} 个子任务？`
                        : `确认删除主任务「${task.title}」？`}
                    </Text>
                    <Row justify="end" gap="xs">
                      <Button
                        size="xs"
                        variant="ghost"
                        onPress={() => set(confirmDeleteTaskId, null)}
                      >
                        取消
                      </Button>
                      <Button
                        size="xs"
                        variant="solid"
                        tone="danger"
                        icon="delete"
                        disabled={isBusy}
                        onPress={() => {
                          set(confirmDeleteTaskId, null)
                          set(confirmDeleteSubtaskKey, null)
                          update(expandedTaskIds, (prev) =>
                            prev.filter((id) => id !== task.id)
                          )
                          void runMutation(
                            { op: 'removeTask', taskId: task.id },
                            `已删除主任务「${task.title}」（删前版本已自动备份）`
                          )
                        }}
                      >
                        确认删除
                      </Button>
                    </Row>
                  </Box>
                )}

                {expanded && (
                  <Stack gap="xs">
                    <Separator />
                    {task.subtasks.length > 0 ? (
                      <Stack gap="xs">
                        {task.subtasks.map((sub) => {
                          const subKey = `${task.id}:${sub.id}`
                          const confirmingSubDelete =
                            deleteSubtaskConfirmKey === subKey
                          const subDispatch = latestDispatchBySubtask.get(subKey)
                          const subBadge = subDispatch
                            ? dispatchBadgeInfo(subDispatch)
                            : null
                          return (
                            <Box
                              key={sub.id}
                              direction="column"
                              gap="xs"
                              padding="xs"
                              radius="sm"
                              background="muted"
                            >
                              <Row justify="between" align="center" gap="xs" wrap>
                                <Checkbox
                                  label={sub.title}
                                  checked={sub.done}
                                  disabled={isBusy}
                                  onChange={() =>
                                    void runMutation({
                                      op: 'toggleSubtask',
                                      taskId: task.id,
                                      subId: sub.id
                                    })
                                  }
                                />
                                <Row gap="xs" align="center">
                                  {subBadge && (
                                    <Badge tone={subBadge.tone}>{subBadge.label}</Badge>
                                  )}
                                  {subDispatch &&
                                    subDispatch.isLive !== false &&
                                    subDispatch.agentState !== 'closed' && (
                                      <Button
                                        size="xs"
                                        variant="ghost"
                                        icon="open-external"
                                        tooltip={`跳转到 ${subDispatch.workspaceName}${subDispatch.branch ? ` (${subDispatch.branch})` : ''}`}
                                        onPress={() => void handleFocusDispatch(subDispatch)}
                                      >
                                        查看
                                      </Button>
                                    )}
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    tone="accent"
                                    icon="bot"
                                    disabled={isBusy || !!state?.corruptedError}
                                    tooltip={`配置项目地址、Agent 与 Effort 并派发子任务「${sub.title}」`}
                                    onPress={() => openDispatchDialog(task, sub)}
                                  >
                                    派发
                                  </Button>
                                  <IconButton
                                    icon="delete"
                                    label={`删除子任务「${sub.title}」`}
                                    tooltip={`删除子任务「${sub.title}」`}
                                    size="xs"
                                    variant="ghost"
                                    tone="danger"
                                    disabled={isBusy || !!state?.corruptedError}
                                    onPress={() => {
                                      set(confirmDeleteTaskId, null)
                                      set(
                                        confirmDeleteSubtaskKey,
                                        confirmingSubDelete ? null : subKey
                                      )
                                    }}
                                  />
                                </Row>
                              </Row>
                              {confirmingSubDelete && (
                                <Row justify="between" align="center" gap="xs" wrap>
                                  <Text size="xs" tone="danger">
                                    {`确认删除子任务「${sub.title}」？`}
                                  </Text>
                                  <Row gap="xs" align="center">
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      onPress={() => set(confirmDeleteSubtaskKey, null)}
                                    >
                                      取消
                                    </Button>
                                    <Button
                                      size="xs"
                                      variant="solid"
                                      tone="danger"
                                      icon="delete"
                                      disabled={isBusy}
                                      onPress={() => {
                                        set(confirmDeleteSubtaskKey, null)
                                        void runMutation(
                                          {
                                            op: 'removeSubtask',
                                            taskId: task.id,
                                            subId: sub.id
                                          },
                                          `已删除子任务「${sub.title}」（删前版本已自动备份）`
                                        )
                                      }}
                                    >
                                      确认删除
                                    </Button>
                                  </Row>
                                </Row>
                              )}
                              {subDispatch &&
                                (subDispatch.statusMessage || subDispatch.branch) && (
                                  <Text size="xs" muted>
                                    {[
                                      subDispatch.branch ? `分支 ${subDispatch.branch}` : '',
                                      subDispatch.toolName &&
                                      subDispatch.agentState === 'working'
                                        ? `正在 ${subDispatch.toolName}`
                                        : '',
                                      subDispatch.statusMessage ?? ''
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </Text>
                                )}
                            </Box>
                          )
                        })}
                      </Stack>
                    ) : (
                      <Text size="xs" muted>
                        暂无子任务，可在下方继续拆分。
                      </Text>
                    )}

                    <Row gap="xs" wrap>
                      <Input
                        label="新增子任务"
                        labelHidden
                        placeholder="添加一步子任务，回车保存…"
                        value={draftForTask}
                        disabled={isBusy}
                        onChange={(v) =>
                          update(subtaskDrafts, (prev) => ({ ...prev, [task.id]: v }))
                        }
                        onSubmit={() => void handleAddSubtask(task.id)}
                      />
                      <Button
                        size="xs"
                        variant="outline"
                        icon="add"
                        disabled={isBusy || !draftForTask.trim()}
                        onPress={() => void handleAddSubtask(task.id)}
                      >
                        拆分
                      </Button>
                    </Row>
                  </Stack>
                )}
              </Box>
            )
          })}
        </Stack>
      )}

      <Separator />
      <Text muted size="xs">
        共享存储 rev {state?.revision ?? 0} · 滚动备份 {state?.backupCount ?? 0} 份 · 永久快照{' '}
        {state?.snapshotCount ?? 0} 份
      </Text>
    </Stack>
  )
}
