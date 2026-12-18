import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  applyPlannerOperation,
  createEmptyPlannerData,
  stripSessionPrefix,
  validatePlannerData,
  type AgentLiveState,
  type DispatchRecord,
  type PlannerData,
  type PlannerEnvelope,
  type PlannerOperation
} from './model'

export interface ReadStoreResult {
  envelope: PlannerEnvelope
  filePath: string
  backupCount: number
  snapshotCount: number
  recoveredFromBackup?: string
}

export class CorruptedStoreError extends Error {
  readonly code = 'STORE_CORRUPTED'
  readonly quarantinePath?: string

  constructor(message: string, quarantinePath?: string) {
    super(message)
    this.name = 'CorruptedStoreError'
    this.quarantinePath = quarantinePath
  }
}

const MAX_ROLLING_BACKUPS = 50
const LOCK_TIMEOUT_MS = 5000
const STALE_LOCK_DEAD_PID_MS = 15_000
const STALE_LOCK_FORCE_MS = 60_000

const memoryStores = new Map<string, PlannerEnvelope>()

export function isMemoryPath(filePath: string): boolean {
  return filePath.startsWith('memory://')
}

export function expandHome(filePath: string): string {
  if (filePath === '~') return os.homedir()
  if (filePath.startsWith('~/')) {
    return path.join(os.homedir(), filePath.slice(2))
  }
  return filePath
}

export function resolveDataFilePath(configuredPath?: string | null): string {
  const trimmed = configuredPath?.trim()
  if (trimmed) {
    if (isMemoryPath(trimmed)) return trimmed
    return path.resolve(expandHome(trimmed))
  }
  const fromEnv = process.env.TODOLIST_DATA_FILE?.trim()
  if (fromEnv) {
    if (isMemoryPath(fromEnv)) return fromEnv
    return path.resolve(expandHome(fromEnv))
  }
  const xdg = process.env.XDG_DATA_HOME?.trim()
  const baseDir = xdg ? expandHome(xdg) : path.join(os.homedir(), '.local', 'share')
  return path.join(baseDir, 'todolist-planner', 'planner.json')
}

export function computeChecksum(data: PlannerData): string {
  return crypto.createHash('sha256').update(JSON.stringify(data), 'utf8').digest('hex')
}

function buildEnvelope(data: PlannerData, revision: number, updatedAt: string): PlannerEnvelope {
  return {
    schemaVersion: 1,
    revision,
    updatedAt,
    checksum: computeChecksum(data),
    data
  }
}

function storePaths(filePath: string) {
  const resolved = path.resolve(expandHome(filePath))
  const dir = path.dirname(resolved)
  return {
    dir,
    mainPath: resolved,
    lastGoodPath: path.join(dir, 'last-good.json'),
    lockPath: path.join(dir, '.planner.lock'),
    backupsDir: path.join(dir, 'backups'),
    snapshotsDir: path.join(dir, 'backups', 'snapshots'),
    corruptedDir: path.join(dir, 'corrupted')
  }
}

function timestampSlug(date = new Date()): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0')
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
    '-',
    pad(date.getMilliseconds(), 3)
  ].join('')
}

function parseEnvelopeText(
  raw: string
): { ok: true; envelope: PlannerEnvelope } | { ok: false; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return {
      ok: false,
      error: `JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '文件内容不是 JSON 对象' }
  }

  const obj = parsed as Record<string, unknown>
  if ('schemaVersion' in obj || 'data' in obj) {
    if (obj.schemaVersion !== 1) {
      return { ok: false, error: `不支持的存储结构版本: ${String(obj.schemaVersion)}` }
    }
    if (
      typeof obj.revision !== 'number' ||
      !Number.isInteger(obj.revision) ||
      obj.revision < 0
    ) {
      return { ok: false, error: 'revision 字段无效' }
    }
    if (typeof obj.updatedAt !== 'string') {
      return { ok: false, error: 'updatedAt 字段无效' }
    }
    const checked = validatePlannerData(obj.data)
    if (!checked.ok) return { ok: false, error: checked.error }
    const expectedChecksum = computeChecksum(checked.data)
    if (typeof obj.checksum !== 'string' || obj.checksum !== expectedChecksum) {
      return { ok: false, error: '数据校验和 (SHA-256) 不匹配，疑似损坏' }
    }
    return {
      ok: true,
      envelope: {
        schemaVersion: 1,
        revision: obj.revision,
        updatedAt: obj.updatedAt,
        checksum: expectedChecksum,
        data: checked.data
      }
    }
  }

  const rawChecked = validatePlannerData(obj)
  if (!rawChecked.ok) return { ok: false, error: rawChecked.error }
  return {
    ok: true,
    envelope: buildEnvelope(rawChecked.data, 1, new Date().toISOString())
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function withFileLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const { dir, lockPath } = storePaths(filePath)
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })

  const deadline = Date.now() + LOCK_TIMEOUT_MS
  while (true) {
    try {
      const fh = await fs.open(lockPath, 'wx', 0o600)
      try {
        await fh.writeFile(
          JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
          'utf8'
        )
      } finally {
        await fh.close()
      }
      break
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err

      try {
        const raw = await fs.readFile(lockPath, 'utf8')
        const info = JSON.parse(raw) as { pid?: number; createdAt?: number }
        const age = Date.now() - (typeof info.createdAt === 'number' ? info.createdAt : 0)
        const dead = typeof info.pid === 'number' ? !isPidAlive(info.pid) : true
        if ((dead && age > STALE_LOCK_DEAD_PID_MS) || age > STALE_LOCK_FORCE_MS) {
          await fs.unlink(lockPath).catch(() => {})
          continue
        }
      } catch {
        const stat = await fs.stat(lockPath).catch(() => null)
        if (stat && Date.now() - stat.mtimeMs > STALE_LOCK_DEAD_PID_MS) {
          await fs.unlink(lockPath).catch(() => {})
          continue
        }
      }

      if (Date.now() >= deadline) {
        const lockErr = new Error('数据文件正在被其他进程写入，获取文件锁超时')
        ;(lockErr as NodeJS.ErrnoException).code = 'LOCK_TIMEOUT'
        throw lockErr
      }
      await sleep(25 + Math.floor(Math.random() * 45))
    }
  }

  try {
    return await fn()
  } finally {
    await fs.unlink(lockPath).catch(() => {})
  }
}

async function atomicWriteText(targetPath: string, text: string): Promise<void> {
  const dir = path.dirname(targetPath)
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
  )
  const fh = await fs.open(tmpPath, 'w', 0o600)
  try {
    await fh.writeFile(text, 'utf8')
    await fh.sync()
  } catch (err) {
    await fh.close().catch(() => {})
    await fs.unlink(tmpPath).catch(() => {})
    throw err
  }
  await fh.close()
  try {
    await fs.rename(tmpPath, targetPath)
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {})
    throw err
  }
  try {
    const dirFh = await fs.open(dir, 'r')
    try {
      await dirFh.sync()
    } finally {
      await dirFh.close()
    }
  } catch {
    // Ignore filesystems that disallow directory fsync.
  }
}

async function atomicWriteJson(targetPath: string, value: unknown): Promise<void> {
  await atomicWriteText(targetPath, `${JSON.stringify(value, null, 2)}\n`)
}

async function readJsonFilesNewestFirst(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    return entries
      .filter((e) => e.isFile() && e.name.endsWith('.json'))
      .map((e) => e.name)
      .sort()
      .reverse()
  } catch {
    return []
  }
}

async function quarantineCorruptedFile(filePath: string, rawBytes: string): Promise<string> {
  const { corruptedDir } = storePaths(filePath)
  await fs.mkdir(corruptedDir, { recursive: true, mode: 0o700 })
  const existing = await readJsonFilesNewestFirst(corruptedDir)
  if (existing.length > 0) {
    const latestPath = path.join(corruptedDir, existing[0])
    const latestRaw = await fs.readFile(latestPath, 'utf8').catch(() => null)
    if (latestRaw === rawBytes) return latestPath
  }
  const dest = path.join(corruptedDir, `planner-${timestampSlug()}.corrupted.json`)
  await atomicWriteText(dest, rawBytes)
  return dest
}

async function tryRecoverFromBackups(
  filePath: string
): Promise<{ envelope: PlannerEnvelope; source: string } | null> {
  const { lastGoodPath, backupsDir, snapshotsDir } = storePaths(filePath)
  const candidates: Array<{ fullPath: string; label: string }> = [
    { fullPath: lastGoodPath, label: 'last-good.json' }
  ]
  for (const name of await readJsonFilesNewestFirst(backupsDir)) {
    candidates.push({ fullPath: path.join(backupsDir, name), label: `backups/${name}` })
  }
  for (const name of await readJsonFilesNewestFirst(snapshotsDir)) {
    candidates.push({
      fullPath: path.join(snapshotsDir, name),
      label: `backups/snapshots/${name}`
    })
  }
  for (const c of candidates) {
    const raw = await fs.readFile(c.fullPath, 'utf8').catch(() => null)
    if (raw === null) continue
    const parsed = parseEnvelopeText(raw)
    if (parsed.ok) return { envelope: parsed.envelope, source: c.label }
  }
  return null
}

async function countBackups(
  filePath: string
): Promise<{ backupCount: number; snapshotCount: number }> {
  const { backupsDir, snapshotsDir } = storePaths(filePath)
  const [rolling, snapshots] = await Promise.all([
    readJsonFilesNewestFirst(backupsDir),
    readJsonFilesNewestFirst(snapshotsDir)
  ])
  return { backupCount: rolling.length, snapshotCount: snapshots.length }
}

async function pruneRollingBackups(backupsDir: string): Promise<void> {
  const files = await readJsonFilesNewestFirst(backupsDir)
  if (files.length <= MAX_ROLLING_BACKUPS) return
  await Promise.all(
    files
      .slice(MAX_ROLLING_BACKUPS)
      .map((name) => fs.unlink(path.join(backupsDir, name)).catch(() => {}))
  )
}

async function readStoreUnlocked(
  filePath: string
): Promise<ReadStoreResult & { mainExisted: boolean; mainWasCorrupt: boolean }> {
  const { mainPath } = storePaths(filePath)
  const counts = await countBackups(filePath)

  let raw: string | null = null
  try {
    raw = await fs.readFile(mainPath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }

  if (raw === null) {
    const recovered = await tryRecoverFromBackups(filePath)
    if (recovered) {
      return {
        envelope: recovered.envelope,
        filePath: mainPath,
        ...counts,
        recoveredFromBackup: recovered.source,
        mainExisted: false,
        mainWasCorrupt: false
      }
    }
    const empty = createEmptyPlannerData()
    return {
      envelope: buildEnvelope(empty, 0, ''),
      filePath: mainPath,
      ...counts,
      mainExisted: false,
      mainWasCorrupt: false
    }
  }

  const parsed = parseEnvelopeText(raw)
  if (parsed.ok) {
    return {
      envelope: parsed.envelope,
      filePath: mainPath,
      ...counts,
      mainExisted: true,
      mainWasCorrupt: false
    }
  }

  const quarantinePath = await quarantineCorruptedFile(mainPath, raw).catch(() => undefined)
  const recovered = await tryRecoverFromBackups(filePath)
  if (recovered) {
    return {
      envelope: recovered.envelope,
      filePath: mainPath,
      ...counts,
      recoveredFromBackup: recovered.source,
      mainExisted: true,
      mainWasCorrupt: true
    }
  }

  throw new CorruptedStoreError(
    `主数据文件校验失败（${parsed.error}），且未找到可用备份。原文件已隔离${quarantinePath ? `至 ${quarantinePath}` : ''}，为保护个人数据已阻止覆盖写入。`,
    quarantinePath
  )
}

function sanitizeLabel(label: string): string {
  const clean = label.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  return clean || 'manual'
}

export async function statSignature(filePath: string): Promise<string> {
  if (isMemoryPath(filePath)) {
    const env = memoryStores.get(filePath)
    return `mem:${env?.revision ?? 0}`
  }
  const st = await fs.stat(filePath).catch(() => null)
  if (!st) return 'missing'
  return `${st.mtimeMs}:${st.size}`
}

export async function readPlannerStore(filePath: string): Promise<ReadStoreResult> {
  if (isMemoryPath(filePath)) {
    const env =
      memoryStores.get(filePath) ?? buildEnvelope(createEmptyPlannerData(), 0, '')
    return {
      envelope: env,
      filePath,
      backupCount: 0,
      snapshotCount: 0
    }
  }
  const res = await readStoreUnlocked(filePath)
  return {
    envelope: res.envelope,
    filePath: res.filePath,
    backupCount: res.backupCount,
    snapshotCount: res.snapshotCount,
    recoveredFromBackup: res.recoveredFromBackup
  }
}

export async function mutatePlannerStore(
  operation: PlannerOperation,
  filePath: string
): Promise<ReadStoreResult & { createdId?: string }> {
  if (isMemoryPath(filePath)) {
    const current =
      memoryStores.get(filePath) ?? buildEnvelope(createEmptyPlannerData(), 0, '')
    const { next, changed, createdId } = applyPlannerOperation(current.data, operation)
    const nextEnvelope = changed
      ? buildEnvelope(next, current.revision + 1, new Date().toISOString())
      : current
    if (changed) memoryStores.set(filePath, nextEnvelope)
    return {
      envelope: nextEnvelope,
      filePath,
      backupCount: 0,
      snapshotCount: 0,
      createdId
    }
  }

  return withFileLock(filePath, async () => {
    const paths = storePaths(filePath)
    const current = await readStoreUnlocked(filePath)
    const { next, changed, createdId } = applyPlannerOperation(
      current.envelope.data,
      operation
    )

    const shouldHealMain = !changed && current.recoveredFromBackup !== undefined
    if (!changed && !shouldHealMain) {
      return {
        envelope: current.envelope,
        filePath: current.filePath,
        backupCount: current.backupCount,
        snapshotCount: current.snapshotCount,
        recoveredFromBackup: current.recoveredFromBackup,
        createdId
      }
    }

    const validated = validatePlannerData(next)
    if (!validated.ok) {
      throw new Error(`写入前校验失败，已中止保存: ${validated.error}`)
    }

    const hadContent =
      current.envelope.data.lines.length > 0 || current.envelope.data.tasks.length > 0
    const ts = timestampSlug()

    if (current.mainExisted && !current.mainWasCorrupt) {
      const backupFile = path.join(
        paths.backupsDir,
        `planner-${ts}-rev${current.envelope.revision}.json`
      )
      await atomicWriteJson(backupFile, current.envelope)
      await pruneRollingBackups(paths.backupsDir)
    }

    if (hadContent && operation.op === 'clearAll') {
      const snapFile = path.join(
        paths.snapshotsDir,
        `planner-${ts}-rev${current.envelope.revision}-before-clear.json`
      )
      await atomicWriteJson(snapFile, current.envelope)
    } else if (hadContent && operation.op === 'importMerge') {
      const snapFile = path.join(
        paths.snapshotsDir,
        `planner-${ts}-rev${current.envelope.revision}-pre-import.json`
      )
      await atomicWriteJson(snapFile, current.envelope)
    }

    const nextEnvelope = changed
      ? buildEnvelope(validated.data, current.envelope.revision + 1, new Date().toISOString())
      : current.envelope

    await atomicWriteJson(paths.mainPath, nextEnvelope)
    await atomicWriteJson(paths.lastGoodPath, nextEnvelope)

    const counts = await countBackups(filePath)
    return {
      envelope: nextEnvelope,
      filePath: paths.mainPath,
      ...counts,
      createdId
    }
  })
}

export async function createManualSnapshot(
  label: string,
  filePath: string
): Promise<{
  snapshotPath: string
  snapshotName: string
  revision: number
  backupCount: number
  snapshotCount: number
}> {
  if (isMemoryPath(filePath)) {
    const env =
      memoryStores.get(filePath) ?? buildEnvelope(createEmptyPlannerData(), 0, '')
    return {
      snapshotPath: `${filePath}#snapshot`,
      snapshotName: `planner-memory-rev${env.revision}-${sanitizeLabel(label)}.json`,
      revision: env.revision,
      backupCount: 0,
      snapshotCount: 1
    }
  }

  return withFileLock(filePath, async () => {
    const paths = storePaths(filePath)
    const current = await readStoreUnlocked(filePath)
    const snapshotName = `planner-${timestampSlug()}-rev${current.envelope.revision}-${sanitizeLabel(label)}.json`
    const snapshotPath = path.join(paths.snapshotsDir, snapshotName)
    await atomicWriteJson(snapshotPath, current.envelope)
    const counts = await countBackups(filePath)
    return {
      snapshotPath,
      snapshotName,
      revision: current.envelope.revision,
      ...counts
    }
  })
}

const MAX_SHARED_DISPATCHES = 100

interface SharedDispatchesEnvelope {
  schemaVersion: 1
  revision: number
  updatedAt: string
  dispatches: Array<Record<string, unknown>>
  dismissedKeys: string[]
}

function sharedDispatchPaths(filePath: string) {
  const resolved = path.resolve(expandHome(filePath))
  const dir = path.dirname(resolved)
  return {
    dir,
    mainPath: path.join(dir, 'agent-dispatches.json'),
    lastGoodPath: path.join(dir, 'agent-dispatches.last-good.json'),
    lockPath: path.join(dir, '.agent-dispatches.lock')
  }
}

function normalizeSharedAgentState(raw: unknown): AgentLiveState {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  switch (val) {
    case 'working':
    case 'running':
      return 'working'
    case 'blocked':
    case 'permission':
      return 'blocked'
    case 'waiting':
    case 'idle':
      return 'waiting'
    case 'done':
    case 'completed':
      return 'done'
    case 'closed':
    case 'exited':
    case 'offline':
      return 'closed'
    default:
      return 'waiting'
  }
}

function parseSharedDispatchRecord(raw: unknown): DispatchRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const terminalId =
    (typeof r.handle === 'string' && r.handle.trim()) ||
    (typeof r.terminalId === 'string' && r.terminalId.trim()) ||
    ''
  const taskId = typeof r.taskId === 'string' ? r.taskId.trim() : ''
  const taskTitle = typeof r.taskTitle === 'string' ? r.taskTitle : ''
  const agent = typeof r.agent === 'string' ? r.agent.trim() : ''
  if (!terminalId || !taskId || !agent) return null

  const orcaSessionId = stripSessionPrefix(
    typeof r.orcaSessionId === 'string'
      ? r.orcaSessionId
      : terminalId.startsWith('orca_session_id:')
        ? terminalId
        : undefined
  )
  const workspaceId =
    (typeof r.worktreeId === 'string' && r.worktreeId.trim()) ||
    (typeof r.workspaceId === 'string' && r.workspaceId.trim()) ||
    (typeof r.projectPath === 'string' && r.projectPath.trim()) ||
    terminalId
  const workspaceName =
    (typeof r.workspaceName === 'string' && r.workspaceName.trim()) ||
    (typeof r.projectPath === 'string' && r.projectPath.trim()
      ? path.basename(r.projectPath.trim()) || r.projectPath.trim()
      : 'Orca')
  const launchedAt =
    typeof r.launchedAt === 'number' && Number.isFinite(r.launchedAt)
      ? r.launchedAt
      : Date.now()
  const updatedAt =
    typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt)
      ? r.updatedAt
      : launchedAt
  const agentState = normalizeSharedAgentState(r.state ?? r.agentState)
  const surface =
    r.surface === 'chat' || r.surface === 'terminal'
      ? r.surface
      : terminalId.startsWith('orca_session_id:')
        ? 'chat'
        : undefined

  return {
    terminalId,
    ...(orcaSessionId ? { orcaSessionId } : {}),
    ...(typeof r.paneKey === 'string' && r.paneKey.trim()
      ? { paneKey: r.paneKey.trim() }
      : {}),
    taskId,
    taskTitle,
    ...(typeof r.subId === 'string' && r.subId.trim() ? { subId: r.subId.trim() } : {}),
    ...(typeof r.subtaskTitle === 'string' && r.subtaskTitle
      ? { subtaskTitle: r.subtaskTitle }
      : {}),
    workspaceId,
    workspaceName,
    ...(typeof r.projectPath === 'string' && r.projectPath.trim()
      ? { projectPath: r.projectPath.trim() }
      : {}),
    ...(typeof r.branch === 'string' && r.branch.trim() ? { branch: r.branch.trim() } : {}),
    ...(typeof r.createdBranch === 'boolean' ? { createdBranch: r.createdBranch } : {}),
    agent,
    ...(typeof r.effort === 'string' && r.effort.trim() ? { effort: r.effort.trim() } : {}),
    ...(typeof r.model === 'string' && r.model.trim() ? { model: r.model.trim() } : {}),
    ...(surface ? { surface } : {}),
    agentState,
    ...(typeof r.outcome === 'string' && r.outcome.trim() ? { outcome: r.outcome.trim() } : {}),
    ...(typeof r.statusMessage === 'string' && r.statusMessage.trim()
      ? { statusMessage: r.statusMessage.trim() }
      : {}),
    ...(typeof r.toolName === 'string' && r.toolName.trim()
      ? { toolName: r.toolName.trim() }
      : {}),
    isLive: typeof r.isLive === 'boolean' ? r.isLive : agentState !== 'closed',
    source: r.source === 'discovered' ? 'discovered' : 'dispatch',
    launchedAt,
    updatedAt
  }
}

function serializeSharedDispatch(d: DispatchRecord): Record<string, unknown> {
  const orcaSessionId = stripSessionPrefix(
    d.orcaSessionId ??
      (d.terminalId.startsWith('orca_session_id:') ? d.terminalId : undefined)
  )
  return {
    id: d.terminalId,
    handle: d.terminalId,
    ...(orcaSessionId ? { orcaSessionId } : {}),
    ...(d.paneKey ? { paneKey: d.paneKey } : {}),
    taskId: d.taskId,
    taskTitle: d.taskTitle,
    ...(d.subId !== undefined ? { subId: d.subId } : {}),
    ...(d.subtaskTitle !== undefined ? { subtaskTitle: d.subtaskTitle } : {}),
    ...(d.workspaceId ? { worktreeId: d.workspaceId } : {}),
    workspaceName: d.workspaceName,
    ...(d.projectPath !== undefined ? { projectPath: d.projectPath } : {}),
    ...(d.branch !== undefined ? { branch: d.branch } : {}),
    ...(d.createdBranch !== undefined ? { createdBranch: d.createdBranch } : {}),
    agent: d.agent,
    ...(d.model !== undefined ? { model: d.model } : {}),
    ...(d.effort !== undefined ? { effort: d.effort } : {}),
    ...(d.surface !== undefined ? { surface: d.surface } : {}),
    state: d.agentState,
    ...(d.outcome !== undefined ? { outcome: d.outcome } : {}),
    ...(d.statusMessage !== undefined ? { statusMessage: d.statusMessage } : {}),
    ...(d.toolName !== undefined ? { toolName: d.toolName } : {}),
    isLive: d.isLive ?? d.agentState !== 'closed',
    source: d.source ?? 'dispatch',
    launchedAt: d.launchedAt,
    updatedAt: d.updatedAt
  }
}

function parseSharedDispatchesEnvelope(raw: string): SharedDispatchesEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const obj = parsed as Record<string, unknown>
    if (obj.schemaVersion !== 1 || !Array.isArray(obj.dispatches)) return null
    const revision =
      typeof obj.revision === 'number' && Number.isInteger(obj.revision) && obj.revision >= 0
        ? obj.revision
        : 0
    const dismissedKeys = Array.isArray(obj.dismissedKeys)
      ? obj.dismissedKeys.filter(
          (k): k is string => typeof k === 'string' && k.trim().length > 0
        )
      : []
    return {
      schemaVersion: 1,
      revision,
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
      dispatches: obj.dispatches.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === 'object' && !Array.isArray(item)
      ),
      dismissedKeys
    }
  } catch {
    return null
  }
}

async function readSharedDispatchesRaw(filePath: string): Promise<SharedDispatchesEnvelope> {
  const { mainPath, lastGoodPath } = sharedDispatchPaths(filePath)
  for (const candidate of [mainPath, lastGoodPath]) {
    const raw = await fs.readFile(candidate, 'utf8').catch(() => null)
    if (raw === null) continue
    const parsed = parseSharedDispatchesEnvelope(raw)
    if (parsed) return parsed
  }
  return { schemaVersion: 1, revision: 0, updatedAt: '', dispatches: [], dismissedKeys: [] }
}

async function withSharedDispatchLock<T>(
  filePath: string,
  fn: () => Promise<T>
): Promise<T> {
  const { dir, lockPath } = sharedDispatchPaths(filePath)
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  while (true) {
    try {
      const fh = await fs.open(lockPath, 'wx', 0o600)
      try {
        await fh.writeFile(
          JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
          'utf8'
        )
      } finally {
        await fh.close()
      }
      break
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      try {
        const raw = await fs.readFile(lockPath, 'utf8')
        const info = JSON.parse(raw) as { pid?: number; createdAt?: number }
        const age = Date.now() - (typeof info.createdAt === 'number' ? info.createdAt : 0)
        const dead = typeof info.pid === 'number' ? !isPidAlive(info.pid) : true
        if ((dead && age > STALE_LOCK_DEAD_PID_MS) || age > STALE_LOCK_FORCE_MS) {
          await fs.unlink(lockPath).catch(() => {})
          continue
        }
      } catch {
        const st = await fs.stat(lockPath).catch(() => null)
        if (st && Date.now() - st.mtimeMs > STALE_LOCK_DEAD_PID_MS) {
          await fs.unlink(lockPath).catch(() => {})
          continue
        }
      }
      if (Date.now() >= deadline) {
        throw new Error('关联 Agent 状态文件锁超时')
      }
      await sleep(20 + Math.floor(Math.random() * 35))
    }
  }
  try {
    return await fn()
  } finally {
    await fs.unlink(lockPath).catch(() => {})
  }
}

export async function statDispatchesSignature(filePath: string): Promise<string> {
  if (isMemoryPath(filePath)) return 'mem:dispatches'
  const { mainPath } = sharedDispatchPaths(filePath)
  const st = await fs.stat(mainPath).catch(() => null)
  if (!st) return 'missing'
  return `${st.mtimeMs}:${st.size}`
}

export async function readSharedDispatches(filePath: string): Promise<DispatchRecord[]> {
  if (isMemoryPath(filePath)) return []
  const env = await readSharedDispatchesRaw(filePath)
  const out: DispatchRecord[] = []
  for (const item of env.dispatches) {
    const parsed = parseSharedDispatchRecord(item)
    if (parsed) out.push(parsed)
  }
  return out.slice(0, MAX_SHARED_DISPATCHES)
}

export async function writeSharedDispatches(
  records: DispatchRecord[],
  filePath: string
): Promise<void> {
  if (isMemoryPath(filePath)) return
  await withSharedDispatchLock(filePath, async () => {
    const paths = sharedDispatchPaths(filePath)
    const current = await readSharedDispatchesRaw(filePath)
    const activeKeys = new Set<string>()
    for (const d of records) {
      activeKeys.add(d.terminalId)
      if (d.orcaSessionId) {
        activeKeys.add(d.orcaSessionId)
        activeKeys.add(`orca_session_id:${d.orcaSessionId}`)
      }
      if (d.paneKey) activeKeys.add(d.paneKey)
    }
    const nextEnvelope: SharedDispatchesEnvelope = {
      schemaVersion: 1,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
      dispatches: records.slice(0, MAX_SHARED_DISPATCHES).map(serializeSharedDispatch),
      dismissedKeys: current.dismissedKeys.filter((k) => !activeKeys.has(k))
    }
    await atomicWriteJson(paths.mainPath, nextEnvelope)
    await atomicWriteJson(paths.lastGoodPath, nextEnvelope)
  })
}
