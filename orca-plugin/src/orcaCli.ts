import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  buildOrcaRenameArgs,
  extractOrcaSessionId,
  stripSessionPrefix,
  type AgentOption,
  type EffortLevel,
  type LaunchSurface,
  type ModelFamilyOption
} from './model'

const execFileAsync = promisify(execFile)

export interface CliRunResult {
  stdout: string
  stderr: string
}

export type CliRunner = (
  command: string,
  args: string[],
  timeoutMs?: number
) => Promise<CliRunResult>

const defaultCliRunner: CliRunner = async (command, args, timeoutMs = 20_000) => {
  const { stdout, stderr } = await execFileAsync(command, args, {
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    env: process.env
  })
  return { stdout, stderr }
}

let activeCliRunner: CliRunner = defaultCliRunner

export function setCliRunnerForTests(runner: CliRunner | null): void {
  activeCliRunner = runner ?? defaultCliRunner
}

const EFFORT_SORT_ORDER: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max']

let cachedOrcaBin: string | null = null
let cachedAgyCatalog: { at: number; families: ModelFamilyOption[] } | null = null

export async function resolveOrcaBin(): Promise<string> {
  if (cachedOrcaBin) return cachedOrcaBin
  const candidates = [
    process.env.ORCA_CLI_PATH?.trim(),
    path.join(os.homedir(), '.config', 'orca', 'linux-orca-cli-shim', 'orca'),
    '/usr/local/bin/orca',
    '/usr/bin/orca'
  ].filter((v): v is string => !!v)

  for (const candidate of candidates) {
    try {
      await fs.access(candidate)
      cachedOrcaBin = candidate
      return candidate
    } catch {
      // Try next candidate.
    }
  }
  return 'orca'
}

async function resolveAgyBin(): Promise<string> {
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'agy'),
    '/usr/local/bin/agy',
    '/usr/bin/agy'
  ]
  for (const candidate of candidates) {
    try {
      await fs.access(candidate)
      return candidate
    } catch {
      // Try next.
    }
  }
  return 'agy'
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>
      } catch {
        return null
      }
    }
    return null
  }
}

export async function runOrcaJson(
  args: string[],
  timeoutMs = 20_000
): Promise<Record<string, unknown>> {
  const bin = await resolveOrcaBin()
  let stdout = ''
  let stderr = ''
  try {
    const out = await activeCliRunner(bin, [...args, '--json'], timeoutMs)
    stdout = out.stdout
    stderr = out.stderr
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string }
    const parsedErr = parseJsonSafe(e.stdout ?? '') ?? parseJsonSafe(e.stderr ?? '')
    const apiErr = parsedErr?.error as
      | { message?: string; code?: string; data?: { nextSteps?: string[] } }
      | undefined
    if (apiErr?.message) {
      const detail =
        apiErr.message === apiErr.code && apiErr.data?.nextSteps?.[0]
          ? `${apiErr.message}: ${apiErr.data.nextSteps[0]}`
          : apiErr.message
      throw new Error(detail)
    }
    throw new Error(e.stderr?.trim() || e.message || '调用 orca CLI 失败')
  }

  const parsed = parseJsonSafe(stdout)
  if (!parsed) {
    throw new Error(stderr.trim() || 'orca CLI 未返回有效 JSON')
  }
  if (parsed.ok === false) {
    const errObj = parsed.error as { message?: string; code?: string } | undefined
    throw new Error(errObj?.message || errObj?.code || 'orca CLI 执行失败')
  }
  return parsed
}

export const FALLBACK_AGENTS: AgentOption[] = [
  { id: 'codex', name: 'Codex', installed: false, isDefault: false, supportsModelSelection: true },
  { id: 'claude', name: 'Claude', installed: false, isDefault: false, supportsModelSelection: true },
  {
    id: 'claude-agent-teams',
    name: 'Claude Teams',
    installed: false,
    isDefault: false,
    supportsModelSelection: true
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    installed: false,
    isDefault: false,
    supportsModelSelection: true
  }
]

export const DEFAULT_MODEL_CATALOG: Record<string, ModelFamilyOption[]> = {
  codex: [
    {
      id: 'gpt-6.1-sol',
      label: 'GPT-6.1-Sol',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'high'
    },
    {
      id: 'gpt-5.4',
      label: 'GPT-5.4',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'high'
    },
    { id: 'o3', label: 'o3', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' }
  ],
  claude: [
    {
      id: 'sonnet',
      label: 'Claude Sonnet',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high'
    },
    {
      id: 'opus',
      label: 'Claude Opus',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high'
    },
    {
      id: 'fable',
      label: 'Claude Fable',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high'
    }
  ],
  'claude-agent-teams': [
    {
      id: 'sonnet',
      label: 'Claude Sonnet',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high'
    },
    {
      id: 'opus',
      label: 'Claude Opus',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high'
    },
    {
      id: 'fable',
      label: 'Claude Fable',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high'
    }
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
    },
    {
      id: 'gemini-4-carbon',
      label: 'Gemini 4 Carbon',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
      effortModelIds: {
        low: 'gemini-4-carbon-low',
        medium: 'gemini-4-carbon-medium',
        high: 'gemini-4-carbon-high'
      }
    },
    {
      id: 'gemini-4-hydrogen',
      label: 'Gemini 4 Hydrogen',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'high',
      effortModelIds: {
        low: 'gemini-4-hydrogen-low',
        medium: 'gemini-4-hydrogen-medium',
        high: 'gemini-4-hydrogen-high',
        xhigh: 'gemini-4-hydrogen-xhigh'
      }
    },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: [] },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', efforts: [] },
    { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)', efforts: [] },
    {
      id: 'claude-opus-5-5',
      label: 'Claude Opus 5.5',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
      effortModelIds: {
        low: 'claude-opus-5-5-low',
        medium: 'claude-opus-5-5-medium',
        high: 'claude-opus-5-5-high'
      }
    },
    {
      id: 'claude-sonnet-5-5',
      label: 'Claude Sonnet 5.5',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
      effortModelIds: {
        low: 'claude-sonnet-5-5-low',
        medium: 'claude-sonnet-5-5-medium',
        high: 'claude-sonnet-5-5-high'
      }
    }
  ],
  gemini: []
}

export async function listInstalledAgents(): Promise<AgentOption[]> {
  try {
    const parsed = await runOrcaJson(['agent', 'installed'], 8_000)
    const result = parsed.result as
      | { agents?: Array<{ id?: string; name?: string; default?: boolean }> }
      | undefined
    const installed: AgentOption[] = []
    for (const item of result?.agents ?? []) {
      if (typeof item.id === 'string' && item.id.trim()) {
        const id = item.id.trim()
        installed.push({
          id,
          name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id,
          installed: true,
          isDefault: item.default === true,
          supportsModelSelection: id !== 'gemini'
        })
      }
    }
    if (installed.length > 0) return installed
  } catch {
    // Fallback to static list when CLI is unreachable.
  }
  return FALLBACK_AGENTS
}

export function parseAgyModelsOutput(stdout: string): ModelFamilyOption[] {
  const familyOrder: string[] = []
  const byFamily = new Map<string, ModelFamilyOption>()

  const lines = stdout
    .split(/\r?\n/)
    .map((line) => {
      const lastCr = line.lastIndexOf('\r')
      return (lastCr >= 0 ? line.slice(lastCr + 1) : line).trim()
    })
    .filter((line) => line && !line.includes('Fetching available models'))

  for (const line of lines) {
    const match = /^([a-z0-9._-]+)\s+(.+)$/i.exec(line)
    if (!match) continue
    const rawId = match[1].trim()
    const rawLabel = match[2].trim()

    const suffixMatch = /-(low|medium|high|xhigh)$/i.exec(rawId)
    const labelEffortMatch = /\s*\((Low|Medium|High|XHigh)\)$/i.exec(rawLabel)

    if (suffixMatch && labelEffortMatch) {
      const effort = suffixMatch[1].toLowerCase() as EffortLevel
      const familyId = rawId.slice(0, -suffixMatch[0].length)
      const familyLabel = rawLabel.slice(0, -labelEffortMatch[0].length).trim()

      let entry = byFamily.get(familyId)
      if (!entry) {
        entry = { id: familyId, label: familyLabel, efforts: [], effortModelIds: {} }
        byFamily.set(familyId, entry)
        familyOrder.push(familyId)
      }
      if (!entry.efforts.includes(effort)) entry.efforts.push(effort)
      entry.effortModelIds = { ...(entry.effortModelIds ?? {}), [effort]: rawId }
    } else if (!byFamily.has(rawId)) {
      byFamily.set(rawId, { id: rawId, label: rawLabel, efforts: [] })
      familyOrder.push(rawId)
    }
  }

  return familyOrder.map((id) => {
    const item = byFamily.get(id)!
    if (item.efforts.length > 0) {
      item.efforts.sort(
        (a, b) => EFFORT_SORT_ORDER.indexOf(a) - EFFORT_SORT_ORDER.indexOf(b)
      )
      item.defaultEffort = item.efforts.includes('high')
        ? 'high'
        : item.efforts[item.efforts.length - 1]
    }
    return item
  })
}

export async function listModelCatalog(): Promise<Record<string, ModelFamilyOption[]>> {
  const catalog: Record<string, ModelFamilyOption[]> = { ...DEFAULT_MODEL_CATALOG }
  const now = Date.now()
  if (cachedAgyCatalog && now - cachedAgyCatalog.at < 5 * 60_000) {
    if (cachedAgyCatalog.families.length > 0) {
      catalog.antigravity = cachedAgyCatalog.families
    }
    return catalog
  }

  try {
    const bin = await resolveAgyBin()
    const out = await activeCliRunner(bin, ['models'], 8_000)
    const parsed = parseAgyModelsOutput(out.stdout)
    if (parsed.length > 0) {
      cachedAgyCatalog = { at: now, families: parsed }
      catalog.antigravity = parsed
    }
  } catch {
    // Fallback to DEFAULT_MODEL_CATALOG.antigravity.
  }
  return catalog
}

export function resolveCliModelAndEffort(
  agent: string,
  catalog: Record<string, ModelFamilyOption[]>,
  rawModel?: string,
  rawEffort?: '' | EffortLevel
): {
  cliModel?: string
  cliEffort?: EffortLevel
  displayModel?: string
  displayEffort?: EffortLevel
} {
  if (agent === 'gemini') return {}
  const modelInput = rawModel?.trim() || ''
  const effortInput = rawEffort?.trim() ? (rawEffort.trim() as EffortLevel) : undefined
  const families = catalog[agent] ?? []
  const matchedFamily = families.find(
    (f) =>
      f.id === modelInput || Object.values(f.effortModelIds ?? {}).includes(modelInput)
  )

  // Antigravity encodes effort inside the variant model id and refuses --effort xhigh.
  if (matchedFamily?.effortModelIds) {
    const validEffort =
      effortInput && matchedFamily.efforts.includes(effortInput)
        ? effortInput
        : matchedFamily.defaultEffort
    const variantId =
      (validEffort && matchedFamily.effortModelIds[validEffort]) ||
      (Object.values(matchedFamily.effortModelIds).includes(modelInput)
        ? modelInput
        : Object.values(matchedFamily.effortModelIds)[0])
    return {
      cliModel: variantId,
      cliEffort: undefined,
      displayModel: matchedFamily.label,
      displayEffort: validEffort
    }
  }

  if (matchedFamily && matchedFamily.efforts.length === 0) {
    return {
      cliModel: matchedFamily.id,
      cliEffort: undefined,
      displayModel: matchedFamily.label,
      displayEffort: undefined
    }
  }

  if (effortInput && !modelInput) {
    throw new Error('Orca 指定思考强度（Effort）时需要同时选择模型。')
  }

  const clampedEffort =
    effortInput && matchedFamily && matchedFamily.efforts.length > 0
      ? matchedFamily.efforts.includes(effortInput)
        ? effortInput
        : matchedFamily.efforts[matchedFamily.efforts.length - 1]
      : effortInput

  return {
    cliModel: modelInput || undefined,
    cliEffort: clampedEffort,
    displayModel: matchedFamily?.label || modelInput || undefined,
    displayEffort: clampedEffort
  }
}

export async function ensureProjectRegisteredInOrca(
  rawPath: string,
  knownPaths: Set<string>,
  isGitHint?: boolean
): Promise<{ absPath: string; selector: string; autoAdded: boolean; kind: 'git' | 'folder' }> {
  const expanded = rawPath.startsWith('~/')
    ? path.join(os.homedir(), rawPath.slice(2))
    : rawPath === '~'
      ? os.homedir()
      : rawPath
  const absPath = path.resolve(expanded)

  let st
  try {
    st = await fs.stat(absPath)
  } catch {
    throw new Error(`项目地址不存在：${absPath}`)
  }
  if (!st.isDirectory()) {
    throw new Error(`项目地址必须是文件夹：${absPath}`)
  }

  let kind: 'git' | 'folder' = isGitHint ? 'git' : 'folder'
  if (isGitHint === undefined) {
    try {
      await fs.access(path.join(absPath, '.git'))
      kind = 'git'
    } catch {
      kind = 'folder'
    }
  }

  if (knownPaths.has(absPath)) {
    return { absPath, selector: `path:${absPath}`, autoAdded: false, kind }
  }

  await runOrcaJson(['repo', 'add', '--path', absPath, '--kind', kind], 15_000)
  return { absPath, selector: `path:${absPath}`, autoAdded: true, kind }
}

export function validateNewBranchName(raw: string): string | null {
  const name = raw.trim()
  if (!name) return null
  if (
    /[\s~^:?*[\]\\]/.test(name) ||
    /[\u0000-\u001f\u007f]/.test(name) ||
    name.includes('..') ||
    name.includes('//') ||
    name.includes('@{') ||
    name.startsWith('-') ||
    name.startsWith('/') ||
    name.startsWith('.') ||
    name.endsWith('/') ||
    name.endsWith('.') ||
    name.endsWith('.lock') ||
    name === '@'
  ) {
    return '新分支名格式不合法：不能包含空格、..、// 或特殊符号（~ ^ : ? * [ \\），且不能以 - / . 开头或结尾。'
  }
  return null
}

export interface CliLaunchInput {
  worktreeSelector: string
  agent: string
  prompt: string
  model?: string
  effort?: EffortLevel | ''
  surface?: LaunchSurface
  focus?: boolean
}

export interface CliLaunchOutput {
  handle: string
  orcaSessionId?: string
  surface?: LaunchSurface
  outcomeKind?: string
  worktreeId?: string
  worktreePath?: string
  worktreeName?: string
  branch?: string
}

export async function launchAgentViaCli(input: CliLaunchInput): Promise<CliLaunchOutput> {
  const buildArgs = (surface?: LaunchSurface) => {
    const args = [
      'agent',
      'launch',
      '--agent',
      input.agent,
      '--worktree',
      input.worktreeSelector,
      '--prompt',
      input.prompt
    ]
    const model = input.model?.trim()
    const effort = input.effort?.trim()
    if (effort && !model) {
      throw new Error('Orca 指定 Effort 时需要同时指定模型（Model）。')
    }
    if (model) args.push('--model', model)
    if (effort) args.push('--effort', effort)
    if (surface) args.push('--surface', surface)
    if (input.focus) args.push('--focus')
    return args
  }

  let parsed: Record<string, unknown>
  let resolvedSurface: LaunchSurface | undefined = input.surface
  try {
    parsed = await runOrcaJson(buildArgs(input.surface), 25_000)
  } catch (err) {
    if (
      input.surface === 'chat' &&
      err instanceof Error &&
      /chat|surface|unsupported/i.test(err.message)
    ) {
      resolvedSurface = 'terminal'
      parsed = await runOrcaJson(buildArgs('terminal'), 25_000)
    } else {
      throw err
    }
  }

  const result = (parsed.result ?? {}) as Record<string, unknown>
  const launch = (result.launch ?? result) as Record<string, unknown>
  const outcome = (launch.outcome ?? result.outcome) as
    | { kind?: string; handle?: string; sessionId?: string }
    | undefined

  const rawHandle =
    (typeof outcome?.handle === 'string' && outcome.handle.trim()) ||
    (typeof result.terminalId === 'string' && result.terminalId.trim()) ||
    (typeof result.agentTerminalHandle === 'string' && result.agentTerminalHandle.trim()) ||
    (typeof result.orcaSessionId === 'string' && result.orcaSessionId.trim()) ||
    (typeof launch.orcaSessionId === 'string' && launch.orcaSessionId.trim()) ||
    (typeof result.sessionId === 'string' && result.sessionId.trim()) ||
    (typeof launch.sessionId === 'string' && launch.sessionId.trim()) ||
    (typeof outcome?.sessionId === 'string' && outcome.sessionId.trim()) ||
    ''
  const handle = rawHandle || `cli-${Date.now()}`
  const outcomeKind = typeof outcome?.kind === 'string' ? outcome.kind : undefined
  const outcomeKindLower = outcomeKind?.toLowerCase() ?? ''
  const inferredSurface: LaunchSurface =
    outcomeKindLower.includes('chat') ||
    outcomeKindLower.includes('structured') ||
    handle.startsWith('orca_session_id:') ||
    handle.startsWith('structured-agent-session-')
      ? 'chat'
      : outcomeKindLower.includes('terminal') || handle.startsWith('term_')
        ? 'terminal'
        : (resolvedSurface ?? 'terminal')
  const orcaSessionId =
    stripSessionPrefix(
      (typeof result.orcaSessionId === 'string' && result.orcaSessionId) ||
        (typeof launch.orcaSessionId === 'string' && launch.orcaSessionId) ||
        (typeof result.sessionId === 'string' && result.sessionId) ||
        (typeof launch.sessionId === 'string' && launch.sessionId) ||
        (typeof outcome?.sessionId === 'string' && outcome.sessionId) ||
        undefined
    ) ??
    extractOrcaSessionId(handle) ??
    (inferredSurface === 'chat' && rawHandle && !rawHandle.startsWith('term_')
      ? stripSessionPrefix(rawHandle)
      : undefined)

  return {
    handle,
    ...(orcaSessionId ? { orcaSessionId } : {}),
    surface: inferredSurface,
    outcomeKind
  }
}

export async function listGitBranches(
  dirPath: string
): Promise<{ isGit: boolean; currentBranch: string | null; branches: string[] }> {
  const expanded = dirPath.startsWith('~/')
    ? path.join(os.homedir(), dirPath.slice(2))
    : dirPath === '~'
      ? os.homedir()
      : dirPath
  const absPath = path.resolve(expanded)
  try {
    const st = await fs.stat(absPath)
    if (!st.isDirectory()) return { isGit: false, currentBranch: null, branches: [] }
  } catch {
    return { isGit: false, currentBranch: null, branches: [] }
  }

  try {
    const out = await activeCliRunner(
      'git',
      ['-C', absPath, 'branch', '--format=%(HEAD)\t%(refname:short)'],
      3_000
    )
    let currentBranch: string | null = null
    const branches: string[] = []
    for (const line of out.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue
      const [headMark, rawName] = line.split('\t')
      const name = (rawName ?? '').trim()
      if (!name || name.startsWith('(HEAD')) continue
      branches.push(name)
      if (headMark?.trim() === '*') currentBranch = name
    }
    return { isGit: true, currentBranch, branches }
  } catch {
    return { isGit: false, currentBranch: null, branches: [] }
  }
}

export interface CliWorktreeLaunchInput {
  repoSelector: string
  name: string
  baseBranch?: string
  newBranch?: string
  agent: string
  prompt: string
  model?: string
  effort?: EffortLevel | ''
  surface?: LaunchSurface
  focus?: boolean
}

export async function createWorktreeAndLaunchViaCli(
  input: CliWorktreeLaunchInput
): Promise<CliLaunchOutput> {
  const buildArgs = (surface?: LaunchSurface) => {
    const args = [
      'worktree',
      'create',
      '--repo',
      input.repoSelector,
      '--name',
      input.name
    ]
    const baseBranch = input.baseBranch?.trim()
    const newBranch = input.newBranch?.trim()
    if (baseBranch) args.push('--base-branch', baseBranch)
    if (newBranch) args.push('--branch', newBranch)
    args.push('--no-parent', '--agent', input.agent, '--prompt', input.prompt)
    const model = input.model?.trim()
    const effort = input.effort?.trim()
    if (effort && !model) {
      throw new Error('Orca 指定 Effort 时需要同时指定模型（Model）。')
    }
    if (model) args.push('--model', model)
    if (effort) args.push('--effort', effort)
    if (surface) args.push('--surface', surface)
    if (input.focus) args.push('--activate')
    return args
  }

  let parsed: Record<string, unknown>
  let resolvedSurface: LaunchSurface | undefined = input.surface
  try {
    parsed = await runOrcaJson(buildArgs(input.surface), 60_000)
  } catch (err) {
    if (
      input.surface === 'chat' &&
      err instanceof Error &&
      /chat|surface|unsupported/i.test(err.message)
    ) {
      resolvedSurface = 'terminal'
      parsed = await runOrcaJson(buildArgs('terminal'), 60_000)
    } else {
      throw err
    }
  }

  const result = (parsed.result ?? {}) as Record<string, unknown>
  const createdWt = result.worktree as
    | {
        id?: string
        path?: string
        displayName?: string
        branch?: string | null
      }
    | undefined
  const launch = (result.launch ?? result) as Record<string, unknown>
  const outcome = (launch.outcome ?? result.outcome) as
    | { kind?: string; handle?: string; sessionId?: string }
    | undefined

  const rawHandle =
    (typeof outcome?.handle === 'string' && outcome.handle.trim()) ||
    (typeof result.agentTerminalHandle === 'string' && result.agentTerminalHandle.trim()) ||
    (typeof result.terminalId === 'string' && result.terminalId.trim()) ||
    (typeof result.orcaSessionId === 'string' && result.orcaSessionId.trim()) ||
    (typeof launch.orcaSessionId === 'string' && launch.orcaSessionId.trim()) ||
    (typeof result.sessionId === 'string' && result.sessionId.trim()) ||
    (typeof launch.sessionId === 'string' && launch.sessionId.trim()) ||
    (typeof outcome?.sessionId === 'string' && outcome.sessionId.trim()) ||
    ''
  const handle = rawHandle || `cli-wt-${Date.now()}`

  const outcomeKind = typeof outcome?.kind === 'string' ? outcome.kind : undefined
  const outcomeKindLower = outcomeKind?.toLowerCase() ?? ''
  const inferredSurface: LaunchSurface =
    outcomeKindLower.includes('chat') ||
    outcomeKindLower.includes('structured') ||
    handle.startsWith('orca_session_id:') ||
    handle.startsWith('structured-agent-session-')
      ? 'chat'
      : outcomeKindLower.includes('terminal') || handle.startsWith('term_')
        ? 'terminal'
        : (resolvedSurface ?? 'terminal')
  const orcaSessionId =
    stripSessionPrefix(
      (typeof result.orcaSessionId === 'string' && result.orcaSessionId) ||
        (typeof launch.orcaSessionId === 'string' && launch.orcaSessionId) ||
        (typeof result.sessionId === 'string' && result.sessionId) ||
        (typeof launch.sessionId === 'string' && launch.sessionId) ||
        (typeof outcome?.sessionId === 'string' && outcome.sessionId) ||
        undefined
    ) ??
    extractOrcaSessionId(handle) ??
    (inferredSurface === 'chat' && rawHandle && !rawHandle.startsWith('term_')
      ? stripSessionPrefix(rawHandle)
      : undefined)

  const rawCreatedBranch =
    typeof createdWt?.branch === 'string'
      ? createdWt.branch.trim().replace(/^refs\/heads\//, '')
      : ''

  return {
    handle,
    ...(orcaSessionId ? { orcaSessionId } : {}),
    surface: inferredSurface,
    outcomeKind,
    worktreeId:
      typeof createdWt?.id === 'string' && createdWt.id.trim()
        ? createdWt.id.trim()
        : undefined,
    worktreePath:
      typeof createdWt?.path === 'string' && createdWt.path.trim()
        ? createdWt.path.trim()
        : undefined,
    worktreeName:
      typeof createdWt?.displayName === 'string' && createdWt.displayName.trim()
        ? createdWt.displayName.trim()
        : undefined,
    branch: rawCreatedBranch || input.newBranch?.trim() || undefined
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function setAgentTitleViaCli(input: {
  handle?: string | null
  orcaSessionId?: string | null
  surface?: LaunchSurface
  title: string
}): Promise<boolean> {
  const command = buildOrcaRenameArgs(input)
  if (!command) return false

  const retryDelays = command.kind === 'chat' ? [0, 350, 700] : [0, 300]
  for (const delay of retryDelays) {
    if (delay > 0) await sleep(delay)
    try {
      await runOrcaJson(command.args, 8_000)
      return true
    } catch {
      // Retry briefly in case the newly launched tab/session is still initializing.
    }
  }
  return false
}

export async function focusAgentViaCli(input: {
  handle?: string
  worktreeId?: string
  projectPath?: string
}): Promise<{ ok: true; method: 'terminal' | 'worktree' }> {
  const handle = input.handle?.trim() ?? ''
  if (handle.startsWith('term_')) {
    try {
      await runOrcaJson(['terminal', 'switch', '--terminal', handle], 8_000)
      return { ok: true, method: 'terminal' }
    } catch {
      // Fall through to worktree activate.
    }
  }

  const selectors: string[] = []
  const wtId = input.worktreeId?.trim() ?? ''
  if (wtId) {
    const formatted =
      wtId.startsWith('identity:') ||
      wtId.startsWith('folder:') ||
      wtId.startsWith('id:') ||
      wtId.startsWith('path:')
        ? wtId
        : wtId.includes('::')
          ? `id:${wtId}`
          : wtId
    selectors.push(formatted)
  }
  const projPath = input.projectPath?.trim() ?? ''
  if (projPath) {
    const expanded = projPath.startsWith('~/')
      ? path.join(os.homedir(), projPath.slice(2))
      : projPath === '~'
        ? os.homedir()
        : projPath
    const pathSel = `path:${path.resolve(expanded)}`
    if (!selectors.includes(pathSel)) selectors.push(pathSel)
  }

  let lastErr: Error | null = null
  for (const selector of selectors) {
    try {
      await runOrcaJson(['worktree', 'activate', '--worktree', selector], 10_000)
      return { ok: true, method: 'worktree' }
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err))
    }
  }
  if (lastErr && /folder/i.test(lastErr.message)) {
    throw new Error('普通文件夹工作区暂不支持直接跳转，请在 Orca 侧边栏切换查看。')
  }
  throw new Error(lastErr?.message || '未找到对应的 Orca 终端或工作区。')
}
