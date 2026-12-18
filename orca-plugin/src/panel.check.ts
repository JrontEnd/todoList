// `orca plugin check` renders each scenario on a fresh mock host.
// Uses memory://check and stubbed requests so check never reads or touches real user data.
import { defineCheck } from 'orca/testing'
import type { ModelFamilyOption } from './model'

const SAMPLE_CATALOG: Record<string, ModelFamilyOption[]> = {
  claude: [
    { id: 'sonnet', label: 'Claude Sonnet', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' },
    { id: 'opus', label: 'Claude Opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' }
  ],
  codex: [
    { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' }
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
}

const SAMPLE_WORKSPACES = {
  focusedWorkspaceId: 'ws-1',
  projects: [
    {
      id: 'proj-1',
      name: 'todoList',
      path: '/media/xiangyu/windows/Code/todoList',
      kind: 'git' as const,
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
  workspaces: [
    {
      id: 'ws-1',
      name: 'hawksbill',
      path: '/home/xiangyu/orca/workspaces/todoList/hawksbill',
      branch: 'JrontEnd/hawksbill',
      kind: 'worktree' as const,
      project: 'todoList'
    }
  ],
  agents: [
    { id: 'claude', name: 'Claude', installed: true, isDefault: false },
    { id: 'codex', name: 'Codex', installed: true, isDefault: true },
    { id: 'antigravity', name: 'Antigravity', installed: true, isDefault: false }
  ],
  modelCatalog: SAMPLE_CATALOG,
  defaultAgent: 'claude',
  webAppUrl: 'http://localhost:3000',
  prefs: {}
}

export default defineCheck({
  empty: {
    settings: { dataFilePath: 'memory://check-empty' },
    requests: {
      'planner.workspaces': () => SAMPLE_WORKSPACES
    }
  },
  active: {
    settings: { dataFilePath: 'memory://check-active' },
    requests: {
      'planner.get': () => ({
        data: {
          version: 1,
          lines: [
            { id: 'l1', name: '核心研发', color: '#2F5BEA', lead: '我' },
            { id: 'l2', name: '体验优化', color: '#0F7D72', lead: '我' }
          ],
          tasks: [
            {
              id: 't1',
              lineId: 'l1',
              title: '打通 Orca 侧边栏与本地共享存储',
              owner: '我',
              start: '2026-12-17',
              end: '2026-12-20',
              manualStatus: 'doing',
              subtasks: [
                { id: 's1', title: '实现原子写入与自动备份', done: true },
                { id: 's2', title: '联调一键派发 Agent', done: false }
              ]
            },
            {
              id: 't2',
              lineId: 'l2',
              title: '补充备份恢复提示',
              owner: '我',
              start: '2026-12-18',
              end: '2026-12-22',
              manualStatus: 'todo',
              subtasks: []
            }
          ]
        },
        revision: 4,
        updatedAt: '2026-12-17T09:00:00.000Z',
        filePath: '~/.local/share/todolist-planner/planner.json',
        backupCount: 3,
        snapshotCount: 1,
        recoveredFromBackup: null,
        corruptedError: null,
        dispatches: [
          {
            terminalId: 'term-1',
            taskId: 't1',
            subId: 's2',
            subtaskTitle: '联调一键派发 Agent',
            taskTitle: '打通 Orca 侧边栏与本地共享存储',
            workspaceId: 'ws-1',
            workspaceName: 'hawksbill',
            agent: 'claude',
            agentState: 'working',
            launchedAt: 1797498000000,
            updatedAt: 1797498060000
          }
        ]
      }),
      'planner.workspaces': () => SAMPLE_WORKSPACES
    }
  },
  recovered: {
    settings: { dataFilePath: 'memory://check-recovered' },
    requests: {
      'planner.get': () => ({
        data: { version: 1, lines: [], tasks: [] },
        revision: 2,
        updatedAt: '2026-12-17T09:00:00.000Z',
        filePath: '~/.local/share/todolist-planner/planner.json',
        backupCount: 2,
        snapshotCount: 1,
        recoveredFromBackup: 'last-good.json',
        corruptedError: null,
        dispatches: []
      }),
      'planner.workspaces': () => SAMPLE_WORKSPACES
    }
  }
})
