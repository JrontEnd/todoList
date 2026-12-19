import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  buildOrcaRenameArgs,
  extractOrcaSessionId,
  formatAgentTaskTitle,
  normalizeAgentState,
  reconcileAgentDispatches,
  stripSessionPrefix,
  summarizeAgentMessage,
  type AgentDispatchRecord,
  type AgentDispatchesResponse,
  type LiveOrcaAgentSnapshot,
} from "./agentDispatches";
import { buildModel, type TaskModel } from "./derive";
import {
  readDispatchStore,
  recordAgentDispatch,
  saveReconciledDispatches,
} from "./dispatchStorage";
import {
  expandHome,
  getDefaultDataFilePath,
  mutatePlannerStore,
  readPlannerStore,
} from "./plannerStorage";
import { STATUS_LABEL, type Subtask } from "./types";

const execFileAsync = promisify(execFile);

export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";
export type LaunchSurface = "chat" | "terminal";
export type BranchMode = "new" | "existing";

export interface ModelFamilyOption {
  id: string;
  label: string;
  efforts: EffortLevel[];
  defaultEffort?: EffortLevel;
  /** When present (Antigravity), maps effort -> exact CLI --model id and omits --effort. */
  effortModelIds?: Partial<Record<EffortLevel, string>>;
}

export interface BranchOption {
  branch: string;
  worktreeId?: string;
  worktreeName?: string;
  worktreePath?: string;
  isCurrentHead?: boolean;
  isActive?: boolean;
  hasWorktree: boolean;
}

export interface ProjectOption {
  id: string;
  name: string;
  path: string;
  kind: "git" | "folder";
  isGit: boolean;
  isActive: boolean;
  rootWorktreeId?: string;
  branches: BranchOption[];
}

export interface OrcaAgentOption {
  id: string;
  name: string;
  installed: boolean;
  isDefault: boolean;
  supportsModelSelection: boolean;
}

const EFFORT_SORT_ORDER: EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

export const FALLBACK_AGENTS: OrcaAgentOption[] = [
  { id: "codex", name: "Codex", installed: false, isDefault: false, supportsModelSelection: true },
  { id: "claude", name: "Claude", installed: false, isDefault: false, supportsModelSelection: true },
  {
    id: "claude-agent-teams",
    name: "Claude Teams",
    installed: false,
    isDefault: false,
    supportsModelSelection: true,
  },
  {
    id: "antigravity",
    name: "Antigravity",
    installed: false,
    isDefault: false,
    supportsModelSelection: true,
  },
  { id: "gemini", name: "Gemini", installed: false, isDefault: false, supportsModelSelection: false },
];

export const DEFAULT_MODEL_CATALOG: Record<string, ModelFamilyOption[]> = {
  codex: [
    {
      id: "gpt-6.1-sol",
      label: "GPT-6.1-Sol",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "high",
    },
    {
      id: "gpt-5.4",
      label: "GPT-5.4",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "high",
    },
    {
      id: "o3",
      label: "o3",
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
    },
  ],
  claude: [
    {
      id: "sonnet",
      label: "Claude Sonnet",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
    },
    {
      id: "opus",
      label: "Claude Opus",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
    },
    {
      id: "fable",
      label: "Claude Fable",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
    },
  ],
  "claude-agent-teams": [
    {
      id: "sonnet",
      label: "Claude Sonnet",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
    },
    {
      id: "opus",
      label: "Claude Opus",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
    },
    {
      id: "fable",
      label: "Claude Fable",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
    },
  ],
  antigravity: [
    {
      id: "gemini-4-neon",
      label: "Gemini 4 Neon",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "high",
      effortModelIds: {
        low: "gemini-4-neon-low",
        medium: "gemini-4-neon-medium",
        high: "gemini-4-neon-high",
        xhigh: "gemini-4-neon-xhigh",
      },
    },
    {
      id: "gemini-4-carbon",
      label: "Gemini 4 Carbon",
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
      effortModelIds: {
        low: "gemini-4-carbon-low",
        medium: "gemini-4-carbon-medium",
        high: "gemini-4-carbon-high",
      },
    },
    {
      id: "gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "high",
      effortModelIds: {
        low: "gemini-4-hydrogen-low",
        medium: "gemini-4-hydrogen-medium",
        high: "gemini-4-hydrogen-high",
        xhigh: "gemini-4-hydrogen-xhigh",
      },
    },
    { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)", efforts: [] },
    { id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)", efforts: [] },
    { id: "gemini-pro-orchestrator-argon", label: "Orchestrator (Argon)", efforts: [] },
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
      effortModelIds: {
        low: "claude-opus-5-5-low",
        medium: "claude-opus-5-5-medium",
        high: "claude-opus-5-5-high",
      },
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
      effortModelIds: {
        low: "claude-sonnet-5-5-low",
        medium: "claude-sonnet-5-5-medium",
        high: "claude-sonnet-5-5-high",
      },
    },
  ],
  gemini: [],
};

let cachedOrcaBin: string | null = null;
let cachedAgyCatalog: { at: number; families: ModelFamilyOption[] } | null = null;

async function resolveOrcaBin(): Promise<string> {
  if (cachedOrcaBin) return cachedOrcaBin;
  const candidates = [
    process.env.ORCA_CLI_PATH?.trim(),
    path.join(os.homedir(), ".config", "orca", "linux-orca-cli-shim", "orca"),
    "/usr/local/bin/orca",
    "/usr/bin/orca",
  ].filter((v): v is string => Boolean(v));

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      cachedOrcaBin = candidate;
      return candidate;
    } catch {
      // Try next.
    }
  }
  return "orca";
}

async function resolveAgyBin(): Promise<string> {
  const candidates = [
    path.join(os.homedir(), ".local", "bin", "agy"),
    "/usr/local/bin/agy",
    "/usr/bin/agy",
  ];
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try next.
    }
  }
  return "agy";
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function runOrcaJson(
  args: string[],
  timeoutMs = 20_000,
): Promise<Record<string, unknown>> {
  const bin = await resolveOrcaBin();
  let stdout = "";
  let stderr = "";
  try {
    const out = await execFileAsync(bin, [...args, "--json"], {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: process.env,
    });
    stdout = out.stdout;
    stderr = out.stderr;
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const parsedErr =
      parseJsonSafe(e.stdout ?? "") ?? parseJsonSafe(e.stderr ?? "");
    const apiErr = parsedErr?.error as
      | { message?: string; code?: string; data?: { nextSteps?: string[] } }
      | undefined;
    if (apiErr?.message) {
      const detail =
        apiErr.message === apiErr.code && apiErr.data?.nextSteps?.[0]
          ? `${apiErr.message}: ${apiErr.data.nextSteps[0]}`
          : apiErr.message;
      throw new Error(detail);
    }
    throw new Error(e.stderr?.trim() || e.message || "调用 Orca CLI 失败");
  }

  const parsed = parseJsonSafe(stdout);
  if (!parsed) throw new Error(stderr.trim() || "Orca CLI 未返回合法 JSON");
  if (parsed.ok === false) {
    const apiErr = parsed.error as { message?: string; code?: string } | undefined;
    throw new Error(apiErr?.message || apiErr?.code || "Orca CLI 执行失败");
  }
  return parsed;
}

function isInternalOrcaPath(absPath: string): boolean {
  const normalized = absPath.replace(/\\/g, "/");
  return (
    normalized.includes("/.orca/bots/") || normalized.endsWith("/.orca/bots")
  );
}

export function parseAgyModelsOutput(stdout: string): ModelFamilyOption[] {
  const familyOrder: string[] = [];
  const byFamily = new Map<string, ModelFamilyOption>();

  // Strip carriage-return spinner fragments before splitting lines.
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => {
      const lastCr = line.lastIndexOf("\r");
      return (lastCr >= 0 ? line.slice(lastCr + 1) : line).trim();
    })
    .filter((line) => line && !line.includes("Fetching available models"));

  for (const line of lines) {
    const match = /^([a-z0-9._-]+)\s+(.+)$/i.exec(line);
    if (!match) continue;
    const rawId = match[1].trim();
    const rawLabel = match[2].trim();

    const suffixMatch = /-(low|medium|high|xhigh)$/i.exec(rawId);
    const labelEffortMatch = /\s*\((Low|Medium|High|XHigh)\)$/i.exec(rawLabel);

    if (suffixMatch && labelEffortMatch) {
      const effort = suffixMatch[1].toLowerCase() as EffortLevel;
      const familyId = rawId.slice(0, -suffixMatch[0].length);
      const familyLabel = rawLabel.slice(0, -labelEffortMatch[0].length).trim();

      let entry = byFamily.get(familyId);
      if (!entry) {
        entry = {
          id: familyId,
          label: familyLabel,
          efforts: [],
          effortModelIds: {},
        };
        byFamily.set(familyId, entry);
        familyOrder.push(familyId);
      }
      if (!entry.efforts.includes(effort)) {
        entry.efforts.push(effort);
      }
      entry.effortModelIds = { ...(entry.effortModelIds ?? {}), [effort]: rawId };
    } else {
      if (!byFamily.has(rawId)) {
        byFamily.set(rawId, { id: rawId, label: rawLabel, efforts: [] });
        familyOrder.push(rawId);
      }
    }
  }

  return familyOrder.map((id) => {
    const item = byFamily.get(id)!;
    if (item.efforts.length > 0) {
      item.efforts.sort(
        (a, b) => EFFORT_SORT_ORDER.indexOf(a) - EFFORT_SORT_ORDER.indexOf(b),
      );
      item.defaultEffort = item.efforts.includes("high")
        ? "high"
        : item.efforts[item.efforts.length - 1];
    }
    return item;
  });
}

export async function listModelCatalog(): Promise<Record<string, ModelFamilyOption[]>> {
  const catalog: Record<string, ModelFamilyOption[]> = { ...DEFAULT_MODEL_CATALOG };
  const now = Date.now();
  if (cachedAgyCatalog && now - cachedAgyCatalog.at < 5 * 60_000) {
    if (cachedAgyCatalog.families.length > 0) {
      catalog.antigravity = cachedAgyCatalog.families;
    }
    return catalog;
  }

  try {
    const bin = await resolveAgyBin();
    const out = await execFileAsync(bin, ["models"], {
      timeout: 8_000,
      maxBuffer: 2 * 1024 * 1024,
      env: process.env,
    });
    const parsed = parseAgyModelsOutput(out.stdout);
    if (parsed.length > 0) {
      cachedAgyCatalog = { at: now, families: parsed };
      catalog.antigravity = parsed;
    }
  } catch {
    // Fallback to DEFAULT_MODEL_CATALOG.antigravity.
  }
  return catalog;
}

export async function listGitBranches(
  dirPath: string,
): Promise<{ isGit: boolean; currentBranch: string | null; branches: string[] }> {
  const absPath = path.resolve(expandHome(dirPath));
  try {
    const st = await fs.stat(absPath);
    if (!st.isDirectory()) return { isGit: false, currentBranch: null, branches: [] };
  } catch {
    return { isGit: false, currentBranch: null, branches: [] };
  }

  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", absPath, "branch", "--format=%(HEAD)\t%(refname:short)"],
      { timeout: 3_000, maxBuffer: 1024 * 1024 },
    );
    let currentBranch: string | null = null;
    const branches: string[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [headMark, rawName] = line.split("\t");
      const name = (rawName ?? "").trim();
      if (!name || name.startsWith("(HEAD")) continue;
      branches.push(name);
      if (headMark?.trim() === "*") currentBranch = name;
    }
    return { isGit: true, currentBranch, branches };
  } catch {
    return { isGit: false, currentBranch: null, branches: [] };
  }
}

interface RawRepo {
  id: string;
  path: string;
  displayName: string;
  kind: "git" | "folder";
}

interface RawWorktree {
  worktreeId: string;
  repoId: string;
  path: string;
  displayName: string;
  branch: string | null;
  isMainWorktree: boolean;
  isActive: boolean;
}

async function fetchRawReposAndWorktrees(): Promise<{
  repos: RawRepo[];
  worktrees: RawWorktree[];
}> {
  const [repoRes, wtRes] = await Promise.all([
    runOrcaJson(["repo", "list"], 8_000).catch(() => null),
    runOrcaJson(["worktree", "ps"], 8_000).catch(() => null),
  ]);

  const repos: RawRepo[] = [];
  const rawRepos = (
    repoRes?.result as
      | {
          repos?: Array<{
            id?: string;
            path?: string;
            displayName?: string;
            kind?: string;
          }>;
        }
      | undefined
  )?.repos;
  for (const r of rawRepos ?? []) {
    if (typeof r.id !== "string" || typeof r.path !== "string") continue;
    const absPath = path.resolve(expandHome(r.path));
    if (isInternalOrcaPath(absPath)) continue;
    repos.push({
      id: r.id,
      path: absPath,
      displayName: r.displayName?.trim() || path.basename(absPath) || absPath,
      kind: r.kind === "git" ? "git" : "folder",
    });
  }

  const worktrees: RawWorktree[] = [];
  const rawWts = (
    wtRes?.result as
      | {
          worktrees?: Array<{
            worktreeId?: string;
            repoId?: string;
            path?: string;
            displayName?: string;
            branch?: string | null;
            isMainWorktree?: boolean;
            isActive?: boolean;
            isArchived?: boolean;
          }>;
        }
      | undefined
  )?.worktrees;
  for (const w of rawWts ?? []) {
    if (w.isArchived) continue;
    if (typeof w.worktreeId !== "string" || typeof w.path !== "string") continue;
    const absPath = path.resolve(expandHome(w.path));
    if (isInternalOrcaPath(absPath)) continue;
    const rawBranch = typeof w.branch === "string" ? w.branch : null;
    const cleanBranch = rawBranch
      ? rawBranch.replace(/^refs\/heads\//, "") || null
      : null;
    worktrees.push({
      worktreeId: w.worktreeId,
      repoId: typeof w.repoId === "string" ? w.repoId : "",
      path: absPath,
      displayName: w.displayName?.trim() || path.basename(absPath) || absPath,
      branch: cleanBranch,
      isMainWorktree: w.isMainWorktree === true,
      isActive: w.isActive === true,
    });
  }

  return { repos, worktrees };
}

export async function listOrcaProjects(): Promise<ProjectOption[]> {
  const { repos, worktrees } = await fetchRawReposAndWorktrees();
  const homeDir = path.resolve(os.homedir());

  const projects = await Promise.all(
    repos.map(async (repo): Promise<ProjectOption> => {
      const ownWts = worktrees.filter(
        (w) =>
          !w.worktreeId.includes("::workspace:") &&
          (w.repoId === repo.id || w.path === repo.path),
      );
      const anyActive = worktrees.some(
        (w) => (w.repoId === repo.id || w.path === repo.path) && w.isActive,
      );

      const gitInfo =
        repo.path === homeDir
          ? { isGit: false, currentBranch: null, branches: [] }
          : await listGitBranches(repo.path);

      const branchMap = new Map<string, BranchOption>();
      for (const wt of ownWts) {
        if (!wt.branch) continue;
        const existing = branchMap.get(wt.branch);
        if (!existing || wt.isActive) {
          branchMap.set(wt.branch, {
            branch: wt.branch,
            worktreeId: wt.worktreeId,
            worktreeName: wt.displayName,
            worktreePath: wt.path,
            isCurrentHead: gitInfo.currentBranch === wt.branch,
            isActive: wt.isActive,
            hasWorktree: true,
          });
        }
      }

      for (const b of gitInfo.branches) {
        if (branchMap.has(b)) continue;
        const isCurrent = gitInfo.currentBranch === b;
        const rootWt = ownWts.find((w) => w.path === repo.path);
        branchMap.set(b, {
          branch: b,
          ...(isCurrent && rootWt
            ? {
                worktreeId: rootWt.worktreeId,
                worktreeName: rootWt.displayName,
                worktreePath: rootWt.path,
              }
            : {}),
          isCurrentHead: isCurrent,
          isActive: false,
          hasWorktree: isCurrent && Boolean(rootWt),
        });
      }

      const branches = [...branchMap.values()].sort((a, b) => {
        if (Boolean(a.isActive) !== Boolean(b.isActive)) return a.isActive ? -1 : 1;
        if (a.hasWorktree !== b.hasWorktree) return a.hasWorktree ? -1 : 1;
        if (Boolean(a.isCurrentHead) !== Boolean(b.isCurrentHead)) {
          return a.isCurrentHead ? -1 : 1;
        }
        return a.branch.localeCompare(b.branch, "zh-CN");
      });

      const rootWorktree =
        ownWts.find((w) => w.path === repo.path && w.isMainWorktree) ??
        ownWts.find((w) => w.path === repo.path) ??
        ownWts[0];

      return {
        id: repo.id,
        name: repo.path === homeDir ? "主目录 (~)" : repo.displayName,
        path: repo.path,
        kind: repo.kind,
        isGit: repo.kind === "git" || gitInfo.isGit,
        isActive: anyActive,
        ...(rootWorktree ? { rootWorktreeId: rootWorktree.worktreeId } : {}),
        branches,
      };
    }),
  );

  return projects.sort((a, b) => {
    const aHome = a.path === homeDir ? 1 : 0;
    const bHome = b.path === homeDir ? 1 : 0;
    if (aHome !== bHome) return aHome - bHome;
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}

export async function listBranchesForPath(
  rawPath: string,
): Promise<{ isGit: boolean; branches: BranchOption[] }> {
  const absPath = path.resolve(expandHome(rawPath));
  const projects = await listOrcaProjects();
  const matched =
    projects.find((p) => p.path === absPath) ??
    projects.find((p) => p.branches.some((b) => b.worktreePath === absPath));
  if (matched) return { isGit: matched.isGit, branches: matched.branches };

  const gitInfo = await listGitBranches(absPath);
  if (!gitInfo.isGit) return { isGit: false, branches: [] };
  const branches: BranchOption[] = gitInfo.branches
    .map((b) => ({
      branch: b,
      isCurrentHead: gitInfo.currentBranch === b,
      hasWorktree: false,
    }))
    .sort((a, b) => {
      if (Boolean(a.isCurrentHead) !== Boolean(b.isCurrentHead)) {
        return a.isCurrentHead ? -1 : 1;
      }
      return a.branch.localeCompare(b.branch, "zh-CN");
    });
  return { isGit: true, branches };
}

export async function listInstalledAgents(): Promise<OrcaAgentOption[]> {
  try {
    const parsed = await runOrcaJson(["agent", "installed"], 8_000);
    const result = parsed.result as
      | { agents?: Array<{ id?: string; name?: string; default?: boolean }> }
      | undefined;
    const installed: OrcaAgentOption[] = [];
    for (const item of result?.agents ?? []) {
      if (typeof item.id === "string" && item.id.trim()) {
        const id = item.id.trim();
        installed.push({
          id,
          name: item.name?.trim() || id,
          installed: true,
          isDefault: item.default === true,
          supportsModelSelection: id !== "gemini",
        });
      }
    }
    if (installed.length > 0) {
      return installed;
    }
  } catch {
    // Fallback list when CLI is unreachable.
  }
  return FALLBACK_AGENTS;
}

function appendMultilineField(lines: string[], label: string, value?: string) {
  const trimmed = value?.trim();
  if (!trimmed) return;
  const rows = trimmed.split(/\r?\n/);
  if (rows.length === 1) {
    lines.push(`- ${label}：${rows[0]}`);
  } else {
    lines.push(`- ${label}：`);
    for (const row of rows) {
      lines.push(row ? `  ${row}` : "");
    }
  }
}

export function buildAgentPrompt(
  task: TaskModel,
  subtask?: Subtask,
  extraPrompt?: string,
): string {
  const extra = extraPrompt?.trim();
  if (subtask) {
    const lines: string[] = [
      `请帮我完成以下 TodoList 子任务：`,
      `- 当前目标子任务：${subtask.title}`,
      `- 所属父任务：${task.title}`,
      `- 所属工作线：${task.lineName}`,
    ];
    appendMultilineField(lines, "项目背景", task.lineBackground);
    lines.push(
      `- 父任务进度：${STATUS_LABEL[task.status]}（${task.doneCount}/${task.total} 子任务，${task.pct}%）`,
      `- 计划时间：${task.start} 至 ${task.end}`,
    );
    appendMultilineField(lines, "任务详情", subtask.detail);
    if (task.subtasks.length > 1) {
      lines.push(`- 完整子任务上下文：`);
      for (const s of task.subtasks) {
        const mark = s.id === subtask.id ? "👉 [当前目标]" : s.done ? "[x]" : "[ ]";
        lines.push(`  - ${mark} ${s.title}`);
      }
    }
    if (extra) lines.push(`- 补充要求：${extra}`);
    lines.push(
      ``,
      `请聚焦完成「${subtask.title}」这一步子任务，避免超出范围改动无关项；先检查当前工作区上下文再执行，如有阻塞或关键决策需要确认，请及时停下来向我说明。`,
    );
    return lines.join("\n");
  }

  const lines: string[] = [
    `请帮我推进以下 TodoList 任务：`,
    `- 任务标题：${task.title}`,
    `- 所属工作线：${task.lineName}`,
  ];
  appendMultilineField(lines, "项目背景", task.lineBackground);
  lines.push(
    `- 当前状态：${STATUS_LABEL[task.status]}（进度 ${task.pct}%）`,
    `- 计划时间：${task.start} 至 ${task.end}`,
  );
  if (task.subtasks.length > 0) {
    lines.push(`- 子任务清单：`);
    for (const sub of task.subtasks) {
      lines.push(`  - [${sub.done ? "x" : " "}] ${sub.title}`);
      const subDetail = !sub.done ? sub.detail?.trim() : "";
      if (subDetail) {
        const detailRows = subDetail.split(/\r?\n/);
        if (detailRows.length === 1) {
          lines.push(`    - 详情：${detailRows[0]}`);
        } else {
          lines.push(`    - 详情：`);
          for (const row of detailRows) {
            lines.push(row ? `      ${row}` : "");
          }
        }
      }
    }
  }
  if (extra) lines.push(`- 补充要求：${extra}`);
  lines.push(
    ``,
    `请先检查当前工作区上下文，制定简洁的实现/执行步骤并推进未完成项；如有阻塞或关键决策需要确认，请及时停下来向我说明。`,
  );
  return lines.join("\n");
}

function makeWorktreeSlug(title: string, branch: string): string {
  const ascii = `${branch}-${title}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  const stamp = Date.now().toString(36).slice(-4);
  return `${ascii || "task"}-${stamp}`;
}

export function validateNewBranchName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return null;
  if (
    /[\s~^:?*[\]\\]/.test(name) ||
    /[\u0000-\u001f\u007f]/.test(name) ||
    name.includes("..") ||
    name.includes("//") ||
    name.includes("@{") ||
    name.startsWith("-") ||
    name.startsWith("/") ||
    name.startsWith(".") ||
    name.endsWith("/") ||
    name.endsWith(".") ||
    name.endsWith(".lock") ||
    name === "@"
  ) {
    return "新分支名格式不合法：不能包含空格、..、// 或特殊符号（~ ^ : ? * [ \\），且不能以 - / . 开头或结尾。";
  }
  return null;
}

function makeWorktreeName(
  title: string,
  baseBranch: string,
  customNewBranch?: string,
): string {
  const trimmed = customNewBranch?.trim();
  if (trimmed) {
    const clean = trimmed
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
    if (clean) return clean;
  }
  return makeWorktreeSlug(title, baseBranch || "task");
}

function stripRefsHeads(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const cleaned = ref.trim().replace(/^refs\/heads\//, "");
  return cleaned || null;
}

function resolveCliModelAndEffort(
  agent: string,
  catalog: Record<string, ModelFamilyOption[]>,
  rawModel?: string,
  rawEffort?: "" | EffortLevel,
): { cliModel?: string; cliEffort?: EffortLevel; displayModel?: string; displayEffort?: EffortLevel } {
  if (agent === "gemini") {
    return {};
  }
  const modelInput = rawModel?.trim() || "";
  const effortInput = rawEffort?.trim() ? (rawEffort.trim() as EffortLevel) : undefined;
  const families = catalog[agent] ?? [];
  const matchedFamily = families.find(
    (f) =>
      f.id === modelInput ||
      Object.values(f.effortModelIds ?? {}).includes(modelInput),
  );

  // Antigravity encodes effort inside the variant model id (e.g. gemini-4-neon-xhigh) and refuses --effort xhigh.
  if (matchedFamily?.effortModelIds) {
    const validEffort =
      effortInput && matchedFamily.efforts.includes(effortInput)
        ? effortInput
        : matchedFamily.defaultEffort;
    const variantId =
      (validEffort && matchedFamily.effortModelIds[validEffort]) ||
      (Object.values(matchedFamily.effortModelIds).includes(modelInput)
        ? modelInput
        : Object.values(matchedFamily.effortModelIds)[0]);
    return {
      cliModel: variantId,
      cliEffort: undefined,
      displayModel: matchedFamily.label,
      displayEffort: validEffort,
    };
  }

  if (matchedFamily && matchedFamily.efforts.length === 0) {
    return {
      cliModel: matchedFamily.id,
      cliEffort: undefined,
      displayModel: matchedFamily.label,
      displayEffort: undefined,
    };
  }

  if (effortInput && !modelInput) {
    throw new Error("Orca 指定思考强度（Effort）时需要同时选择模型。");
  }

  const clampedEffort =
    effortInput && matchedFamily && matchedFamily.efforts.length > 0
      ? matchedFamily.efforts.includes(effortInput)
        ? effortInput
        : matchedFamily.efforts[matchedFamily.efforts.length - 1]
      : effortInput;

  return {
    cliModel: modelInput || undefined,
    cliEffort: clampedEffort,
    displayModel: matchedFamily?.label || modelInput || undefined,
    displayEffort: clampedEffort,
  };
}

export interface WebDispatchRequest {
  taskId: string;
  subId?: string;
  projectPath: string;
  branch?: string;
  branchMode?: BranchMode;
  newBranch?: string;
  agent: string;
  effort?: "" | EffortLevel;
  model?: string;
  surface?: LaunchSurface;
  extraPrompt?: string;
  focus?: boolean;
}

export async function dispatchTaskToOrca(input: WebDispatchRequest) {
  const store = await readPlannerStore();
  const { tasks } = buildModel(store.envelope.data);
  const task = tasks.find((t) => t.id === input.taskId);
  if (!task) throw new Error(`未找到任务 ${input.taskId}`);

  let subtask: Subtask | undefined;
  if (input.subId) {
    subtask = task.subtasks.find((s) => s.id === input.subId);
    if (!subtask) throw new Error(`未找到子任务 ${input.subId}`);
  }

  const agent = input.agent.trim();
  if (!agent) throw new Error("请选择要派发的 Agent");

  const catalog = await listModelCatalog();
  const resolved = resolveCliModelAndEffort(agent, catalog, input.model, input.effort);

  const rawPath = input.projectPath.trim();
  if (!rawPath) throw new Error("请填写项目地址");
  const absPath = path.resolve(expandHome(rawPath));

  let stat;
  try {
    stat = await fs.stat(absPath);
  } catch {
    throw new Error(`项目地址不存在：${absPath}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`项目地址必须是文件夹：${absPath}`);
  }

  const cleanedNewBranch = input.newBranch?.trim() || "";
  const branchValidationError = validateNewBranchName(cleanedNewBranch);
  if (branchValidationError) {
    throw new Error(branchValidationError);
  }

  const projects = await listOrcaProjects();
  let matchedProject =
    projects.find((p) => p.path === absPath) ??
    projects.find((p) => p.branches.some((b) => b.worktreePath === absPath));
  const matchedWorktreeBranch =
    matchedProject && matchedProject.path !== absPath
      ? matchedProject.branches.find((b) => b.worktreePath === absPath)
      : undefined;

  const repoPath = matchedProject?.path ?? absPath;
  const chosenBranch =
    input.branch?.trim() || matchedWorktreeBranch?.branch || "";
  const gitInfo = await listGitBranches(repoPath);

  if (!matchedProject) {
    const kind: "git" | "folder" = gitInfo.isGit ? "git" : "folder";
    await runOrcaJson(["repo", "add", "--path", absPath, "--kind", kind], 15_000);
    const refreshed = await listOrcaProjects();
    matchedProject = refreshed.find((p) => p.path === absPath);
  }

  const projectKind: "git" | "folder" =
    matchedProject?.kind ?? (gitInfo.isGit ? "git" : "folder");
  const supportsGitWorktree = projectKind === "git";
  const effectiveBranchMode: BranchMode =
    input.branchMode ?? (cleanedNewBranch ? "new" : "existing");

  if (effectiveBranchMode === "new") {
    if (!gitInfo.isGit && projectKind !== "git") {
      throw new Error("当前项目不是 Git 仓库，无法创建新分支。");
    }
    if (!supportsGitWorktree) {
      throw new Error(
        "该项目在 Orca 中是以普通文件夹（folder）方式导入的，暂不支持创建 Git 新分支 worktree；请在 Orca 中以 Git 仓库重新导入，或切换为「已有工作区」模式。",
      );
    }
  }

  const prompt = buildAgentPrompt(task, subtask, input.extraPrompt);
  const branchMatch = chosenBranch
    ? matchedProject?.branches.find((b) => b.branch === chosenBranch)
    : undefined;

  let parsed: Record<string, unknown>;
  let launchedPath = absPath;
  let launchedBranch: string | null = chosenBranch || gitInfo.currentBranch || null;
  let createdNewWorktree = false;
  let surfaceFallbackNote = "";

  const runWithSurfaceFallback = async (
    buildArgs: (surface?: LaunchSurface) => string[],
    timeoutMs: number,
  ) => {
    try {
      return await runOrcaJson(buildArgs(input.surface), timeoutMs);
    } catch (err) {
      if (
        input.surface === "chat" &&
        err instanceof Error &&
        /chat|surface|unsupported/i.test(err.message)
      ) {
        surfaceFallbackNote = "（该 Agent 暂不支持对话模式，已自动以终端启动）";
        return await runOrcaJson(buildArgs("terminal"), timeoutMs);
      }
      throw err;
    }
  };

  const formatWorktreeSelector = (wtId: string): string => {
    if (wtId.startsWith("identity:") || wtId.startsWith("folder:") || wtId.startsWith("id:")) {
      return wtId;
    }
    if (wtId.includes("::")) return `id:${wtId}`;
    return wtId;
  };

  const shouldCreateWorktree =
    supportsGitWorktree &&
    (effectiveBranchMode === "new" ||
      (Boolean(chosenBranch) &&
        !branchMatch?.hasWorktree &&
        gitInfo.currentBranch !== chosenBranch));

  if (shouldCreateWorktree) {
    createdNewWorktree = true;
    const baseBranch = chosenBranch || gitInfo.currentBranch || "";
    const wtName = makeWorktreeName(
      subtask?.title ?? task.title,
      baseBranch,
      cleanedNewBranch || undefined,
    );
    const repoSelector = `path:${matchedProject?.path ?? absPath}`;
    parsed = await runWithSurfaceFallback((surface) => {
      const wtArgs = [
        "worktree",
        "create",
        "--repo",
        repoSelector,
        "--name",
        wtName,
      ];
      if (baseBranch) wtArgs.push("--base-branch", baseBranch);
      if (cleanedNewBranch) wtArgs.push("--branch", cleanedNewBranch);
      wtArgs.push(
        "--no-parent",
        "--agent",
        agent,
        "--prompt",
        prompt,
      );
      if (resolved.cliModel) wtArgs.push("--model", resolved.cliModel);
      if (resolved.cliEffort) wtArgs.push("--effort", resolved.cliEffort);
      if (surface) wtArgs.push("--surface", surface);
      if (input.focus !== false) wtArgs.push("--activate");
      return wtArgs;
    }, 60_000);
  } else {
    let selector = `path:${absPath}`;
    let fallbackPathSelector: string | null = null;
    if (branchMatch?.worktreeId) {
      launchedPath = branchMatch.worktreePath || absPath;
      selector = formatWorktreeSelector(branchMatch.worktreeId);
      fallbackPathSelector = `path:${launchedPath}`;
    } else if (matchedWorktreeBranch?.worktreeId) {
      launchedPath = matchedWorktreeBranch.worktreePath || absPath;
      selector = formatWorktreeSelector(matchedWorktreeBranch.worktreeId);
      fallbackPathSelector = `path:${launchedPath}`;
    } else if (matchedProject?.rootWorktreeId) {
      selector = formatWorktreeSelector(matchedProject.rootWorktreeId);
      fallbackPathSelector = `path:${repoPath}`;
    } else if (matchedProject) {
      const rootWt = matchedProject.branches.find(
        (b) => b.hasWorktree && b.worktreePath === repoPath,
      );
      if (rootWt?.worktreeId) {
        selector = formatWorktreeSelector(rootWt.worktreeId);
        fallbackPathSelector = `path:${repoPath}`;
      }
    }

    const buildLaunchArgs = (wtSelector: string) => (surface?: LaunchSurface) => {
      const args = [
        "agent",
        "launch",
        "--agent",
        agent,
        "--worktree",
        wtSelector,
        "--prompt",
        prompt,
      ];
      if (resolved.cliModel) args.push("--model", resolved.cliModel);
      if (resolved.cliEffort) args.push("--effort", resolved.cliEffort);
      if (surface) args.push("--surface", surface);
      if (input.focus !== false) args.push("--focus");
      return args;
    };

    try {
      parsed = await runWithSurfaceFallback(buildLaunchArgs(selector), 25_000);
    } catch (err) {
      if (
        fallbackPathSelector &&
        err instanceof Error &&
        err.message.includes("selector_not_found")
      ) {
        parsed = await runWithSurfaceFallback(
          buildLaunchArgs(fallbackPathSelector),
          25_000,
        );
      } else {
        throw err;
      }
    }
  }

  let updatedStore = store;
  if (task.status === "todo") {
    updatedStore = await mutatePlannerStore({
      op: "moveTask",
      taskId: task.id,
      lineId: task.lineId,
      status: "doing",
    });
  }

  const result = (parsed.result ?? {}) as Record<string, unknown>;
  const createdWorktree = result.worktree as
    | {
        id?: string;
        path?: string;
        branch?: string | null;
        displayName?: string;
      }
    | undefined;
  if (typeof createdWorktree?.path === "string" && createdWorktree.path.trim()) {
    launchedPath = createdWorktree.path.trim();
  }
  const actualCreatedBranch = stripRefsHeads(createdWorktree?.branch);
  if (actualCreatedBranch) {
    launchedBranch = actualCreatedBranch;
  } else if (createdNewWorktree && cleanedNewBranch) {
    launchedBranch = cleanedNewBranch;
  }

  const launch = (result.launch ?? result) as Record<string, unknown>;
  const outcome = (launch.outcome ?? result.outcome) as
    | { kind?: string; handle?: string; sessionId?: string }
    | undefined;

  const rawHandle =
    (typeof outcome?.handle === "string" && outcome.handle.trim()) ||
    (typeof result.terminalId === "string" && result.terminalId.trim()) ||
    (typeof result.agentTerminalHandle === "string" &&
      result.agentTerminalHandle.trim()) ||
    (typeof result.orcaSessionId === "string" && result.orcaSessionId.trim()) ||
    (typeof launch.orcaSessionId === "string" && launch.orcaSessionId.trim()) ||
    (typeof result.sessionId === "string" && result.sessionId.trim()) ||
    (typeof launch.sessionId === "string" && launch.sessionId.trim()) ||
    (typeof outcome?.sessionId === "string" && outcome.sessionId.trim()) ||
    "";
  const effectiveHandle = rawHandle || `dispatch-${Date.now()}`;
  const outcomeKind =
    typeof outcome?.kind === "string" ? outcome.kind.toLowerCase() : "";
  const effectiveSurface: LaunchSurface =
    outcomeKind.includes("chat") ||
    outcomeKind.includes("structured") ||
    effectiveHandle.startsWith("orca_session_id:") ||
    effectiveHandle.startsWith("structured-agent-session-")
      ? "chat"
      : outcomeKind.includes("terminal") ||
          effectiveHandle.startsWith("term_") ||
          surfaceFallbackNote
        ? "terminal"
        : (input.surface ?? "terminal");
  const orcaSessionId =
    stripSessionPrefix(
      (typeof result.orcaSessionId === "string" && result.orcaSessionId) ||
        (typeof launch.orcaSessionId === "string" && launch.orcaSessionId) ||
        (typeof result.sessionId === "string" && result.sessionId) ||
        (typeof launch.sessionId === "string" && launch.sessionId) ||
        (typeof outcome?.sessionId === "string" && outcome.sessionId) ||
        undefined,
    ) ??
    extractOrcaSessionId(effectiveHandle) ??
    (effectiveSurface === "chat" && rawHandle && !rawHandle.startsWith("term_")
      ? stripSessionPrefix(rawHandle)
      : undefined);
  const resolvedWorktreeId =
    (typeof createdWorktree?.id === "string" && createdWorktree.id.trim()) ||
    (typeof result.worktreeId === "string" && result.worktreeId.trim()) ||
    branchMatch?.worktreeId ||
    matchedWorktreeBranch?.worktreeId ||
    matchedProject?.rootWorktreeId ||
    undefined;
  const resolvedWorkspaceName =
    (typeof createdWorktree?.displayName === "string" &&
      createdWorktree.displayName.trim()) ||
    branchMatch?.worktreeName ||
    matchedWorktreeBranch?.worktreeName ||
    matchedProject?.name ||
    path.basename(launchedPath) ||
    launchedPath;

  const agentTitle = formatAgentTaskTitle(task.title, subtask?.title);

  const now = Date.now();
  const dispatchRecord: AgentDispatchRecord = {
    id: effectiveHandle,
    handle: effectiveHandle,
    ...(orcaSessionId ? { orcaSessionId } : {}),
    taskId: task.id,
    taskTitle: task.title,
    ...(subtask ? { subId: subtask.id, subtaskTitle: subtask.title } : {}),
    ...(resolvedWorktreeId ? { worktreeId: resolvedWorktreeId } : {}),
    workspaceName: resolvedWorkspaceName,
    projectPath: launchedPath,
    ...(launchedBranch ? { branch: launchedBranch } : {}),
    ...(createdNewWorktree ? { createdBranch: true } : {}),
    agent,
    ...(resolved.displayModel ? { model: resolved.displayModel } : {}),
    ...(resolved.displayEffort ? { effort: resolved.displayEffort } : {}),
    surface: effectiveSurface,
    state: "working",
    isLive: true,
    source: "dispatch",
    launchedAt: now,
    updatedAt: now,
  };

  const [titleApplied] = await Promise.all([
    agentTitle
      ? setOrcaAgentTitle({
          handle: rawHandle,
          orcaSessionId,
          surface: effectiveSurface,
          title: agentTitle,
          worktreeSelector: resolvedWorktreeId
            ? formatSelectorForWorktree(resolvedWorktreeId)
            : `path:${launchedPath}`,
        })
      : Promise.resolve(false),
    recordAgentDispatch(dispatchRecord).catch(() => {
      // Best-effort persistence: never fail an already launched Orca agent.
    }),
  ]);
  cachedLiveAgents = null;

  return {
    handle: rawHandle,
    projectPath: launchedPath,
    branch: launchedBranch,
    createdBranch: createdNewWorktree,
    agent,
    effort: resolved.displayEffort || null,
    model: resolved.displayModel || null,
    title: agentTitle || null,
    titleApplied,
    note: surfaceFallbackNote || null,
    dispatch: dispatchRecord,
    store: updatedStore,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function setOrcaAgentTitle(input: {
  handle?: string | null;
  orcaSessionId?: string | null;
  surface?: LaunchSurface;
  title: string;
  worktreeSelector?: string;
}): Promise<boolean> {
  const cleanTitle = input.title.replace(/\s+/g, " ").trim();
  if (!cleanTitle) return false;

  let command = buildOrcaRenameArgs({
    handle: input.handle,
    orcaSessionId: input.orcaSessionId,
    surface: input.surface,
    title: cleanTitle,
  });

  if (!command && input.surface !== "chat") {
    const sid =
      stripSessionPrefix(input.orcaSessionId) ??
      extractOrcaSessionId(input.handle);
    if (sid) {
      const resolved = await resolveTerminalHandleFromOrca({
        orcaSessionId: sid,
        worktreeSelector: input.worktreeSelector,
      }).catch(() => null);
      if (resolved?.handle?.startsWith("term_")) {
        command = buildOrcaRenameArgs({
          handle: resolved.handle,
          surface: "terminal",
          title: cleanTitle,
        });
      } else if (resolved?.kind === "chat") {
        command = buildOrcaRenameArgs({
          orcaSessionId: sid,
          surface: "chat",
          title: cleanTitle,
        });
      }
    }
  }

  if (!command) return false;

  const retryDelays = command.kind === "chat" ? [0, 350, 700] : [0, 300];
  for (const delay of retryDelays) {
    if (delay > 0) await sleep(delay);
    try {
      await runOrcaJson(command.args, 8_000);
      return true;
    } catch {
      // Retry briefly in case the newly launched tab/session is still initializing.
    }
  }
  return false;
}

interface RawPsAgent {
  address?: string | null;
  orcaSessionId?: string | null;
  paneKey?: string | null;
  state?: string | null;
  agentType?: string | null;
  prompt?: string | null;
  toolName?: string | null;
  lastAssistantMessage?: string | null;
  interrupted?: boolean;
  hasLivePty?: boolean;
  stateStartedAt?: number;
  updatedAt?: number;
  programStatus?: {
    state?: string | null;
    message?: string | null;
    observedAt?: number;
  } | null;
}

interface RawPsWorktree {
  worktreeId?: string;
  path?: string;
  displayName?: string;
  branch?: string | null;
  isArchived?: boolean;
  agents?: RawPsAgent[];
}

interface LiveOrcaAgentsResult {
  orcaReachable: boolean;
  agents: LiveOrcaAgentSnapshot[];
}

const LIVE_AGENTS_CACHE_TTL_MS = 800;
let cachedLiveAgents: { at: number; value: LiveOrcaAgentsResult } | null = null;
let inFlightLiveAgents: Promise<LiveOrcaAgentsResult> | null = null;

async function fetchLiveOrcaAgentsUncached(): Promise<LiveOrcaAgentsResult> {
  try {
    const parsed = await runOrcaJson(["worktree", "ps", "--limit", "100"], 8_000);
    const rawWts = (
      parsed.result as { worktrees?: RawPsWorktree[] } | undefined
    )?.worktrees;
    const agents: LiveOrcaAgentSnapshot[] = [];

    for (const wt of rawWts ?? []) {
      if (wt.isArchived) continue;
      const wtPath =
        typeof wt.path === "string" && wt.path.trim()
          ? path.resolve(expandHome(wt.path.trim()))
          : undefined;
      if (wtPath && isInternalOrcaPath(wtPath)) continue;
      const wtId =
        typeof wt.worktreeId === "string" && wt.worktreeId.trim()
          ? wt.worktreeId.trim()
          : undefined;
      const wtName =
        (typeof wt.displayName === "string" && wt.displayName.trim()) ||
        (wtPath ? path.basename(wtPath) : "") ||
        "Orca";
      const wtBranch = stripRefsHeads(wt.branch) ?? undefined;

      for (const a of wt.agents ?? []) {
        const address =
          typeof a.address === "string" && a.address.trim()
            ? a.address.trim()
            : "";
        const orcaSessionId =
          stripSessionPrefix(
            typeof a.orcaSessionId === "string" ? a.orcaSessionId : undefined,
          ) ??
          extractOrcaSessionId(address) ??
          extractOrcaSessionId(typeof a.paneKey === "string" ? a.paneKey : undefined);
        const paneKey =
          typeof a.paneKey === "string" && a.paneKey.trim()
            ? a.paneKey.trim()
            : undefined;
        if (!address && !orcaSessionId && !paneKey) continue;

        const surface: LaunchSurface =
          address.startsWith("orca_session_id:") ||
          address.startsWith("structured-agent-session-") ||
          paneKey?.startsWith("structured-agent-session-")
            ? "chat"
            : "terminal";
        const state = normalizeAgentState(a.state);
        const statusMessage =
          summarizeAgentMessage(a.programStatus?.message) ??
          summarizeAgentMessage(a.lastAssistantMessage);
        const updatedAt =
          typeof a.updatedAt === "number" && Number.isFinite(a.updatedAt)
            ? a.updatedAt
            : typeof a.programStatus?.observedAt === "number" &&
                Number.isFinite(a.programStatus.observedAt)
              ? a.programStatus.observedAt
              : Date.now();

        agents.push({
          address:
            address ||
            (orcaSessionId ? `orca_session_id:${orcaSessionId}` : paneKey ?? ""),
          ...(orcaSessionId ? { orcaSessionId } : {}),
          ...(paneKey ? { paneKey } : {}),
          state,
          agent:
            typeof a.agentType === "string" && a.agentType.trim()
              ? a.agentType.trim()
              : "agent",
          ...(typeof a.prompt === "string" && a.prompt.trim()
            ? { prompt: a.prompt }
            : {}),
          ...(typeof a.toolName === "string" && a.toolName.trim()
            ? { toolName: a.toolName.trim() }
            : {}),
          ...(statusMessage ? { statusMessage } : {}),
          ...(a.interrupted === true
            ? { interrupted: true, outcome: "interruption" }
            : {}),
          ...(typeof a.hasLivePty === "boolean"
            ? { hasLivePty: a.hasLivePty }
            : {}),
          surface,
          ...(wtId ? { worktreeId: wtId } : {}),
          workspaceName: wtName,
          ...(wtPath ? { projectPath: wtPath } : {}),
          ...(wtBranch ? { branch: wtBranch } : {}),
          ...(typeof a.stateStartedAt === "number" &&
          Number.isFinite(a.stateStartedAt)
            ? { stateStartedAt: a.stateStartedAt }
            : {}),
          updatedAt,
        });
      }
    }

    return { orcaReachable: true, agents };
  } catch {
    return { orcaReachable: false, agents: [] };
  }
}

export async function fetchLiveOrcaAgents(
  options?: { fresh?: boolean },
): Promise<LiveOrcaAgentsResult> {
  const now = Date.now();
  if (
    !options?.fresh &&
    cachedLiveAgents &&
    now - cachedLiveAgents.at < LIVE_AGENTS_CACHE_TTL_MS
  ) {
    return cachedLiveAgents.value;
  }
  if (!inFlightLiveAgents) {
    inFlightLiveAgents = fetchLiveOrcaAgentsUncached()
      .then((value) => {
        cachedLiveAgents = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        inFlightLiveAgents = null;
      });
  }
  return inFlightLiveAgents;
}

export async function getLiveAgentDispatches(
  plannerFilePath = getDefaultDataFilePath(),
  options?: { fresh?: boolean },
): Promise<AgentDispatchesResponse> {
  const [storeResult, dispatchStore, live] = await Promise.all([
    readPlannerStore(plannerFilePath).catch(() => null),
    readDispatchStore(plannerFilePath),
    fetchLiveOrcaAgents(options),
  ]);

  const tasks = storeResult ? buildModel(storeResult.envelope.data).tasks : [];
  const now = Date.now();
  const reconciled = reconcileAgentDispatches({
    persisted: dispatchStore.dispatches,
    dismissedKeys: dispatchStore.dismissedKeys,
    liveAgents: live.agents,
    orcaReachable: live.orcaReachable,
    tasks,
    now,
  });

  if (reconciled.persistedChanged) {
    await saveReconciledDispatches(
      (latest) => {
        const latestRec = reconcileAgentDispatches({
          persisted: latest.dispatches,
          dismissedKeys: latest.dismissedKeys,
          liveAgents: live.agents,
          orcaReachable: live.orcaReachable,
          tasks,
          now,
        });
        return {
          dispatches: latestRec.nextPersisted,
          changed: latestRec.persistedChanged,
        };
      },
      plannerFilePath,
    ).catch(() => {
      // Never fail status polling if background persistence lock contends.
    });
  }

  return {
    dispatches: reconciled.merged,
    orcaReachable: live.orcaReachable,
    updatedAt: new Date(now).toISOString(),
  };
}

function formatSelectorForWorktree(wtId: string): string {
  if (
    wtId.startsWith("identity:") ||
    wtId.startsWith("folder:") ||
    wtId.startsWith("id:") ||
    wtId.startsWith("path:")
  ) {
    return wtId;
  }
  if (wtId.includes("::")) return `id:${wtId}`;
  return wtId;
}

const LINUX_RAISE_ORCA_X11_SCRIPT = `
import ctypes, sys

x11 = ctypes.CDLL("libX11.so.6")
x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
x11.XDefaultRootWindow.restype = ctypes.c_ulong
x11.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
x11.XInternAtom.restype = ctypes.c_ulong
x11.XGetWindowProperty.argtypes = [
    ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong,
    ctypes.c_long, ctypes.c_long, ctypes.c_int, ctypes.c_ulong,
    ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_int),
    ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_ulong),
    ctypes.POINTER(ctypes.c_void_p),
]
x11.XGetWindowProperty.restype = ctypes.c_int
x11.XSendEvent.argtypes = [
    ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long, ctypes.c_void_p
]
x11.XSendEvent.restype = ctypes.c_int
x11.XMapRaised.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
x11.XMapRaised.restype = ctypes.c_int
x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
x11.XSync.restype = ctypes.c_int
x11.XFree.argtypes = [ctypes.c_void_p]
x11.XCloseDisplay.argtypes = [ctypes.c_void_p]

class XClientMessageEvent(ctypes.Structure):
    _fields_ = [
        ("type", ctypes.c_int),
        ("serial", ctypes.c_ulong),
        ("send_event", ctypes.c_int),
        ("display", ctypes.c_void_p),
        ("window", ctypes.c_ulong),
        ("message_type", ctypes.c_ulong),
        ("format", ctypes.c_int),
        ("data", ctypes.c_long * 5),
        ("_pad", ctypes.c_long * 16),
    ]

dpy = x11.XOpenDisplay(None)
if not dpy:
    sys.exit(2)

try:
    root = x11.XDefaultRootWindow(dpy)
    a_client_list = x11.XInternAtom(dpy, b"_NET_CLIENT_LIST_STACKING", 0)
    a_client_list_fallback = x11.XInternAtom(dpy, b"_NET_CLIENT_LIST", 0)
    a_wm_class = x11.XInternAtom(dpy, b"WM_CLASS", 0)
    a_active = x11.XInternAtom(dpy, b"_NET_ACTIVE_WINDOW", 0)
    a_wm_desktop = x11.XInternAtom(dpy, b"_NET_WM_DESKTOP", 0)
    a_cur_desktop = x11.XInternAtom(dpy, b"_NET_CURRENT_DESKTOP", 0)

    def get_prop(win, atom, max_len=4096):
        actual_type = ctypes.c_ulong()
        actual_fmt = ctypes.c_int()
        nitems = ctypes.c_ulong()
        bytes_after = ctypes.c_ulong()
        prop = ctypes.c_void_p()
        rc = x11.XGetWindowProperty(
            dpy, win, atom, 0, max_len, 0, 0,
            ctypes.byref(actual_type), ctypes.byref(actual_fmt),
            ctypes.byref(nitems), ctypes.byref(bytes_after), ctypes.byref(prop)
        )
        if rc != 0 or not prop.value:
            return None
        try:
            if actual_fmt.value == 32:
                return list((ctypes.c_ulong * nitems.value).from_address(prop.value))
            if actual_fmt.value == 8:
                return ctypes.string_at(prop.value, nitems.value)
            return None
        finally:
            x11.XFree(prop)

    wins = get_prop(root, a_client_list) or get_prop(root, a_client_list_fallback) or []
    target = None
    for w in reversed(wins):
        cls_raw = get_prop(w, a_wm_class, 256)
        if not isinstance(cls_raw, bytes):
            continue
        parts = [p.decode("utf-8", "ignore").lower() for p in cls_raw.split(b"\\x00") if p]
        if any(p in ("orca", "orca-ide") for p in parts):
            target = w
            break

    if not target:
        sys.exit(3)

    mask = (1 << 20) | (1 << 19)  # SubstructureRedirectMask | SubstructureNotifyMask
    cur_desk = get_prop(root, a_cur_desktop, 1)
    win_desk = get_prop(target, a_wm_desktop, 1)
    if (
        isinstance(cur_desk, list) and cur_desk and
        isinstance(win_desk, list) and win_desk and
        win_desk[0] != 0xFFFFFFFF and win_desk[0] != cur_desk[0]
    ):
        desk_ev = XClientMessageEvent()
        desk_ev.type = 33
        desk_ev.window = root
        desk_ev.message_type = a_cur_desktop
        desk_ev.format = 32
        desk_ev.data[0] = win_desk[0]
        desk_ev.data[1] = 0
        x11.XSendEvent(dpy, root, 0, mask, ctypes.byref(desk_ev))

    active_prop = get_prop(root, a_active, 1)
    active_win = active_prop[0] if isinstance(active_prop, list) and active_prop else 0

    ev = XClientMessageEvent()
    ev.type = 33  # ClientMessage
    ev.window = target
    ev.message_type = a_active
    ev.format = 32
    ev.data[0] = 2  # source indication: pager/taskbar (avoids focus-stealing block)
    ev.data[1] = 0  # CurrentTime
    ev.data[2] = active_win
    x11.XSendEvent(dpy, root, 0, mask, ctypes.byref(ev))
    x11.XMapRaised(dpy, target)
    x11.XSync(dpy, 0)
    print("RAISED")
finally:
    x11.XCloseDisplay(dpy)
`;

async function resolveLinuxX11Env(): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (!env.DISPLAY) {
    env.DISPLAY = ":0";
  }
  if (!env.XAUTHORITY) {
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    const candidates = [
      ...(uid !== null ? [`/run/user/${uid}/gdm/Xauthority`] : []),
      path.join(os.homedir(), ".Xauthority"),
    ];
    for (const candidate of candidates) {
      try {
        await fs.access(candidate);
        env.XAUTHORITY = candidate;
        break;
      } catch {
        // Try next candidate.
      }
    }
  }
  return env;
}

export async function raiseOrcaDesktopWindow(): Promise<boolean> {
  if (process.platform === "darwin") {
    try {
      await execFileAsync("open", ["-a", "Orca"], { timeout: 3_000 });
      return true;
    } catch {
      return false;
    }
  }

  if (process.platform === "linux") {
    const env = await resolveLinuxX11Env();
    for (const pyBin of ["/usr/bin/python3", "python3"]) {
      try {
        const { stdout } = await execFileAsync(
          pyBin,
          ["-c", LINUX_RAISE_ORCA_X11_SCRIPT],
          { timeout: 3_000, env },
        );
        if (stdout.includes("RAISED")) {
          return true;
        }
      } catch {
        // Try next python binary or fallback.
      }
    }

    try {
      await execFileAsync("wmctrl", ["-x", "-a", "orca"], {
        timeout: 2_500,
        env,
      });
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

function isTerminalPaneKey(paneKey?: string): boolean {
  const trimmed = paneKey?.trim() ?? "";
  return Boolean(
    trimmed &&
      !trimmed.startsWith("structured-agent-session-") &&
      trimmed.includes(":"),
  );
}

async function resolveTerminalHandleFromOrca(params: {
  paneKey?: string;
  orcaSessionId?: string;
  worktreeSelector?: string;
  excludeHandle?: string;
}): Promise<{
  handle?: string;
  worktreeId?: string;
  kind?: "chat" | "terminal";
}> {
  let paneKey = params.paneKey?.trim() || undefined;
  let discoveredWorktreeId: string | undefined;
  let discoveredKind: "chat" | "terminal" | undefined;

  const cleanSid = stripSessionPrefix(params.orcaSessionId);
  if (cleanSid && !isTerminalPaneKey(paneKey)) {
    try {
      const showRes = await runOrcaJson(
        ["agent", "show", `orca_session_id:${cleanSid}`],
        6_000,
      );
      const result = showRes.result as
        | {
            kind?: string;
            places?: Array<{
              kind?: string;
              paneKey?: string;
              worktreeId?: string;
            }>;
          }
        | undefined;
      if (result?.kind === "chat" || result?.kind === "terminal") {
        discoveredKind = result.kind;
      }
      const places = result?.places ?? [];
      const terminalPlace = places.find(
        (p) => p.kind === "terminal" && isTerminalPaneKey(p.paneKey),
      );
      const primaryPlace = terminalPlace ?? places[0];
      if (primaryPlace?.worktreeId?.trim()) {
        discoveredWorktreeId = primaryPlace.worktreeId.trim();
      }
      if (primaryPlace?.kind === "chat" || primaryPlace?.kind === "terminal") {
        discoveredKind = primaryPlace.kind;
      }
      if (terminalPlace?.paneKey?.trim()) {
        paneKey = terminalPlace.paneKey.trim();
      }
    } catch {
      // Ignore agent show failures; caller will fall back to worktree activate.
    }
  }

  if (!isTerminalPaneKey(paneKey) || discoveredKind === "chat") {
    return {
      ...(discoveredWorktreeId ? { worktreeId: discoveredWorktreeId } : {}),
      ...(discoveredKind ? { kind: discoveredKind } : {}),
    };
  }

  const lookupInTerminalList = async (
    wtSelector?: string,
  ): Promise<string | undefined> => {
    const args = ["terminal", "list", "--limit", "200"];
    if (wtSelector) args.push("--worktree", wtSelector);
    const listRes = await runOrcaJson(args, 6_000);
    const terminals = (
      listRes.result as
        | {
            terminals?: Array<{
              handle?: string;
              tabId?: string;
              leafId?: string;
            }>;
          }
        | undefined
    )?.terminals;
    for (const t of terminals ?? []) {
      const handle = typeof t.handle === "string" ? t.handle.trim() : "";
      const tabId = typeof t.tabId === "string" ? t.tabId.trim() : "";
      const leafId = typeof t.leafId === "string" ? t.leafId.trim() : "";
      if (
        handle.startsWith("term_") &&
        handle !== params.excludeHandle &&
        tabId &&
        leafId &&
        `${tabId}:${leafId}` === paneKey
      ) {
        return handle;
      }
    }
    return undefined;
  };

  const wtSel =
    (discoveredWorktreeId ? formatSelectorForWorktree(discoveredWorktreeId) : undefined) ??
    params.worktreeSelector;

  try {
    const scoped = wtSel
      ? await lookupInTerminalList(wtSel).catch(() => undefined)
      : undefined;
    const handle =
      scoped ?? (await lookupInTerminalList(undefined).catch(() => undefined));
    return {
      ...(handle ? { handle } : {}),
      ...(discoveredWorktreeId ? { worktreeId: discoveredWorktreeId } : {}),
      ...(discoveredKind ? { kind: discoveredKind } : {}),
    };
  } catch {
    return {
      ...(discoveredWorktreeId ? { worktreeId: discoveredWorktreeId } : {}),
      ...(discoveredKind ? { kind: discoveredKind } : {}),
    };
  }
}

export interface FocusOrcaAgentInput {
  handle?: string;
  orcaSessionId?: string;
  paneKey?: string;
  worktreeId?: string;
  projectPath?: string;
  surface?: LaunchSurface;
  raiseWindow?: boolean;
}

export interface FocusOrcaAgentResult {
  ok: true;
  method: "terminal" | "worktree" | "window";
  windowRaised: boolean;
  note?: string;
}

export async function focusOrcaAgent(
  input: FocusOrcaAgentInput,
): Promise<FocusOrcaAgentResult> {
  const handle = input.handle?.trim() ?? "";
  const paneKey = input.paneKey?.trim() ?? "";
  const orcaSessionId =
    stripSessionPrefix(input.orcaSessionId) ??
    extractOrcaSessionId(handle) ??
    extractOrcaSessionId(paneKey);
  const shouldRaise = input.raiseWindow !== false;

  const wtId = input.worktreeId?.trim() ?? "";
  const projPath = input.projectPath?.trim() ?? "";
  const initialWtSelector = wtId
    ? formatSelectorForWorktree(wtId)
    : projPath
      ? `path:${path.resolve(expandHome(projPath))}`
      : undefined;

  let failedDirectHandle: string | undefined;
  if (handle.startsWith("term_")) {
    try {
      await runOrcaJson(["terminal", "switch", "--terminal", handle], 8_000);
      const windowRaised = shouldRaise ? await raiseOrcaDesktopWindow() : false;
      return { ok: true, method: "terminal", windowRaised };
    } catch {
      failedDirectHandle = handle;
      // Fallback to resolving fresh handle by paneKey/orcaSessionId or activating worktree.
    }
  }

  let discoveredWorktreeId: string | undefined;
  if (input.surface !== "chat") {
    const resolved = await resolveTerminalHandleFromOrca({
      paneKey: paneKey || undefined,
      orcaSessionId,
      worktreeSelector: initialWtSelector,
      excludeHandle: failedDirectHandle,
    });
    discoveredWorktreeId = resolved.worktreeId;
    if (resolved.handle) {
      try {
        await runOrcaJson(
          ["terminal", "switch", "--terminal", resolved.handle],
          8_000,
        );
        const windowRaised = shouldRaise ? await raiseOrcaDesktopWindow() : false;
        return { ok: true, method: "terminal", windowRaised };
      } catch {
        // Fall through to worktree activation.
      }
    }
  }

  const selectors: string[] = [];
  const pushSelector = (sel: string) => {
    if (sel && !selectors.includes(sel)) selectors.push(sel);
  };
  if (discoveredWorktreeId) {
    pushSelector(formatSelectorForWorktree(discoveredWorktreeId));
  }
  if (wtId) pushSelector(formatSelectorForWorktree(wtId));
  if (projPath) {
    const abs = path.resolve(expandHome(projPath));
    pushSelector(`path:${abs}`);
  }
  // Try Git worktree selectors before `folder:` selectors, since `worktree activate` does not support folders yet.
  selectors.sort((a, b) => {
    const aFolder = a.startsWith("folder:") ? 1 : 0;
    const bFolder = b.startsWith("folder:") ? 1 : 0;
    return aFolder - bFolder;
  });

  let lastError: Error | null = null;
  for (const selector of selectors) {
    try {
      await runOrcaJson(["worktree", "activate", "--worktree", selector], 10_000);
      const windowRaised = shouldRaise ? await raiseOrcaDesktopWindow() : false;
      return { ok: true, method: "worktree", windowRaised };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (lastError && /folder/i.test(lastError.message)) {
    const windowRaised = shouldRaise ? await raiseOrcaDesktopWindow() : false;
    if (windowRaised) {
      return {
        ok: true,
        method: "window",
        windowRaised: true,
        note: "已切到 Orca 窗口（普通文件夹工作区暂不支持 CLI 自动定位，请在 Orca 侧边栏点击对应目录）",
      };
    }
    throw new Error("普通文件夹工作区暂不支持 CLI 直接跳转，请在 Orca 侧边栏切换查看。");
  }
  throw new Error(
    lastError?.message || "未找到对应的 Orca 终端或工作区，可能已被关闭。",
  );
}
