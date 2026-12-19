import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { setCliRunnerForTests } from './orcaCli'
import * as main from './worker'

let tmpDirs: string[] = []

async function makeTempFile(): Promise<{ dir: string; filePath: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'todolist-orca-test-'))
  tmpDirs.push(dir)
  return { dir, filePath: path.join(dir, 'planner.json') }
}

afterEach(async () => {
  setCliRunnerForTests(null)
  for (const dir of tmpDirs) {
    await fs.rm(dir, { recursive: true, force: true })
  }
  tmpDirs = []
})

test('persists mutations atomically with backups, non-destructive merge, and before-clear snapshot', async () => {
  const { dir, filePath } = await makeTempFile()
  const host = mockHost({
    settings: { dataFilePath: filePath },
    results: {
      'statusBar.update': { ok: true }
    }
  })
  const worker = await mountWorker(main, { host })

  const s1 = await worker.request('planner.mutate', {
    op: { op: 'addLine', id: 'l1', name: '工作线 A', lead: '我' }
  })
  assert.equal(s1.revision, 1)
  assert.equal(s1.data.lines.length, 1)

  const s2 = await worker.request('planner.mutate', {
    op: {
      op: 'addTask',
      id: 't1',
      lineId: 'l1',
      title: '个人重要任务',
      owner: '我',
      start: '2026-12-17',
      end: '2026-12-20'
    }
  })
  assert.equal(s2.revision, 2)
  assert.equal(s2.backupCount, 1)

  // Non-destructive importMerge keeps existing t1 and adds unseen l2/t2 while saving pre-import snapshot.
  const s3 = await worker.request('planner.mutate', {
    op: {
      op: 'importMerge',
      data: {
        version: 1,
        lines: [
          { id: 'l1', name: '覆盖尝试(应被忽略)', color: '#000', lead: '他人' },
          { id: 'l2', name: '工作线 B', color: '#0F7D72', lead: '我' }
        ],
        tasks: [
          {
            id: 't1',
            lineId: 'l1',
            title: '覆盖尝试(应被忽略)',
            owner: '他人',
            start: '2026-12-17',
            end: '2026-12-20',
            subtasks: [],
            manualStatus: 'done'
          },
          {
            id: 't2',
            lineId: 'l2',
            title: '迁移过来的旧任务',
            owner: '我',
            start: '2026-12-17',
            end: '2026-12-19',
            subtasks: [],
            manualStatus: 'todo'
          }
        ]
      }
    }
  })
  assert.equal(s3.data.lines.length, 2)
  assert.equal(s3.data.lines.find((l) => l.id === 'l1')?.name, '工作线 A')
  assert.equal(s3.data.tasks.length, 2)
  assert.equal(s3.data.tasks.find((t) => t.id === 't1')?.title, '个人重要任务')
  assert.equal(s3.snapshotCount, 1)

  // Clear creates a permanent before-clear snapshot before clearing.
  const s4 = await worker.request('planner.mutate', { op: { op: 'clearAll' } })
  assert.equal(s4.data.tasks.length, 0)
  assert.equal(s4.snapshotCount, 2)
  const snapFiles = await fs.readdir(path.join(dir, 'backups', 'snapshots'))
  assert.ok(snapFiles.some((f) => f.includes('before-clear')))

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('quarantines corrupted planner.json and recovers automatically from last-good.json', async () => {
  const { dir, filePath } = await makeTempFile()
  const host = mockHost({
    settings: { dataFilePath: filePath },
    results: { 'statusBar.update': { ok: true } }
  })
  const worker = await mountWorker(main, { host })

  await worker.request('planner.mutate', {
    op: { op: 'addLine', id: 'l1', name: '主线', lead: '我' }
  })
  await worker.request('planner.mutate', {
    op: {
      op: 'addTask',
      id: 't1',
      lineId: 'l1',
      title: '不能丢的数据',
      owner: '我',
      start: '2026-12-17',
      end: '2026-12-18'
    }
  })

  // Simulate abrupt corruption / truncation of planner.json.
  await fs.writeFile(filePath, '{"schemaVersion":1,"broken":', 'utf8')

  const recovered = await worker.request('planner.get')
  assert.equal(recovered.corruptedError, null)
  assert.equal(recovered.recoveredFromBackup, 'last-good.json')
  assert.equal(recovered.data.tasks.length, 1)
  assert.equal(recovered.data.tasks[0].title, '不能丢的数据')

  const quarantined = await fs.readdir(path.join(dir, 'corrupted'))
  assert.equal(quarantined.length, 1)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('refuses to overwrite corrupted planner.json when no backup exists', async () => {
  const { filePath } = await makeTempFile()
  await fs.writeFile(filePath, 'NOT VALID JSON', 'utf8')

  const host = mockHost({
    settings: { dataFilePath: filePath },
    results: { 'statusBar.update': { ok: true } }
  })
  const worker = await mountWorker(main, { host })

  const state = await worker.request('planner.get')
  assert.ok(state.corruptedError)

  let threw = false
  try {
    await worker.request('planner.mutate', {
      op: { op: 'addLine', name: '新线', lead: '我' }
    })
  } catch {
    threw = true
  }
  assert.equal(threw, true)
  // Original file must remain intact on disk (never overwritten with empty data).
  assert.equal(await fs.readFile(filePath, 'utf8'), 'NOT VALID JSON')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('dispatches task to Orca agent and notifies on done without silently closing task by default', async () => {
  const { filePath } = await makeTempFile()
  const host = mockHost({
    settings: {
      dataFilePath: filePath,
      autoMoveDoingOnDispatch: true,
      autoMarkDoneOnAgentSuccess: false,
      notifyOnAgentDone: true
    },
    results: {
      'statusBar.update': { ok: true },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'hawksbill',
            project: 'todoList',
            projectId: 'p1',
            path: '/tmp/ws',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agent.launch': { terminalId: 'term-42' },
      'notifications.show': { delivered: true }
    }
  })

  const worker = await mountWorker(main, { host })
  await worker.request('planner.mutate', {
    op: { op: 'addLine', id: 'l1', name: '开发线', lead: '我' }
  })
  await worker.request('planner.mutate', {
    op: {
      op: 'addTask',
      id: 't1',
      lineId: 'l1',
      title: '修好登录重定向',
      owner: '我',
      start: '2026-12-17',
      end: '2026-12-20'
    }
  })

  const launched = await worker.request('planner.dispatch', {
    taskId: 't1',
    workspaceId: 'ws-1',
    agent: 'claude'
  })
  assert.equal(launched.terminalId, 'term-42')
  assert.equal(launched.state.data.tasks[0].manualStatus, 'doing')
  assert.equal(host.callsOf('agent.launch').length, 1)

  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-1',
    paneKey: 'pane-1',
    terminalId: 'term-42',
    state: 'done',
    receivedAt: 1000,
    mainAgent: { state: 'done', outcome: 'success', stateStartedAt: 900 }
  })

  assert.equal(host.callsOf('notifications.show').length, 1)
  // Default autoMarkDoneOnAgentSuccess is false: task stays in doing for user review.
  const after = await worker.request('planner.get')
  assert.equal(after.data.tasks[0].manualStatus, 'doing')
  assert.equal(after.dispatches[0].agentState, 'done')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('dispatches a specific subtask with focused prompt and only completes that subtask on auto-complete', async () => {
  const { filePath } = await makeTempFile()
  const host = mockHost({
    settings: {
      dataFilePath: filePath,
      autoMoveDoingOnDispatch: true,
      autoMarkDoneOnAgentSuccess: true,
      notifyOnAgentDone: true
    },
    results: {
      'statusBar.update': { ok: true },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'hawksbill',
            project: 'todoList',
            projectId: 'p1',
            path: '/tmp/ws',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agent.launch': { terminalId: 'term-sub-7' },
      'notifications.show': { delivered: true }
    }
  })

  const worker = await mountWorker(main, { host })
  await worker.request('planner.mutate', {
    op: { op: 'addLine', id: 'l1', name: '开发线', lead: '我' }
  })
  await worker.request('planner.mutate', {
    op: {
      op: 'addTask',
      id: 't1',
      lineId: 'l1',
      title: '完善登录流程',
      owner: '我',
      start: '2026-12-17',
      end: '2026-12-20'
    }
  })
  await worker.request('planner.mutate', {
    op: { op: 'addSubtask', id: 's1', taskId: 't1', title: '补齐回调校验' }
  })
  await worker.request('planner.mutate', {
    op: { op: 'addSubtask', id: 's2', taskId: 't1', title: '补充集成测试' }
  })

  const launched = await worker.request('planner.dispatch', {
    taskId: 't1',
    subId: 's1',
    workspaceId: 'ws-1',
    agent: 'codex'
  })
  assert.equal(launched.terminalId, 'term-sub-7')
  assert.equal(launched.dispatch.subId, 's1')
  assert.equal(launched.dispatch.subtaskTitle, '补齐回调校验')
  // Parent task automatically moves todo -> doing while subtasks remain unchecked.
  assert.equal(launched.state.data.tasks[0].manualStatus, 'doing')
  assert.equal(launched.state.data.tasks[0].subtasks[0].done, false)

  const launchCalls = host.callsOf('agent.launch')
  assert.equal(launchCalls.length, 1)
  const launchParams = launchCalls[0] as { prompt?: string }
  assert.ok(launchParams.prompt?.includes('当前目标子任务：补齐回调校验'))
  assert.ok(launchParams.prompt?.includes('👉 [当前目标] 补齐回调校验'))

  // When agent finishes with success and autoMarkDoneOnAgentSuccess is true,
  // ONLY s1 is marked done; s2 remains undone and parent task stays doing.
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-1',
    paneKey: 'pane-2',
    terminalId: 'term-sub-7',
    state: 'done',
    receivedAt: 2000,
    mainAgent: { state: 'done', outcome: 'success', stateStartedAt: 1900 }
  })

  const after = await worker.request('planner.get')
  assert.equal(after.data.tasks[0].subtasks.find((s) => s.id === 's1')?.done, true)
  assert.equal(after.data.tasks[0].subtasks.find((s) => s.id === 's2')?.done, false)
  assert.equal(after.data.tasks[0].manualStatus, 'doing')
  assert.equal(host.callsOf('notifications.show').length, 1)
  const notifParams = host.callsOf('notifications.show')[0] as { title?: string }
  assert.ok(notifParams.title?.includes('补齐回调校验'))
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('registers custom project path and passes --model, --effort, and --focus via orca CLI', async () => {
  const { filePath } = await makeTempFile()
  const customProjectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'todolist-custom-proj-'))
  tmpDirs.push(customProjectDir)

  const cliCalls: Array<{ command: string; args: string[] }> = []
  setCliRunnerForTests(async (command, args) => {
    cliCalls.push({ command, args })
    if (command === 'git') {
      throw new Error('not a git repo')
    }
    if (args[0] === 'repo' && args[1] === 'add') {
      return { stdout: JSON.stringify({ ok: true, result: { added: true } }), stderr: '' }
    }
    if (args[0] === 'agent' && args[1] === 'launch') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { outcome: { kind: 'terminal', handle: 'term-cli-88' } }
        }),
        stderr: ''
      }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  })

  const host = mockHost({
    settings: { dataFilePath: filePath, autoMoveDoingOnDispatch: true },
    results: {
      'statusBar.update': { ok: true },
      'workspace.list': { workspaces: [], truncated: false }
    }
  })

  const worker = await mountWorker(main, { host })
  await worker.request('planner.mutate', {
    op: { op: 'addLine', id: 'l1', name: '监控线', lead: '我' }
  })
  await worker.request('planner.mutate', {
    op: {
      op: 'addTask',
      id: 't1',
      lineId: 'l1',
      title: '实时报警',
      owner: '我',
      start: '2026-12-17',
      end: '2026-12-19'
    }
  })
  await worker.request('planner.mutate', {
    op: { op: 'addSubtask', id: 's1', taskId: 't1', title: '接入报警API' }
  })

  const res = await worker.request('planner.dispatch', {
    taskId: 't1',
    subId: 's1',
    projectPath: customProjectDir,
    agent: 'claude',
    effort: 'high',
    model: 'sonnet',
    extraPrompt: '先阅读 docs/monitoring-alerting.md',
    focus: true
  })

  assert.equal(res.terminalId, 'term-cli-88')
  assert.equal(res.dispatch.projectPath, customProjectDir)
  assert.equal(res.dispatch.effort, 'high')
  assert.equal(res.dispatch.model, 'Claude Sonnet')
  const orcaCalls = cliCalls.filter((c) => c.command !== 'git' && !c.command.endsWith('agy'))
  assert.equal(orcaCalls.length, 2)
  assert.equal(orcaCalls[0].args[0], 'repo')
  assert.equal(orcaCalls[0].args[1], 'add')
  assert.ok(orcaCalls[0].args.includes(customProjectDir))

  const launchArgs = orcaCalls[1].args
  assert.equal(launchArgs[0], 'agent')
  assert.equal(launchArgs[1], 'launch')
  assert.ok(launchArgs.includes('--agent'))
  assert.ok(launchArgs.includes('claude'))
  assert.ok(launchArgs.includes('--worktree'))
  assert.ok(launchArgs.includes(`path:${customProjectDir}`))
  assert.ok(launchArgs.includes('--model'))
  assert.ok(launchArgs.includes('sonnet'))
  assert.ok(launchArgs.includes('--effort'))
  assert.ok(launchArgs.includes('high'))
  assert.ok(launchArgs.includes('--focus'))

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('maps antigravity gemini-4-neon + xhigh to exact variant model id without --effort', async () => {
  const { filePath } = await makeTempFile()
  const projDir = await fs.mkdtemp(path.join(os.tmpdir(), 'todolist-agy-proj-'))
  tmpDirs.push(projDir)

  const cliCalls: Array<{ command: string; args: string[] }> = []
  setCliRunnerForTests(async (command, args) => {
    cliCalls.push({ command, args })
    if (command === 'git') throw new Error('not git')
    if (command.endsWith('agy')) {
      return {
        stdout: 'gemini-4-neon-xhigh  Gemini 4 Neon (XHigh)\ngemini-4-neon-high  Gemini 4 Neon (High)\n',
        stderr: ''
      }
    }
    return {
      stdout: JSON.stringify({
        ok: true,
        result: { outcome: { kind: 'terminal', handle: 'term-agy-9' } }
      }),
      stderr: ''
    }
  })

  const host = mockHost({
    settings: { dataFilePath: filePath },
    results: {
      'statusBar.update': { ok: true },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-agy',
            kind: 'folder',
            name: 'CattleLoop',
            project: 'CattleLoop',
            projectId: 'p-agy',
            path: projDir,
            branch: null,
            hostId: 'local'
          }
        ],
        truncated: false
      }
    }
  })

  const worker = await mountWorker(main, { host })
  await worker.request('planner.mutate', {
    op: { op: 'addLine', id: 'l1', name: '线1', lead: '我' }
  })
  await worker.request('planner.mutate', {
    op: {
      op: 'addTask',
      id: 't1',
      lineId: 'l1',
      title: '导入模型',
      owner: '我',
      start: '2026-12-17',
      end: '2026-12-19'
    }
  })

  const res = await worker.request('planner.dispatch', {
    taskId: 't1',
    projectPath: projDir,
    agent: 'antigravity',
    model: 'gemini-4-neon',
    effort: 'xhigh',
    surface: 'terminal',
    focus: true
  })

  assert.equal(res.terminalId, 'term-agy-9')
  assert.equal(res.dispatch.model, 'Gemini 4 Neon')
  assert.equal(res.dispatch.effort, 'xhigh')

  const launchCall = cliCalls.find((c) => c.args[0] === 'agent' && c.args[1] === 'launch')
  assert.ok(launchCall)
  assert.ok(launchCall.args.includes('--model'))
  assert.ok(launchCall.args.includes('gemini-4-neon-xhigh'))
  assert.ok(!launchCall.args.includes('--effort'))
  assert.ok(launchCall.args.includes('--surface'))
  assert.ok(launchCall.args.includes('terminal'))

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})


test('creates a new worktree & custom branch from main even when main already has a worktree, using --repo path:<repoPath>', async () => {
  const { filePath } = await makeTempFile()
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'todolist-git-proj-'))
  tmpDirs.push(repoDir)

  const cliCalls: Array<{ command: string; args: string[] }> = []
  setCliRunnerForTests(async (command, args) => {
    cliCalls.push({ command, args })
    if (command === 'git') {
      return { stdout: '*\tmain\n \tJrontEnd/hawksbill\n', stderr: '' }
    }
    if (args[0] === 'worktree' && args[1] === 'create') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktree: {
              id: `repo-uuid::/tmp/wt/feat-fix-branch`,
              path: '/tmp/wt/feat-fix-branch',
              displayName: 'feat-fix-branch',
              branch: 'refs/heads/feat/fix-branch'
            },
            launch: {
              outcome: { kind: 'structured', handle: 'orca_session_id:chat-101' }
            }
          }
        }),
        stderr: ''
      }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  })

  const host = mockHost({
    settings: { dataFilePath: filePath, autoMoveDoingOnDispatch: true },
    results: {
      'statusBar.update': { ok: true },
      'project.list': {
        projects: [
          {
            id: 'github:jrontend/todolist',
            name: 'todoList',
            kind: 'git',
            hostId: 'local',
            path: repoDir
          }
        ],
        truncated: false
      },
      'workspace.list': {
        workspaces: [
          {
            id: `repo-uuid::${repoDir}`,
            kind: 'worktree',
            name: 'main',
            project: 'todoList',
            projectId: 'github:jrontend/todolist',
            path: repoDir,
            branch: 'refs/heads/main',
            hostId: 'local'
          }
        ],
        truncated: false
      }
    }
  })

  const worker = await mountWorker(main, { host })
  await worker.request('planner.mutate', {
    op: { op: 'addLine', id: 'l1', name: 'TODOList', lead: '我' }
  })
  await worker.request('planner.mutate', {
    op: {
      op: 'addTask',
      id: 't1',
      lineId: 'l1',
      title: '打通 todo 和 orca',
      owner: '我',
      start: '2026-12-17',
      end: '2026-12-24'
    }
  })
  await worker.request('planner.mutate', {
    op: { op: 'addSubtask', id: 's1', taskId: 't1', title: '修复派发agent不能创建新分支的问题' }
  })

  const res = await worker.request('planner.dispatch', {
    taskId: 't1',
    subId: 's1',
    projectPath: repoDir,
    branch: 'main',
    branchMode: 'new',
    newBranch: 'feat/fix-branch',
    agent: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
    surface: 'chat',
    focus: true
  })

  assert.equal(res.terminalId, 'orca_session_id:chat-101')
  assert.equal(res.dispatch.workspaceId, 'repo-uuid::/tmp/wt/feat-fix-branch')
  assert.equal(res.dispatch.workspaceName, 'feat-fix-branch')
  assert.equal(res.dispatch.projectPath, '/tmp/wt/feat-fix-branch')
  assert.equal(res.dispatch.branch, 'feat/fix-branch')
  assert.equal(res.dispatch.createdBranch, true)

  const createCall = cliCalls.find((c) => c.args[0] === 'worktree' && c.args[1] === 'create')
  assert.ok(createCall)
  assert.ok(createCall.args.includes('--repo'))
  assert.ok(createCall.args.includes(`path:${repoDir}`))
  assert.ok(!createCall.args.includes('id:github:jrontend/todolist'))
  assert.ok(createCall.args.includes('--base-branch'))
  assert.ok(createCall.args.includes('main'))
  assert.ok(createCall.args.includes('--branch'))
  assert.ok(createCall.args.includes('feat/fix-branch'))
  assert.ok(createCall.args.includes('--name'))
  assert.ok(createCall.args.includes('feat-fix-branch'))
  assert.ok(createCall.args.includes('--no-parent'))
  assert.ok(createCall.args.includes('--activate'))

  const chatRenameCall = cliCalls.find(
    (c) => c.args[0] === 'chat' && c.args[1] === 'rename'
  )
  assert.ok(chatRenameCall)
  assert.ok(chatRenameCall.args.includes('--session'))
  assert.ok(chatRenameCall.args.includes('chat-101'))
  assert.ok(chatRenameCall.args.includes('--name=修复派发agent不能创建新分支的问题'))

  // Saved prefs retain the base branch and branchMode, not the one-off created branch name.
  const wsMeta = await worker.request('planner.workspaces')
  assert.equal(wsMeta.prefs.branchMode, 'new')
  assert.equal(wsMeta.prefs.branch, 'main')

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('auto-names new branch when newBranch is omitted, registers unregistered git repo, and rejects invalid branch names or folder repos', async () => {
  const { filePath } = await makeTempFile()
  const unregisteredGitDir = await fs.mkdtemp(path.join(os.tmpdir(), 'todolist-unreg-git-'))
  const folderGitDir = await fs.mkdtemp(path.join(os.tmpdir(), 'todolist-folder-git-'))
  tmpDirs.push(unregisteredGitDir, folderGitDir)

  const cliCalls: Array<{ command: string; args: string[] }> = []
  setCliRunnerForTests(async (command, args) => {
    cliCalls.push({ command, args })
    if (command === 'git') {
      return { stdout: '*\tmain\n', stderr: '' }
    }
    if (args[0] === 'repo' && args[1] === 'add') {
      return { stdout: JSON.stringify({ ok: true, result: { added: true } }), stderr: '' }
    }
    if (args[0] === 'worktree' && args[1] === 'create') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktree: {
              id: `unreg-uuid::/tmp/wt/auto-1`,
              path: '/tmp/wt/auto-1',
              displayName: 'main-task-1234',
              branch: 'refs/heads/JrontEnd/main-task-1234'
            },
            launch: {
              outcome: { kind: 'terminal', handle: 'term-wt-2' }
            }
          }
        }),
        stderr: ''
      }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  })

  const host = mockHost({
    settings: { dataFilePath: filePath },
    results: {
      'statusBar.update': { ok: true },
      'project.list': {
        projects: [
          {
            id: 'repo:folder-1',
            name: 'CattleLoop',
            kind: 'folder',
            hostId: 'local',
            path: folderGitDir
          }
        ],
        truncated: false
      },
      'workspace.list': {
        workspaces: [
          {
            id: `folder-1::${folderGitDir}`,
            kind: 'folder',
            name: 'CattleLoop',
            project: 'CattleLoop',
            projectId: 'repo:folder-1',
            path: folderGitDir,
            branch: null,
            hostId: 'local'
          }
        ],
        truncated: false
      }
    }
  })

  const worker = await mountWorker(main, { host })
  await worker.request('planner.mutate', {
    op: { op: 'addLine', id: 'l1', name: '研发线', lead: '我' }
  })
  await worker.request('planner.mutate', {
    op: {
      op: 'addTask',
      id: 't1',
      lineId: 'l1',
      title: '测试新分支',
      owner: '我',
      start: '2026-12-17',
      end: '2026-12-20'
    }
  })

  // 1. Unregistered local git repo auto-registers as --kind git, then creates worktree without --branch.
  const res = await worker.request('planner.dispatch', {
    taskId: 't1',
    projectPath: unregisteredGitDir,
    branch: 'main',
    branchMode: 'new',
    agent: 'claude',
    model: 'sonnet',
    effort: 'high',
    surface: 'terminal',
    focus: true
  })
  assert.equal(res.terminalId, 'term-wt-2')
  assert.equal(res.dispatch.branch, 'JrontEnd/main-task-1234')
  assert.equal(res.dispatch.createdBranch, true)

  const addCall = cliCalls.find((c) => c.args[0] === 'repo' && c.args[1] === 'add')
  assert.ok(addCall)
  assert.ok(addCall.args.includes('--kind'))
  assert.ok(addCall.args.includes('git'))

  const wtCall = cliCalls.find((c) => c.args[0] === 'worktree' && c.args[1] === 'create')
  assert.ok(wtCall)
  assert.ok(wtCall.args.includes(`path:${unregisteredGitDir}`))
  assert.ok(wtCall.args.includes('--base-branch'))
  assert.ok(wtCall.args.includes('main'))
  assert.ok(!wtCall.args.includes('--branch'))

  // 2. Rejects invalid newBranch name.
  let badBranchErr = ''
  try {
    await worker.request('planner.dispatch', {
      taskId: 't1',
      projectPath: unregisteredGitDir,
      branch: 'main',
      branchMode: 'new',
      newBranch: 'feat/bad branch',
      agent: 'claude'
    })
  } catch (err) {
    badBranchErr = err instanceof Error ? err.message : String(err)
  }
  assert.ok(badBranchErr.includes('不合法'))

  // 3. Rejects branchMode='new' on folder-kind Orca project with clear message.
  let folderErr = ''
  try {
    await worker.request('planner.dispatch', {
      taskId: 't1',
      projectPath: folderGitDir,
      branch: 'main',
      branchMode: 'new',
      agent: 'claude'
    })
  } catch (err) {
    folderErr = err instanceof Error ? err.message : String(err)
  }
  assert.ok(folderErr.includes('普通文件夹'))

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('shares agent-dispatches.json with web app, matches agent.status.changed by sessionId/paneKey, and focuses live agents', async () => {
  const { dir, filePath } = await makeTempFile()
  const cliCalls: Array<{ command: string; args: string[] }> = []
  setCliRunnerForTests(async (command, args) => {
    cliCalls.push({ command, args })
    if (args[0] === 'terminal' && args[1] === 'switch') {
      return { stdout: JSON.stringify({ ok: true, result: { switched: true } }), stderr: '' }
    }
    if (args[0] === 'worktree' && args[1] === 'activate') {
      return { stdout: JSON.stringify({ ok: true, result: { activated: true } }), stderr: '' }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  })

  // Pre-seed a web-dispatched agent record in shared agent-dispatches.json.
  const sharedPath = path.join(dir, 'agent-dispatches.json')
  await fs.writeFile(
    sharedPath,
    JSON.stringify(
      {
        schemaVersion: 1,
        revision: 1,
        updatedAt: '2026-12-17T12:00:00.000Z',
        dispatches: [
          {
            id: 'orca_session_id:sess-web-99',
            handle: 'orca_session_id:sess-web-99',
            orcaSessionId: 'sess-web-99',
            taskId: 't1',
            taskTitle: '打通 todo 和 orca',
            subId: 's1',
            subtaskTitle: '支持关联agent任务状态显示',
            worktreeId: 'repo::/tmp/wt/feat-agent-connect',
            workspaceName: 'feat-agent-connect',
            projectPath: '/tmp/wt/feat-agent-connect',
            branch: 'feat/agent-connect',
            agent: 'antigravity',
            model: 'Gemini 4 Neon',
            effort: 'xhigh',
            surface: 'chat',
            state: 'working',
            isLive: true,
            source: 'dispatch',
            launchedAt: 1000,
            updatedAt: 1000
          }
        ],
        dismissedKeys: []
      },
      null,
      2
    ),
    'utf8'
  )

  const host = mockHost({
    settings: {
      dataFilePath: filePath,
      notifyOnAgentDone: true,
      autoMarkDoneOnAgentSuccess: false
    },
    results: {
      'statusBar.update': { ok: true },
      'notifications.show': { delivered: true }
    }
  })

  const worker = await mountWorker(main, { host })
  const initial = await worker.request('planner.get')
  assert.equal(initial.dispatches.length, 1)
  assert.equal(initial.dispatches[0].terminalId, 'orca_session_id:sess-web-99')
  assert.equal(initial.dispatches[0].agentState, 'working')
  assert.equal(initial.dispatches[0].branch, 'feat/agent-connect')

  // Emit status change matching by sessionId (without terminalId matching).
  await worker.emit('agent.status.changed', {
    workspaceId: 'repo::/tmp/wt/feat-agent-connect',
    paneKey: 'pane-chat-99',
    sessionId: 'sess-web-99',
    state: 'blocked',
    receivedAt: 2500
  })

  const afterBlocked = await worker.request('planner.get')
  assert.equal(afterBlocked.dispatches[0].agentState, 'blocked')
  assert.equal(afterBlocked.dispatches[0].paneKey, 'pane-chat-99')
  assert.equal(host.callsOf('notifications.show').length, 1)

  // Verify update persisted back to shared agent-dispatches.json for the web app.
  const persistedRaw = JSON.parse(await fs.readFile(sharedPath, 'utf8')) as {
    dispatches: Array<{ state: string; paneKey?: string }>
  }
  assert.equal(persistedRaw.dispatches[0].state, 'blocked')
  assert.equal(persistedRaw.dispatches[0].paneKey, 'pane-chat-99')

  // Focus terminal handle uses `orca terminal switch`; chat handle falls back to `worktree activate`.
  const termFocus = await worker.request('planner.focus', {
    terminalId: 'term_abc',
    workspaceId: 'repo::/tmp/wt/feat-agent-connect'
  })
  assert.equal(termFocus.method, 'terminal')

  const chatFocus = await worker.request('planner.focus', {
    terminalId: 'orca_session_id:sess-web-99',
    workspaceId: 'repo::/tmp/wt/feat-agent-connect'
  })
  assert.equal(chatFocus.method, 'worktree')
  assert.ok(cliCalls.some((c) => c.args[0] === 'terminal' && c.args[1] === 'switch'))
  assert.ok(cliCalls.some((c) => c.args[0] === 'worktree' && c.args[1] === 'activate'))

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('automatically sets Orca terminal and chat titles to the dispatched main task or subtask title', async () => {
  const { filePath } = await makeTempFile()
  const projDir = await fs.mkdtemp(path.join(os.tmpdir(), 'todolist-title-proj-'))
  tmpDirs.push(projDir)

  let launchSeq = 0
  let failNextRename = false
  const cliCalls: Array<{ command: string; args: string[] }> = []
  setCliRunnerForTests(async (command, args) => {
    cliCalls.push({ command, args })
    if (command === 'git') throw new Error('not git')
    if (args[0] === 'agent' && args[1] === 'launch') {
      launchSeq += 1
      if (launchSeq === 1) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { outcome: { kind: 'terminal', handle: 'term_main_1' } }
          }),
          stderr: ''
        }
      }
      if (launchSeq === 2) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { outcome: { kind: 'terminal', handle: 'term_sub_2' } }
          }),
          stderr: ''
        }
      }
      if (launchSeq === 3) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              outcome: {
                kind: 'structured',
                handle: 'structured-agent-session-abc12345-def6-7890-abcd-ef1234567890'
              }
            }
          }),
          stderr: ''
        }
      }
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { outcome: { kind: 'terminal', handle: 'term_fail_rename_4' } }
        }),
        stderr: ''
      }
    }
    if ((args[0] === 'terminal' || args[0] === 'chat') && args[1] === 'rename') {
      if (failNextRename) {
        throw new Error('simulated rename failure')
      }
      return { stdout: JSON.stringify({ ok: true, result: { applied: true } }), stderr: '' }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  })

  const host = mockHost({
    settings: { dataFilePath: filePath },
    results: {
      'statusBar.update': { ok: true },
      'workspace.list': {
        workspaces: [
          {
            id: `folder-title::${projDir}`,
            kind: 'folder',
            name: 'todoList',
            project: 'todoList',
            projectId: 'p-title',
            path: projDir,
            branch: null,
            hostId: 'local'
          }
        ],
        truncated: false
      }
    }
  })

  const worker = await mountWorker(main, { host })
  await worker.request('planner.mutate', {
    op: { op: 'addLine', id: 'l1', name: 'TODOList', lead: '我' }
  })
  await worker.request('planner.mutate', {
    op: {
      op: 'addTask',
      id: 't1',
      lineId: 'l1',
      title: '打通 todo 和 orca',
      owner: '我',
      start: '2026-12-17',
      end: '2026-12-24'
    }
  })
  await worker.request('planner.mutate', {
    op: { op: 'addSubtask', id: 's1', taskId: 't1', title: '设置关联 agent 任务标题' }
  })
  await worker.request('planner.mutate', {
    op: { op: 'addSubtask', id: 's2', taskId: 't1', title: '--flag 风格标题' }
  })

  // 1. Main task in terminal mode -> terminal rename with main task title.
  await worker.request('planner.dispatch', {
    taskId: 't1',
    projectPath: projDir,
    agent: 'antigravity',
    surface: 'terminal',
    focus: true
  })
  const mainRename = cliCalls.find(
    (c) => c.args[0] === 'terminal' && c.args[1] === 'rename' && c.args.includes('term_main_1')
  )
  assert.ok(mainRename)
  assert.ok(mainRename.args.includes('--title=打通 todo 和 orca'))

  // 2. Subtask in terminal mode -> terminal rename with subtask title.
  await worker.request('planner.dispatch', {
    taskId: 't1',
    subId: 's1',
    projectPath: projDir,
    agent: 'antigravity',
    surface: 'terminal',
    focus: true
  })
  const subTerminalRename = cliCalls.find(
    (c) => c.args[0] === 'terminal' && c.args[1] === 'rename' && c.args.includes('term_sub_2')
  )
  assert.ok(subTerminalRename)
  assert.ok(subTerminalRename.args.includes('--title=设置关联 agent 任务标题'))

  // 3. Subtask in chat mode with structured-agent-session-* handle and `--` title -> chat rename with bare UUID and `--name=...`.
  const chatRes = await worker.request('planner.dispatch', {
    taskId: 't1',
    subId: 's2',
    projectPath: projDir,
    agent: 'antigravity',
    surface: 'chat',
    focus: true
  })
  assert.equal(chatRes.dispatch.orcaSessionId, 'abc12345-def6-7890-abcd-ef1234567890')
  const chatRename = cliCalls.find((c) => c.args[0] === 'chat' && c.args[1] === 'rename')
  assert.ok(chatRename)
  assert.ok(chatRename.args.includes('--session'))
  assert.ok(chatRename.args.includes('abc12345-def6-7890-abcd-ef1234567890'))
  assert.ok(chatRename.args.includes('--name=--flag 风格标题'))

  // 4. Best-effort: rename failure never fails the dispatch itself.
  failNextRename = true
  const fallbackRes = await worker.request('planner.dispatch', {
    taskId: 't1',
    subId: 's1',
    projectPath: projDir,
    agent: 'antigravity',
    surface: 'terminal',
    focus: true
  })
  assert.equal(fallbackRes.terminalId, 'term_fail_rename_4')

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})