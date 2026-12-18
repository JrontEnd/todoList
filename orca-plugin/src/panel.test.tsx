import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import { applyPlannerOperation, type PlannerOperation, type PlannerStatePayload } from './model'
import * as panel from './panel'

let view: TestPanel | undefined
afterEach(async () => {
  if (view) {
    await view.unmount()
    view = undefined
  }
})

function makeState(): PlannerStatePayload {
  return {
    data: {
      version: 1,
      lines: [{ id: 'l1', name: '研发线', color: '#2F5BEA', lead: '我' }],
      tasks: [
        {
          id: 't1',
          lineId: 'l1',
          title: '接入 Orca 插件',
          owner: '我',
          start: '2026-12-17',
          end: '2026-12-20',
          manualStatus: 'todo',
          subtasks: [{ id: 's1', title: '写单元测试', done: false }]
        }
      ]
    },
    revision: 1,
    updatedAt: '2026-12-17T09:00:00.000Z',
    filePath: 'memory://panel-test',
    backupCount: 1,
    snapshotCount: 0,
    recoveredFromBackup: null,
    corruptedError: null,
    dispatches: []
  }
}

test('opens dispatch popup with separate project, branch, grouped model families, per-model efforts (no max on gemini), and surface buttons', async () => {
  let state = makeState()
  const dispatched: Array<{
    taskId: string
    subId?: string
    projectPath?: string
    branch?: string
    branchMode?: string
    newBranch?: string
    agent?: string
    effort?: string
    model?: string
    surface?: string
    extraPrompt?: string
    focus?: boolean
  }> = []

  const host = mockHost({
    requests: {
      'planner.get': () => state,
      'planner.workspaces': () => ({
        focusedWorkspaceId: 'ws-1',
        projects: [
          {
            id: 'proj-cattle',
            name: 'CattleLoop',
            path: '/home/xiangyu/Code/CattleLoop',
            kind: 'git',
            isGit: true,
            isActive: true,
            branches: [
              { branch: 'main', isCurrentHead: true, hasWorktree: true },
              { branch: 'feat/alert', isCurrentHead: false, hasWorktree: false }
            ]
          }
        ],
        workspaces: [],
        agents: [
          { id: 'codex', name: 'Codex', installed: true, isDefault: true, supportsModelSelection: true },
          { id: 'claude', name: 'Claude', installed: true, isDefault: false, supportsModelSelection: true },
          { id: 'antigravity', name: 'Antigravity', installed: true, isDefault: false, supportsModelSelection: true }
        ],
        modelCatalog: {
          codex: [
            { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' }
          ],
          claude: [
            { id: 'sonnet', label: 'Claude Sonnet', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' }
          ],
          antigravity: [
            {
              id: 'gemini-4-neon',
              label: 'Gemini 4 Neon',
              efforts: ['low', 'medium', 'high', 'xhigh'],
              defaultEffort: 'high',
              effortModelIds: {
                low: 'gemini-4-neon-low',
                medium: 'gemini-4-neon-medium',
                high: 'gemini-4-neon-high',
                xhigh: 'gemini-4-neon-xhigh'
              }
            }
          ]
        },
        defaultAgent: 'antigravity',
        webAppUrl: 'http://localhost:3000',
        prefs: {}
      }),
      'planner.mutate': ({ op }: { op: PlannerOperation }) => {
        const applied = applyPlannerOperation(state.data, op)
        state = { ...state, data: applied.next, revision: state.revision + 1 }
        return state
      },
      'planner.dispatch': (input) => {
        dispatched.push(input)
        const sub = input.subId
          ? state.data.tasks[0].subtasks.find((s) => s.id === input.subId)
          : undefined
        const dispatch = {
          terminalId: input.subId ? 'term-sub-1' : 'term-99',
          taskId: input.taskId,
          taskTitle: '接入 Orca 插件',
          ...(sub ? { subId: sub.id, subtaskTitle: sub.title } : {}),
          workspaceId: 'ws-custom',
          workspaceName: 'CattleLoop',
          projectPath: input.projectPath,
          branch: input.newBranch || input.branch,
          createdBranch: input.branchMode === 'new',
          agent: input.agent ?? 'antigravity',
          effort: input.effort || undefined,
          model: input.model || undefined,
          agentState: 'working' as const,
          launchedAt: 1,
          updatedAt: 1
        }
        const applied = applyPlannerOperation(state.data, {
          op: 'moveTask',
          taskId: input.taskId,
          lineId: 'l1',
          status: 'doing'
        })
        state = {
          ...state,
          data: applied.next,
          revision: state.revision + 1,
          dispatches: [dispatch, ...state.dispatches]
        }
        return { terminalId: dispatch.terminalId, dispatch, state }
      },
      'planner.backup': () => ({
        snapshotName: 'planner-test-manual.json',
        snapshotPath: 'memory://panel-test#snap',
        revision: state.revision,
        backupCount: state.backupCount,
        snapshotCount: 1
      })
    }
  })

  view = await mount(panel, { host })
  await view.press({ role: 'button', text: /子任务/ })
  await view.press({ role: 'button', text: '派发' })

  await view.select({ type: 'Select', label: '选择项目' }, 'proj-cattle')
  await view.select({ type: 'RadioGroup', label: '分支模式' }, 'new')
  await view.select({ type: 'Select', label: '分支' }, 'main')
  await view.type({ type: 'Input', label: '新分支名' }, 'feat/my-subtask')
  await view.select({ type: 'Select', label: 'Agent' }, 'antigravity')
  await view.select({ type: 'Select', label: '模型' }, 'gemini-4-neon')
  // Gemini 4 Neon supports low/medium/high/xhigh, NOT max.
  await view.select({ type: 'RadioGroup', label: 'Effort' }, 'xhigh')
  await view.type({ type: 'Textarea', label: '补充说明' }, '只改测试文件')

  await view.press({ role: 'button', text: 'Open as chat' })

  assert.equal(dispatched.length, 1)
  assert.equal(dispatched[0].subId, 's1')
  assert.equal(dispatched[0].projectPath, '/home/xiangyu/Code/CattleLoop')
  assert.equal(dispatched[0].branch, 'main')
  assert.equal(dispatched[0].branchMode, 'new')
  assert.equal(dispatched[0].newBranch, 'feat/my-subtask')
  assert.equal(dispatched[0].agent, 'antigravity')
  assert.equal(dispatched[0].model, 'gemini-4-neon')
  assert.equal(dispatched[0].effort, 'xhigh')
  assert.equal(dispatched[0].surface, 'chat')
  assert.ok(view.find({ text: /新建分支 feat\/my-subtask/ }))
  assert.ok(view.find({ text: /antigravity·xhigh 执行中/ }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('switches branch mode to existing worktree and omits newBranch', async () => {
  let state = makeState()
  const dispatched: Array<{ branch?: string; branchMode?: string; newBranch?: string }> = []

  const host = mockHost({
    requests: {
      'planner.get': () => state,
      'planner.workspaces': () => ({
        focusedWorkspaceId: 'ws-1',
        projects: [
          {
            id: 'proj-todo',
            name: 'todoList',
            path: '/media/xiangyu/windows/Code/todoList',
            kind: 'git',
            isGit: true,
            isActive: true,
            branches: [
              {
                branch: 'JrontEnd/hawksbill',
                worktreeId: 'ws-1',
                worktreeName: 'hawksbill',
                worktreePath: '/home/xiangyu/orca/workspaces/todoList/hawksbill',
                isActive: true,
                hasWorktree: true
              },
              {
                branch: 'main',
                worktreeId: 'ws-main',
                worktreeName: 'main',
                worktreePath: '/media/xiangyu/windows/Code/todoList',
                isCurrentHead: true,
                hasWorktree: true
              }
            ]
          }
        ],
        workspaces: [],
        agents: [
          { id: 'codex', name: 'Codex', installed: true, isDefault: true, supportsModelSelection: true }
        ],
        modelCatalog: {
          codex: [
            { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' }
          ]
        },
        defaultAgent: 'codex',
        webAppUrl: 'http://localhost:3000',
        prefs: {}
      }),
      'planner.dispatch': (input) => {
        dispatched.push({
          branch: input.branch,
          branchMode: input.branchMode,
          newBranch: input.newBranch
        })
        const dispatch = {
          terminalId: 'term-existing-1',
          taskId: input.taskId,
          taskTitle: '接入 Orca 插件',
          workspaceId: 'ws-1',
          workspaceName: 'hawksbill',
          projectPath: '/home/xiangyu/orca/workspaces/todoList/hawksbill',
          branch: input.branch,
          agent: input.agent ?? 'codex',
          agentState: 'working' as const,
          launchedAt: 1,
          updatedAt: 1
        }
        state = { ...state, dispatches: [dispatch] }
        return { terminalId: dispatch.terminalId, dispatch, state }
      }
    }
  })

  view = await mount(panel, { host })
  await view.press({ role: 'button', text: '派发 Agent' })
  // Defaults to new branch mode with main selected as base branch.
  await view.type({ type: 'Input', label: '新分支名' }, 'feat/unused')
  // Switch to existing worktree mode and pick JrontEnd/hawksbill.
  await view.select({ type: 'RadioGroup', label: '分支模式' }, 'existing')
  await view.select({ type: 'Select', label: '分支' }, 'JrontEnd/hawksbill')
  await view.press({ role: 'button', text: 'Open as terminal' })

  assert.equal(dispatched.length, 1)
  assert.equal(dispatched[0].branchMode, 'existing')
  assert.equal(dispatched[0].branch, 'JrontEnd/hawksbill')
  assert.equal(dispatched[0].newBranch, undefined)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('renders live agent status details (branch, statusMessage, blocked priority) and focuses agent on click', async () => {
  const state = makeState()
  state.dispatches = [
    {
      terminalId: 'term_done_1',
      taskId: 't1',
      taskTitle: '接入 Orca 插件',
      subId: 's1',
      subtaskTitle: '写单元测试',
      workspaceId: 'ws-1',
      workspaceName: 'hawksbill',
      branch: 'main',
      agent: 'codex',
      agentState: 'done',
      launchedAt: 100,
      updatedAt: 200
    },
    {
      terminalId: 'term_live_2',
      taskId: 't1',
      taskTitle: '接入 Orca 插件',
      subId: 's1',
      subtaskTitle: '写单元测试',
      workspaceId: 'ws-1',
      workspaceName: 'feat-agent-connect',
      branch: 'feat/agent-connect',
      agent: 'antigravity',
      effort: 'xhigh',
      agentState: 'blocked',
      statusMessage: '等待确认是否修改路由',
      isLive: true,
      launchedAt: 300,
      updatedAt: 400
    }
  ]

  const focused: Array<{ terminalId: string; workspaceId?: string }> = []
  const host = mockHost({
    requests: {
      'planner.get': () => state,
      'planner.workspaces': () => ({
        focusedWorkspaceId: 'ws-1',
        projects: [],
        workspaces: [],
        agents: [],
        modelCatalog: {},
        defaultAgent: 'antigravity',
        webAppUrl: 'http://localhost:3000',
        prefs: {}
      }),
      'planner.focus': (input) => {
        focused.push({ terminalId: input.terminalId, workspaceId: input.workspaceId })
        return { ok: true as const, method: 'terminal' as const }
      }
    }
  })

  view = await mount(panel, { host })
  // Collapsed task highlights blocked subtask agent.
  assert.ok(view.find({ text: /子任务 Agent 等待确认/ }))
  // Expand subtasks to see detailed badge, statusMessage, and focus action.
  await view.press({ role: 'button', text: /子任务/ })
  assert.ok(view.find({ text: /antigravity·xhigh 等待确认/ }))
  assert.ok(view.find({ text: /等待确认是否修改路由/ }))
  await view.press({ role: 'button', text: '查看' })
  assert.equal(focused.length, 1)
  assert.equal(focused[0].terminalId, 'term_live_2')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('supports deleting both subtasks and main tasks with inline confirmation', async () => {
  let state = makeState()
  const mutations: PlannerOperation[] = []

  const host = mockHost({
    requests: {
      'planner.get': () => state,
      'planner.workspaces': () => ({
        focusedWorkspaceId: 'ws-1',
        projects: [],
        workspaces: [],
        agents: [],
        modelCatalog: {},
        defaultAgent: 'antigravity',
        webAppUrl: 'http://localhost:3000',
        prefs: {}
      }),
      'planner.mutate': ({ op }: { op: PlannerOperation }) => {
        mutations.push(op)
        const applied = applyPlannerOperation(state.data, op)
        state = { ...state, data: applied.next, revision: state.revision + 1 }
        return state
      }
    }
  })

  view = await mount(panel, { host })

  // 1. Delete subtask with cancel then confirm.
  await view.press({ role: 'button', text: /子任务/ })
  await view.press({ type: 'IconButton', label: '删除子任务「写单元测试」' })
  assert.ok(view.find({ text: /确认删除子任务「写单元测试」/ }))
  await view.press({ role: 'button', text: '取消' })
  assert.equal(mutations.length, 0)

  await view.press({ type: 'IconButton', label: '删除子任务「写单元测试」' })
  await view.press({ role: 'button', text: '确认删除' })
  assert.equal(mutations.length, 1)
  assert.deepEqual(mutations[0], { op: 'removeSubtask', taskId: 't1', subId: 's1' })
  assert.ok(view.find({ text: /已删除子任务「写单元测试」/ }))
  assert.equal(state.data.tasks[0].subtasks.length, 0)

  // Collapse task card and delete main task directly without needing to expand.
  await view.press({ role: 'button', text: /拆分子任务/ })
  await view.press({ type: 'IconButton', label: '删除主任务「接入 Orca 插件」' })
  assert.ok(view.find({ text: /确认删除主任务「接入 Orca 插件」/ }))
  await view.press({ role: 'button', text: '确认删除' })

  assert.equal(mutations.length, 2)
  assert.deepEqual(mutations[1], { op: 'removeTask', taskId: 't1' })
  assert.equal(state.data.tasks.length, 0)
  assert.ok(view.find({ text: /已删除主任务「接入 Orca 插件」/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})
