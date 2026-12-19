import type { TaskModel } from "./derive";

export type AgentLiveState = "working" | "blocked" | "waiting" | "done" | "closed";

export interface AgentDispatchRecord {
  id: string;
  /** Orca terminal handle (`term_...`) or chat address (`orca_session_id:...`) */
  handle: string;
  /** Orca session UUID (without `orca_session_id:` prefix) */
  orcaSessionId?: string;
  /** Orca pane identifier (`<tabId>:<leafId>` or `structured-agent-session-...`) */
  paneKey?: string;
  taskId: string;
  taskTitle: string;
  subId?: string;
  subtaskTitle?: string;
  worktreeId?: string;
  workspaceName: string;
  projectPath?: string;
  branch?: string;
  createdBranch?: boolean;
  agent: string;
  model?: string;
  effort?: string;
  surface?: "chat" | "terminal";
  state: AgentLiveState;
  outcome?: string;
  statusMessage?: string;
  toolName?: string;
  isLive: boolean;
  source?: "dispatch" | "discovered";
  launchedAt: number;
  updatedAt: number;
}

export interface AgentDispatchesResponse {
  dispatches: AgentDispatchRecord[];
  orcaReachable: boolean;
  updatedAt: string;
}

export interface LiveOrcaAgentSnapshot {
  address: string;
  orcaSessionId?: string;
  paneKey?: string;
  state: AgentLiveState;
  agent: string;
  prompt?: string;
  toolName?: string;
  statusMessage?: string;
  outcome?: string;
  interrupted?: boolean;
  hasLivePty?: boolean;
  surface: "chat" | "terminal";
  worktreeId?: string;
  workspaceName: string;
  projectPath?: string;
  branch?: string;
  stateStartedAt?: number;
  updatedAt: number;
}

export interface TaskAgentSummary {
  total: number;
  liveCount: number;
  activeCount: number;
  workingCount: number;
  blockedCount: number;
  waitingCount: number;
  doneCount: number;
  closedCount: number;
  primary: AgentDispatchRecord | null;
}

/** Newly launched agents may take a few seconds to appear in `worktree ps`. */
export const DISPATCH_STARTUP_GRACE_MS = 20_000;

export function stripSessionPrefix(raw?: string | null): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("orca_session_id:")) {
    const cleaned = trimmed.slice("orca_session_id:".length).trim();
    return cleaned || undefined;
  }
  if (trimmed.startsWith("structured-agent-session-")) {
    const withoutPrefix = trimmed.slice("structured-agent-session-".length);
    const colonIdx = withoutPrefix.indexOf(":");
    const cleaned = (colonIdx >= 0 ? withoutPrefix.slice(0, colonIdx) : withoutPrefix).trim();
    return cleaned || undefined;
  }
  return trimmed;
}

export function extractOrcaSessionId(raw?: string | null): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (
    trimmed.startsWith("orca_session_id:") ||
    trimmed.startsWith("structured-agent-session-")
  ) {
    return stripSessionPrefix(trimmed);
  }
  return undefined;
}

const MAX_AGENT_TITLE_LENGTH = 120;

export function formatAgentTaskTitle(
  taskTitle: string,
  subtaskTitle?: string | null,
): string {
  const raw = (subtaskTitle?.trim() || taskTitle?.trim() || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!raw) return "";
  if (raw.length <= MAX_AGENT_TITLE_LENGTH) return raw;
  return `${raw.slice(0, MAX_AGENT_TITLE_LENGTH - 1).trimEnd()}…`;
}

export function buildOrcaRenameArgs(input: {
  handle?: string | null;
  orcaSessionId?: string | null;
  surface?: "chat" | "terminal";
  title: string;
}): { kind: "chat" | "terminal"; args: string[] } | null {
  const cleanTitle = input.title.replace(/\s+/g, " ").trim();
  if (!cleanTitle) return null;

  const handle = input.handle?.trim() ?? "";
  if (handle.startsWith("term_")) {
    return {
      kind: "terminal",
      args: ["terminal", "rename", "--terminal", handle, `--title=${cleanTitle}`],
    };
  }

  const isChat =
    input.surface === "chat" ||
    handle.startsWith("orca_session_id:") ||
    handle.startsWith("structured-agent-session-");

  if (isChat) {
    const sessionId =
      stripSessionPrefix(input.orcaSessionId) ??
      extractOrcaSessionId(handle) ??
      (handle ? stripSessionPrefix(handle) : undefined);
    if (!sessionId) return null;
    return {
      kind: "chat",
      args: ["chat", "rename", "--session", sessionId, `--name=${cleanTitle}`],
    };
  }

  return null;
}

export function normalizeAgentState(raw?: string | null): AgentLiveState {
  const val = raw?.trim().toLowerCase() ?? "";
  switch (val) {
    case "working":
    case "running":
    case "in_progress":
    case "in-progress":
      return "working";
    case "blocked":
    case "permission":
    case "needs_input":
    case "needs-input":
      return "blocked";
    case "waiting":
    case "idle":
      return "waiting";
    case "done":
    case "completed":
    case "finished":
      return "done";
    case "closed":
    case "exited":
    case "offline":
      return "closed";
    default:
      return "waiting";
  }
}

export function agentStatePriority(state: AgentLiveState): number {
  switch (state) {
    case "blocked":
      return 5;
    case "working":
      return 4;
    case "waiting":
      return 3;
    case "done":
      return 2;
    case "closed":
      return 1;
  }
}

export function isAgentActiveState(state: AgentLiveState): boolean {
  return state === "working" || state === "blocked";
}

export function getAgentStateLabel(
  state: AgentLiveState,
  outcome?: string,
): string {
  if (state === "done") {
    if (outcome === "failure") return "执行失败";
    if (outcome === "interruption" || outcome === "cancellation") return "已中断";
    return "已完成";
  }
  switch (state) {
    case "working":
      return "执行中";
    case "blocked":
      return "等待确认";
    case "waiting":
      return "空闲";
    case "closed":
      return "已关闭";
  }
}

const AGENT_DISPLAY_NAME: Record<string, string> = {
  antigravity: "Antigravity",
  claude: "Claude",
  "claude-agent-teams": "Claude Teams",
  codex: "Codex",
  gemini: "Gemini",
  opencode: "OpenCode",
  cursor: "Cursor",
};

export function formatAgentLabel(agent: string): string {
  const key = agent.trim().toLowerCase();
  return AGENT_DISPLAY_NAME[key] ?? (agent.trim() || "Agent");
}

export function summarizeAgentMessage(
  raw?: string | null,
  maxLen = 110,
): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  const cleaned = raw
    // Convert markdown links [label](url) -> label
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    // Strip markdown heading markers and list bullets at line starts
    .replace(/(^|\n)\s*#{1,6}\s+/g, "$1")
    // Strip bold/italic/inline-code wrappers
    .replace(/[`*_~]+/g, "")
    // Collapse whitespace
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function formatRelativeTime(ts: number, now = Date.now()): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 15) return "刚刚";
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const dt = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getMonth() + 1}/${dt.getDate()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

export function getDispatchKeys(record: {
  id?: string;
  handle?: string;
  orcaSessionId?: string;
  paneKey?: string;
}): string[] {
  const keys: string[] = [];
  const push = (val?: string) => {
    const trimmed = val?.trim();
    if (trimmed && !keys.includes(trimmed)) keys.push(trimmed);
  };
  push(record.id);
  push(record.handle);
  const sid =
    stripSessionPrefix(record.orcaSessionId) ??
    extractOrcaSessionId(record.handle) ??
    extractOrcaSessionId(record.paneKey);
  if (sid) {
    push(sid);
    push(`orca_session_id:${sid}`);
    push(`structured-agent-session-${sid}`);
  }
  push(record.paneKey);
  return keys;
}

export function dispatchesMatchLiveAgent(
  record: AgentDispatchRecord,
  live: LiveOrcaAgentSnapshot,
): boolean {
  if (record.handle && live.address && record.handle === live.address) {
    return true;
  }
  const recSid =
    stripSessionPrefix(record.orcaSessionId) ??
    extractOrcaSessionId(record.handle) ??
    extractOrcaSessionId(record.paneKey);
  const liveSid =
    stripSessionPrefix(live.orcaSessionId) ??
    extractOrcaSessionId(live.address) ??
    extractOrcaSessionId(live.paneKey);
  if (recSid && liveSid && recSid === liveSid) {
    return true;
  }
  if (record.paneKey && live.paneKey && record.paneKey === live.paneKey) {
    return true;
  }
  return false;
}

export interface ParsedTodoPrompt {
  kind: "task" | "subtask";
  taskTitle: string;
  subtaskTitle?: string;
  lineName?: string;
}

/**
 * Parses prompts created by `buildAgentPrompt` in both newline-delimited and
 * space-collapsed (`orca worktree ps`) forms.
 */
export function parseTodoPromptContext(
  prompt?: string | null,
): ParsedTodoPrompt | null {
  if (!prompt || typeof prompt !== "string") return null;
  const flat = prompt.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  if (!flat.includes("TodoList")) return null;

  if (flat.includes("请帮我完成以下 TodoList 子任务：")) {
    const subMatch =
      /-\s*当前目标子任务：(.+?)(?=\s+-\s*所属父任务：|$)/.exec(flat);
    const taskMatch =
      /-\s*所属父任务：(.+?)(?=\s+-\s*所属工作线：|$)/.exec(flat);
    const lineMatch =
      /-\s*所属工作线：(.+?)(?=\s+-\s*(?:项目背景|父任务进度|计划时间|任务详情|完整子任务上下文|补充要求)：|$)/.exec(
        flat,
      );
    const subtaskTitle = subMatch?.[1]?.trim();
    const taskTitle = taskMatch?.[1]?.trim();
    const lineName = lineMatch?.[1]?.trim();
    if (subtaskTitle && taskTitle) {
      return {
        kind: "subtask",
        taskTitle,
        subtaskTitle,
        ...(lineName ? { lineName } : {}),
      };
    }
  }

  if (flat.includes("请帮我推进以下 TodoList 任务：")) {
    const taskMatch = /-\s*任务标题：(.+?)(?=\s+-\s*所属工作线：|$)/.exec(flat);
    const lineMatch =
      /-\s*所属工作线：(.+?)(?=\s+-\s*(?:项目背景|当前状态|计划时间|子任务清单|补充要求)：|$)/.exec(
        flat,
      );
    const taskTitle = taskMatch?.[1]?.trim();
    const lineName = lineMatch?.[1]?.trim();
    if (taskTitle) {
      return {
        kind: "task",
        taskTitle,
        ...(lineName ? { lineName } : {}),
      };
    }
  }

  return null;
}

export function matchPromptToTask(
  prompt: string | null | undefined,
  tasks: TaskModel[],
): {
  taskId: string;
  taskTitle: string;
  subId?: string;
  subtaskTitle?: string;
} | null {
  const parsed = parseTodoPromptContext(prompt);
  if (!parsed) return null;

  const lineMatches = (t: TaskModel) => {
    if (!parsed.lineName) return true;
    return (
      t.lineName === parsed.lineName ||
      t.lineName.startsWith(parsed.lineName)
    );
  };

  if (parsed.kind === "subtask" && parsed.subtaskTitle) {
    const exactCandidates = tasks.filter(
      (t) =>
        t.title === parsed.taskTitle &&
        lineMatches(t) &&
        t.subtasks.some((s) => s.title === parsed.subtaskTitle),
    );
    const fallbackCandidates =
      exactCandidates.length > 0
        ? exactCandidates
        : tasks.filter(
            (t) =>
              t.title === parsed.taskTitle &&
              t.subtasks.some((s) => s.title === parsed.subtaskTitle),
          );
    if (fallbackCandidates.length !== 1) return null;
    const task = fallbackCandidates[0];
    const sub = task.subtasks.find((s) => s.title === parsed.subtaskTitle);
    if (!sub) return null;
    return {
      taskId: task.id,
      taskTitle: task.title,
      subId: sub.id,
      subtaskTitle: sub.title,
    };
  }

  const exactTasks = tasks.filter(
    (t) => t.title === parsed.taskTitle && lineMatches(t),
  );
  const candidates =
    exactTasks.length > 0
      ? exactTasks
      : tasks.filter((t) => t.title === parsed.taskTitle);
  if (candidates.length !== 1) return null;
  const task = candidates[0];
  return { taskId: task.id, taskTitle: task.title };
}

export function sortAgentDispatches(
  records: AgentDispatchRecord[],
): AgentDispatchRecord[] {
  return [...records].sort((a, b) => {
    const pDiff = agentStatePriority(b.state) - agentStatePriority(a.state);
    if (pDiff !== 0) return pDiff;
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return b.launchedAt - a.launchedAt;
  });
}

export function pickPrimaryDispatch(
  records: AgentDispatchRecord[],
): AgentDispatchRecord | null {
  if (records.length === 0) return null;
  return sortAgentDispatches(records)[0] ?? null;
}

export function summarizeTaskDispatches(
  records: AgentDispatchRecord[],
): TaskAgentSummary {
  let liveCount = 0;
  let workingCount = 0;
  let blockedCount = 0;
  let waitingCount = 0;
  let doneCount = 0;
  let closedCount = 0;
  for (const r of records) {
    if (r.isLive) liveCount += 1;
    switch (r.state) {
      case "working":
        workingCount += 1;
        break;
      case "blocked":
        blockedCount += 1;
        break;
      case "waiting":
        waitingCount += 1;
        break;
      case "done":
        doneCount += 1;
        break;
      case "closed":
        closedCount += 1;
        break;
    }
  }
  return {
    total: records.length,
    liveCount,
    activeCount: workingCount + blockedCount,
    workingCount,
    blockedCount,
    waitingCount,
    doneCount,
    closedCount,
    primary: pickPrimaryDispatch(records),
  };
}

export function reconcileAgentDispatches(params: {
  persisted: AgentDispatchRecord[];
  dismissedKeys: string[];
  liveAgents: LiveOrcaAgentSnapshot[];
  orcaReachable: boolean;
  tasks: TaskModel[];
  now?: number;
}): {
  merged: AgentDispatchRecord[];
  nextPersisted: AgentDispatchRecord[];
  persistedChanged: boolean;
} {
  const {
    persisted,
    dismissedKeys,
    liveAgents,
    orcaReachable,
    tasks,
    now = Date.now(),
  } = params;

  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const dismissedSet = new Set(dismissedKeys);
  const matchedLiveIndexes = new Set<number>();

  let persistedChanged = false;
  const nextPersisted: AgentDispatchRecord[] = [];
  const merged: AgentDispatchRecord[] = [];

  for (const rec of persisted) {
    const liveIdx = orcaReachable
      ? liveAgents.findIndex(
          (live, idx) =>
            !matchedLiveIndexes.has(idx) && dispatchesMatchLiveAgent(rec, live),
        )
      : -1;

    let updated = rec;
    if (liveIdx >= 0) {
      matchedLiveIndexes.add(liveIdx);
      const live = liveAgents[liveIdx];
      const nextSid = live.orcaSessionId ?? rec.orcaSessionId;
      const nextPane = live.paneKey ?? rec.paneKey;
      const nextWorktreeId = live.worktreeId ?? rec.worktreeId;
      const nextWorkspaceName = live.workspaceName || rec.workspaceName;
      const nextProjectPath = live.projectPath ?? rec.projectPath;
      const nextBranch = live.branch ?? rec.branch;
      const nextSurface = live.surface ?? rec.surface;
      const nextOutcome = live.outcome ?? (live.interrupted ? "interruption" : rec.outcome);
      const nextStatusMessage = live.statusMessage ?? rec.statusMessage;
      const nextToolName = live.state === "working" ? live.toolName : undefined;
      const nextUpdatedAt = Math.max(rec.updatedAt, live.updatedAt || rec.updatedAt);

      const candidate: AgentDispatchRecord = {
        ...rec,
        handle: live.address || rec.handle,
        ...(nextSid ? { orcaSessionId: nextSid } : {}),
        ...(nextPane ? { paneKey: nextPane } : {}),
        ...(nextWorktreeId ? { worktreeId: nextWorktreeId } : {}),
        workspaceName: nextWorkspaceName,
        ...(nextProjectPath ? { projectPath: nextProjectPath } : {}),
        ...(nextBranch ? { branch: nextBranch } : {}),
        ...(nextSurface ? { surface: nextSurface } : {}),
        state: live.state,
        ...(nextOutcome ? { outcome: nextOutcome } : {}),
        ...(nextStatusMessage ? { statusMessage: nextStatusMessage } : {}),
        ...(nextToolName ? { toolName: nextToolName } : {}),
        isLive: true,
        updatedAt: nextUpdatedAt,
      };
      if (
        candidate.state !== rec.state ||
        candidate.orcaSessionId !== rec.orcaSessionId ||
        candidate.paneKey !== rec.paneKey ||
        candidate.worktreeId !== rec.worktreeId ||
        candidate.outcome !== rec.outcome ||
        candidate.statusMessage !== rec.statusMessage ||
        candidate.isLive !== rec.isLive
      ) {
        persistedChanged = true;
      }
      updated = candidate;
    } else if (orcaReachable) {
      const withinGrace =
        rec.state === "working" && now - rec.launchedAt < DISPATCH_STARTUP_GRACE_MS;
      if (!withinGrace) {
        const nextState: AgentLiveState =
          rec.state === "done" ? "done" : "closed";
        const nextToolName = undefined;
        if (rec.state !== nextState || rec.isLive !== false || rec.toolName !== undefined) {
          persistedChanged = true;
          updated = {
            ...rec,
            state: nextState,
            isLive: false,
            toolName: nextToolName,
            updatedAt: rec.state !== nextState ? now : rec.updatedAt,
          };
        }
      }
    }

    nextPersisted.push(updated);

    const task = taskById.get(updated.taskId);
    if (!task) continue;
    const sub = updated.subId
      ? task.subtasks.find((s) => s.id === updated.subId)
      : undefined;
    if (updated.subId && !sub) continue;

    merged.push({
      ...updated,
      taskTitle: task.title,
      ...(sub ? { subtaskTitle: sub.title } : {}),
    });
  }

  // Auto-discover live Orca agents whose prompt matches a current TodoList task/subtask.
  if (orcaReachable) {
    for (let i = 0; i < liveAgents.length; i++) {
      if (matchedLiveIndexes.has(i)) continue;
      const live = liveAgents[i];
      const liveKeys = getDispatchKeys({
        id: live.address || live.orcaSessionId || live.paneKey,
        handle: live.address,
        orcaSessionId: live.orcaSessionId,
        paneKey: live.paneKey,
      });
      if (liveKeys.some((k) => dismissedSet.has(k))) continue;

      const matched = matchPromptToTask(live.prompt, tasks);
      if (!matched) continue;

      const handle =
        live.address ||
        (live.orcaSessionId ? `orca_session_id:${live.orcaSessionId}` : "") ||
        live.paneKey ||
        `live-${i}`;
      merged.push({
        id: handle,
        handle,
        ...(live.orcaSessionId ? { orcaSessionId: live.orcaSessionId } : {}),
        ...(live.paneKey ? { paneKey: live.paneKey } : {}),
        taskId: matched.taskId,
        taskTitle: matched.taskTitle,
        ...(matched.subId
          ? { subId: matched.subId, subtaskTitle: matched.subtaskTitle }
          : {}),
        ...(live.worktreeId ? { worktreeId: live.worktreeId } : {}),
        workspaceName: live.workspaceName,
        ...(live.projectPath ? { projectPath: live.projectPath } : {}),
        ...(live.branch ? { branch: live.branch } : {}),
        agent: live.agent,
        surface: live.surface,
        state: live.state,
        ...(live.outcome
          ? { outcome: live.outcome }
          : live.interrupted
            ? { outcome: "interruption" }
            : {}),
        ...(live.statusMessage ? { statusMessage: live.statusMessage } : {}),
        ...(live.state === "working" && live.toolName
          ? { toolName: live.toolName }
          : {}),
        isLive: true,
        source: "discovered",
        launchedAt: live.stateStartedAt ?? live.updatedAt,
        updatedAt: live.updatedAt,
      });
    }
  }

  return {
    merged: sortAgentDispatches(merged),
    nextPersisted,
    persistedChanged,
  };
}
