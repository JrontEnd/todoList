import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  extractOrcaSessionId,
  getDispatchKeys,
  normalizeAgentState,
  stripSessionPrefix,
  type AgentDispatchRecord,
} from "./agentDispatches";
import { expandHome, getDefaultDataFilePath } from "./plannerStorage";

export interface AgentDispatchesEnvelope {
  schemaVersion: 1;
  revision: number;
  updatedAt: string;
  dispatches: AgentDispatchRecord[];
  dismissedKeys: string[];
}

const MAX_PERSISTED_DISPATCHES = 100;
const MAX_DISMISSED_KEYS = 200;
const LOCK_TIMEOUT_MS = 4000;
const STALE_LOCK_DEAD_PID_MS = 15_000;
const STALE_LOCK_FORCE_MS = 60_000;

function dispatchStorePaths(plannerFilePath = getDefaultDataFilePath()) {
  const resolved = path.resolve(expandHome(plannerFilePath));
  const dir = path.dirname(resolved);
  return {
    dir,
    mainPath: path.join(dir, "agent-dispatches.json"),
    lastGoodPath: path.join(dir, "agent-dispatches.last-good.json"),
    lockPath: path.join(dir, ".agent-dispatches.lock"),
  };
}

function emptyEnvelope(): AgentDispatchesEnvelope {
  return {
    schemaVersion: 1,
    revision: 0,
    updatedAt: "",
    dispatches: [],
    dismissedKeys: [],
  };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withDispatchLock<T>(
  plannerFilePath: string,
  fn: () => Promise<T>,
): Promise<T> {
  const { dir, lockPath } = dispatchStorePaths(plannerFilePath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });

  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  while (true) {
    try {
      const fh = await fs.open(/*turbopackIgnore: true*/ lockPath, "wx", 0o600);
      try {
        await fh.writeFile(
          JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
          "utf8",
        );
      } finally {
        await fh.close();
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      try {
        const raw = await fs.readFile(/*turbopackIgnore: true*/ lockPath, "utf8");
        const info = JSON.parse(raw) as { pid?: number; createdAt?: number };
        const age =
          Date.now() - (typeof info.createdAt === "number" ? info.createdAt : 0);
        const dead = typeof info.pid === "number" ? !isPidAlive(info.pid) : true;
        if ((dead && age > STALE_LOCK_DEAD_PID_MS) || age > STALE_LOCK_FORCE_MS) {
          await fs.unlink(lockPath).catch(() => {});
          continue;
        }
      } catch {
        const st = await fs.stat(/*turbopackIgnore: true*/ lockPath).catch(() => null);
        if (st && Date.now() - st.mtimeMs > STALE_LOCK_DEAD_PID_MS) {
          await fs.unlink(lockPath).catch(() => {});
          continue;
        }
      }
      if (Date.now() >= deadline) {
        throw new Error("关联 Agent 状态文件锁超时，请稍后重试");
      }
      await sleep(20 + Math.floor(Math.random() * 35));
    }
  }

  try {
    return await fn();
  } finally {
    await fs.unlink(lockPath).catch(() => {});
  }
}

async function atomicWriteJson(targetPath: string, value: unknown): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`,
  );
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const fh = await fs.open(tmpPath, "w", 0o600);
  try {
    await fh.writeFile(text, "utf8");
    await fh.sync();
  } catch (err) {
    await fh.close().catch(() => {});
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
  await fh.close();
  try {
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

function parseDispatchRecord(raw: unknown): AgentDispatchRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const handle =
    (typeof r.handle === "string" && r.handle.trim()) ||
    (typeof r.terminalId === "string" && r.terminalId.trim()) ||
    "";
  const taskId = typeof r.taskId === "string" ? r.taskId.trim() : "";
  const taskTitle = typeof r.taskTitle === "string" ? r.taskTitle : "";
  const agent = typeof r.agent === "string" ? r.agent.trim() : "";
  if (!handle || !taskId || !agent) return null;

  const id = (typeof r.id === "string" && r.id.trim()) || handle;
  const rawState =
    typeof r.state === "string"
      ? r.state
      : typeof r.agentState === "string"
        ? r.agentState
        : "waiting";
  const state = normalizeAgentState(rawState);
  const launchedAt =
    typeof r.launchedAt === "number" && Number.isFinite(r.launchedAt)
      ? r.launchedAt
      : Date.now();
  const updatedAt =
    typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt)
      ? r.updatedAt
      : launchedAt;
  const orcaSessionId =
    stripSessionPrefix(
      typeof r.orcaSessionId === "string" ? r.orcaSessionId : undefined,
    ) ??
    extractOrcaSessionId(handle) ??
    extractOrcaSessionId(typeof r.paneKey === "string" ? r.paneKey : undefined);
  const surface =
    r.surface === "chat" || r.surface === "terminal"
      ? r.surface
      : handle.startsWith("orca_session_id:") ||
          handle.startsWith("structured-agent-session-")
        ? "chat"
        : undefined;

  return {
    id,
    handle,
    ...(orcaSessionId ? { orcaSessionId } : {}),
    ...(typeof r.paneKey === "string" && r.paneKey.trim()
      ? { paneKey: r.paneKey.trim() }
      : {}),
    taskId,
    taskTitle,
    ...(typeof r.subId === "string" && r.subId.trim()
      ? { subId: r.subId.trim() }
      : {}),
    ...(typeof r.subtaskTitle === "string" && r.subtaskTitle
      ? { subtaskTitle: r.subtaskTitle }
      : {}),
    ...(typeof r.worktreeId === "string" && r.worktreeId.trim()
      ? { worktreeId: r.worktreeId.trim() }
      : typeof r.workspaceId === "string" && r.workspaceId.trim()
        ? { worktreeId: r.workspaceId.trim() }
        : {}),
    workspaceName:
      typeof r.workspaceName === "string" && r.workspaceName.trim()
        ? r.workspaceName.trim()
        : typeof r.projectPath === "string" && r.projectPath.trim()
          ? path.basename(r.projectPath.trim()) || r.projectPath.trim()
          : "Orca",
    ...(typeof r.projectPath === "string" && r.projectPath.trim()
      ? { projectPath: r.projectPath.trim() }
      : {}),
    ...(typeof r.branch === "string" && r.branch.trim()
      ? { branch: r.branch.trim() }
      : {}),
    ...(typeof r.createdBranch === "boolean"
      ? { createdBranch: r.createdBranch }
      : {}),
    agent,
    ...(typeof r.model === "string" && r.model.trim()
      ? { model: r.model.trim() }
      : {}),
    ...(typeof r.effort === "string" && r.effort.trim()
      ? { effort: r.effort.trim() }
      : {}),
    ...(surface ? { surface } : {}),
    state,
    ...(typeof r.outcome === "string" && r.outcome.trim()
      ? { outcome: r.outcome.trim() }
      : {}),
    ...(typeof r.statusMessage === "string" && r.statusMessage.trim()
      ? { statusMessage: r.statusMessage.trim() }
      : {}),
    ...(typeof r.toolName === "string" && r.toolName.trim()
      ? { toolName: r.toolName.trim() }
      : {}),
    isLive: typeof r.isLive === "boolean" ? r.isLive : state !== "closed",
    source: r.source === "discovered" ? "discovered" : "dispatch",
    launchedAt,
    updatedAt,
  };
}

function parseEnvelopeText(raw: string): AgentDispatchesEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.schemaVersion !== 1) return null;
    if (
      typeof obj.revision !== "number" ||
      !Number.isInteger(obj.revision) ||
      obj.revision < 0
    ) {
      return null;
    }
    if (!Array.isArray(obj.dispatches)) return null;
    const dispatches: AgentDispatchRecord[] = [];
    for (const item of obj.dispatches) {
      const rec = parseDispatchRecord(item);
      if (rec) dispatches.push(rec);
    }
    const dismissedKeys = Array.isArray(obj.dismissedKeys)
      ? obj.dismissedKeys.filter(
          (k): k is string => typeof k === "string" && k.trim().length > 0,
        )
      : [];
    return {
      schemaVersion: 1,
      revision: obj.revision,
      updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : "",
      dispatches: dispatches.slice(0, MAX_PERSISTED_DISPATCHES),
      dismissedKeys: dismissedKeys.slice(-MAX_DISMISSED_KEYS),
    };
  } catch {
    return null;
  }
}

async function readDispatchStoreUnlocked(
  plannerFilePath: string,
): Promise<AgentDispatchesEnvelope> {
  const { mainPath, lastGoodPath } = dispatchStorePaths(plannerFilePath);
  for (const candidate of [mainPath, lastGoodPath]) {
    const raw = await fs.readFile(/*turbopackIgnore: true*/ candidate, "utf8").catch(() => null);
    if (raw === null) continue;
    const parsed = parseEnvelopeText(raw);
    if (parsed) return parsed;
  }
  return emptyEnvelope();
}

export async function readDispatchStore(
  plannerFilePath = getDefaultDataFilePath(),
): Promise<AgentDispatchesEnvelope> {
  return readDispatchStoreUnlocked(plannerFilePath);
}

export async function recordAgentDispatch(
  record: AgentDispatchRecord,
  plannerFilePath = getDefaultDataFilePath(),
): Promise<AgentDispatchesEnvelope> {
  return withDispatchLock(plannerFilePath, async () => {
    const paths = dispatchStorePaths(plannerFilePath);
    const current = await readDispatchStoreUnlocked(plannerFilePath);
    const recKeys = new Set(getDispatchKeys(record));

    const filtered = current.dispatches.filter(
      (d) => !getDispatchKeys(d).some((k) => recKeys.has(k)),
    );
    const nextDispatches = [record, ...filtered].slice(
      0,
      MAX_PERSISTED_DISPATCHES,
    );
    const nextDismissed = current.dismissedKeys.filter((k) => !recKeys.has(k));
    const nextEnvelope: AgentDispatchesEnvelope = {
      schemaVersion: 1,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
      dispatches: nextDispatches,
      dismissedKeys: nextDismissed,
    };
    await atomicWriteJson(paths.mainPath, nextEnvelope);
    await atomicWriteJson(paths.lastGoodPath, nextEnvelope);
    return nextEnvelope;
  });
}

export async function saveReconciledDispatches(
  updater: (
    current: AgentDispatchesEnvelope,
  ) => { dispatches: AgentDispatchRecord[]; changed: boolean },
  plannerFilePath = getDefaultDataFilePath(),
): Promise<AgentDispatchesEnvelope> {
  return withDispatchLock(plannerFilePath, async () => {
    const paths = dispatchStorePaths(plannerFilePath);
    const current = await readDispatchStoreUnlocked(plannerFilePath);
    const { dispatches, changed } = updater(current);
    if (!changed) return current;
    const nextEnvelope: AgentDispatchesEnvelope = {
      schemaVersion: 1,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
      dispatches: dispatches.slice(0, MAX_PERSISTED_DISPATCHES),
      dismissedKeys: current.dismissedKeys,
    };
    await atomicWriteJson(paths.mainPath, nextEnvelope);
    await atomicWriteJson(paths.lastGoodPath, nextEnvelope);
    return nextEnvelope;
  });
}

export async function dismissAgentDispatch(
  keysToDismiss: string[],
  plannerFilePath = getDefaultDataFilePath(),
): Promise<AgentDispatchesEnvelope> {
  const cleaned = [...new Set(keysToDismiss.map((k) => k.trim()).filter(Boolean))];
  if (cleaned.length === 0) return readDispatchStore(plannerFilePath);

  return withDispatchLock(plannerFilePath, async () => {
    const paths = dispatchStorePaths(plannerFilePath);
    const current = await readDispatchStoreUnlocked(plannerFilePath);
    const keySet = new Set(cleaned);

    const extraKeys: string[] = [...cleaned];
    const remaining: AgentDispatchRecord[] = [];
    for (const d of current.dispatches) {
      const dKeys = getDispatchKeys(d);
      if (dKeys.some((k) => keySet.has(k))) {
        extraKeys.push(...dKeys);
      } else {
        remaining.push(d);
      }
    }

    const dismissedSet = new Set([...current.dismissedKeys, ...extraKeys]);
    const nextEnvelope: AgentDispatchesEnvelope = {
      schemaVersion: 1,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
      dispatches: remaining,
      dismissedKeys: [...dismissedSet].slice(-MAX_DISMISSED_KEYS),
    };
    await atomicWriteJson(paths.mainPath, nextEnvelope);
    await atomicWriteJson(paths.lastGoodPath, nextEnvelope);
    return nextEnvelope;
  });
}
