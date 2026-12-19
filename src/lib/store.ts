import { useSyncExternalStore } from "react";
import {
  applyPlannerOperation,
  createEmptyPlannerData,
  newId,
  validatePlannerData,
  type NewTaskInput,
  type PlannerOperation,
} from "./plannerOps";
import type { TaskDropPlacement } from "./taskDrag";
import type { PlannerData, Status } from "./types";

export type { NewTaskInput };

const LEGACY_STORAGE_KEY = "todolist.planner.v1";
const STORAGE_KEY = "todolist.planner.v2";
const SYNCED_REV_KEY = "todolist.planner.v2.syncedRev";
const MIGRATED_BACKUP_KEY = "todolist.planner.v2.migrated-backup";
const POLL_INTERVAL_MS = 3000;

export interface PlannerSyncState {
  status: "loading" | "synced" | "saving" | "offline" | "error";
  revision: number;
  filePath: string;
  backupCount: number;
  snapshotCount: number;
  error: string | null;
  recoveredFromBackup: string | null;
}

interface ServerStoreResponse {
  envelope: {
    schemaVersion: 1;
    revision: number;
    updatedAt: string;
    checksum: string;
    data: PlannerData;
  };
  filePath: string;
  backupCount: number;
  snapshotCount: number;
  backgroundsRevision?: number;
  subtaskDetailsRevision?: number;
  recoveredFromBackup?: string;
}

const SERVER_SNAPSHOT: PlannerData = createEmptyPlannerData();
const SERVER_SYNC_SNAPSHOT: PlannerSyncState = {
  status: "loading",
  revision: 0,
  filePath: "",
  backupCount: 0,
  snapshotCount: 0,
  error: null,
  recoveredFromBackup: null,
};

let cache: PlannerData | null = null;
let syncState: PlannerSyncState = { ...SERVER_SYNC_SNAPSHOT };

const dataListeners = new Set<() => void>();
const syncListeners = new Set<() => void>();

let bootstrapped = false;
let pendingMutations = 0;
let mutationChain: Promise<void> = Promise.resolve();
let unsyncedLocalDirty = false;
let syncedBackgroundsRev = 0;
let syncedSubtaskDetailsRev = 0;
let pollTimer: number | null = null;
let focusAttached = false;

function notifyData() {
  dataListeners.forEach((l) => l());
}

function notifySync() {
  syncListeners.forEach((l) => l());
}

function setSyncState(patch: Partial<PlannerSyncState>) {
  syncState = { ...syncState, ...patch };
  notifySync();
}

function readLocalMirror(): PlannerData | null {
  try {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    const checked = validatePlannerData(parsed);
    return checked.ok ? checked.data : null;
  } catch {
    return null;
  }
}

function writeLocalMirror(data: PlannerData) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // 存储写满或被禁用时仍保留内存与后端状态
  }
}

function getSnapshot(): PlannerData {
  if (!cache) {
    cache = readLocalMirror() ?? createEmptyPlannerData();
  }
  return cache;
}

function getServerSnapshot(): PlannerData {
  return SERVER_SNAPSHOT;
}

function getSyncSnapshot(): PlannerSyncState {
  return syncState;
}

function getServerSyncSnapshot(): PlannerSyncState {
  return SERVER_SYNC_SNAPSHOT;
}

function applyServerResponse(res: ServerStoreResponse, forceReplaceData: boolean) {
  const serverRev = res.envelope.revision;
  const serverBgRev = res.backgroundsRevision ?? 0;
  const serverSubDetailsRev = res.subtaskDetailsRevision ?? 0;
  const shouldReplace =
    forceReplaceData || (pendingMutations === 0 && !unsyncedLocalDirty);

  if (shouldReplace) {
    cache = res.envelope.data;
    writeLocalMirror(res.envelope.data);
    notifyData();
  }

  syncedBackgroundsRev = serverBgRev;
  syncedSubtaskDetailsRev = serverSubDetailsRev;

  try {
    window.localStorage.setItem(SYNCED_REV_KEY, String(serverRev));
  } catch {
    // Ignore storage quota errors
  }

  setSyncState({
    status: pendingMutations > 0 ? "saving" : "synced",
    revision: serverRev,
    filePath: res.filePath,
    backupCount: res.backupCount,
    snapshotCount: res.snapshotCount,
    error: null,
    recoveredFromBackup: res.recoveredFromBackup ?? null,
  });
}

async function fetchServerStore(): Promise<ServerStoreResponse> {
  const res = await fetch("/api/planner", { cache: "no-store" });
  const payload = (await res.json().catch(() => null)) as
    | ServerStoreResponse
    | { error?: string }
    | null;
  if (!res.ok || !payload || !("envelope" in payload)) {
    throw new Error(
      (payload && "error" in payload && payload.error) ||
        `服务端返回异常 (${res.status})`,
    );
  }
  return payload;
}

async function postOperation(op: PlannerOperation): Promise<ServerStoreResponse> {
  const res = await fetch("/api/planner", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(op),
    cache: "no-store",
  });
  const payload = (await res.json().catch(() => null)) as
    | ServerStoreResponse
    | { error?: string }
    | null;
  if (!res.ok || !payload || !("envelope" in payload)) {
    throw new Error(
      (payload && "error" in payload && payload.error) ||
        `保存失败 (${res.status})`,
    );
  }
  return payload;
}

async function bootstrapSync() {
  if (typeof window === "undefined") return;
  const localData = readLocalMirror();
  let alreadySyncedRev: string | null = null;
  try {
    alreadySyncedRev = window.localStorage.getItem(SYNCED_REV_KEY);
  } catch {
    alreadySyncedRev = null;
  }

  const localHasData =
    localData !== null &&
    (localData.lines.length > 0 || localData.tasks.length > 0);

  // 迁移前先在浏览器本地保留一份不可覆盖的原始备份
  if (localHasData) {
    try {
      if (!window.localStorage.getItem(MIGRATED_BACKUP_KEY)) {
        window.localStorage.setItem(MIGRATED_BACKUP_KEY, JSON.stringify(localData));
      }
    } catch {
      // Ignore storage errors
    }
  }

  try {
    let serverRes = await fetchServerStore();

    // 首次接入持久后端时，若浏览器 localStorage 里已有未同步的个人数据，则以非破坏性按 ID 合并方式无损迁移
    if (localHasData && !alreadySyncedRev && localData) {
      serverRes = await postOperation({ op: "importMerge", data: localData });
    }

    unsyncedLocalDirty = false;
    applyServerResponse(serverRes, true);
  } catch (err) {
    setSyncState({
      status: "offline",
      error:
        err instanceof Error
          ? `连接本地数据文件失败：${err.message}`
          : "连接本地数据文件失败，当前显示本地缓存",
    });
  }
}

async function pollFromServer() {
  if (typeof window === "undefined") return;
  if (pendingMutations > 0 || unsyncedLocalDirty) return;
  if (document.visibilityState !== "visible") return;
  try {
    const serverRes = await fetchServerStore();
    if (
      serverRes.envelope.revision !== syncState.revision ||
      (serverRes.backgroundsRevision ?? 0) !== syncedBackgroundsRev ||
      (serverRes.subtaskDetailsRevision ?? 0) !== syncedSubtaskDetailsRev ||
      syncState.status !== "synced"
    ) {
      applyServerResponse(serverRes, false);
    }
  } catch {
    // 后台轮询偶发抖动时不覆盖当前界面，下一次轮询会自动恢复
  }
}

function ensureClientSyncStarted() {
  if (typeof window === "undefined") return;
  if (!bootstrapped) {
    bootstrapped = true;
    void bootstrapSync();
  }
  if (pollTimer === null) {
    pollTimer = window.setInterval(() => {
      void pollFromServer();
    }, POLL_INTERVAL_MS);
  }
  if (!focusAttached) {
    focusAttached = true;
    window.addEventListener("focus", () => {
      void pollFromServer();
    });
  }
}

function stopPollingIfIdle() {
  if (dataListeners.size === 0 && syncListeners.size === 0 && pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function subscribeData(listener: () => void): () => void {
  dataListeners.add(listener);
  ensureClientSyncStarted();
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      cache = readLocalMirror() ?? createEmptyPlannerData();
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    dataListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
    stopPollingIfIdle();
  };
}

function subscribeSync(listener: () => void): () => void {
  syncListeners.add(listener);
  ensureClientSyncStarted();
  return () => {
    syncListeners.delete(listener);
    stopPollingIfIdle();
  };
}

function dispatchOperationWithAck(op: PlannerOperation): {
  createdId?: string;
  settled: Promise<{ ok: boolean; error?: string }>;
} {
  const current = getSnapshot();
  const applied = applyPlannerOperation(current, op);
  if (!applied.changed) {
    return { createdId: applied.createdId, settled: Promise.resolve({ ok: true }) };
  }

  cache = applied.next;
  writeLocalMirror(applied.next);
  notifyData();

  pendingMutations += 1;
  setSyncState({ status: "saving", error: null });

  const settled = new Promise<{ ok: boolean; error?: string }>((resolve) => {
    mutationChain = mutationChain
      .then(async () => {
        const serverRes = await postOperation(op);
        pendingMutations = Math.max(0, pendingMutations - 1);
        unsyncedLocalDirty = false;
        applyServerResponse(serverRes, false);
        resolve({ ok: true });
      })
      .catch((err) => {
        pendingMutations = Math.max(0, pendingMutations - 1);
        unsyncedLocalDirty = true;
        const message =
          err instanceof Error
            ? `保存失败（本地改动已暂存）：${err.message}`
            : "保存失败（本地改动已暂存），请点击重试同步";
        setSyncState({
          status: "error",
          error: message,
        });
        resolve({ ok: false, error: message });
      });
  });

  return { createdId: applied.createdId, settled };
}

function dispatchOperation(op: PlannerOperation): string | undefined {
  return dispatchOperationWithAck(op).createdId;
}

export function usePlanner(): PlannerData {
  return useSyncExternalStore(subscribeData, getSnapshot, getServerSnapshot);
}

export function usePlannerSync(): PlannerSyncState {
  return useSyncExternalStore(subscribeSync, getSyncSnapshot, getServerSyncSnapshot);
}

export const plannerActions = {
  toggleSubtask(taskId: string, subId: string) {
    dispatchOperation({ op: "toggleSubtask", taskId, subId });
  },

  addSubtask(taskId: string, title: string, detail?: string) {
    const trimmedDetail = detail?.trim();
    dispatchOperation({
      op: "addSubtask",
      id: newId("s"),
      taskId,
      title,
      ...(trimmedDetail ? { detail: trimmedDetail } : {}),
    });
  },

  setSubtaskDetail(
    taskId: string,
    subId: string,
    detail: string,
  ): Promise<{ ok: boolean; error?: string }> {
    return dispatchOperationWithAck({
      op: "setSubtaskDetail",
      taskId,
      subId,
      detail,
    }).settled;
  },

  removeSubtask(taskId: string, subId: string) {
    dispatchOperation({ op: "removeSubtask", taskId, subId });
  },

  reorderSubtask(taskId: string, subId: string, toIndex: number) {
    dispatchOperation({ op: "reorderSubtask", taskId, subId, toIndex });
  },

  setManualStatus(taskId: string, status: Status) {
    dispatchOperation({ op: "setManualStatus", taskId, status });
  },

  moveTask(
    taskId: string,
    lineId: string,
    status: Status,
    placement?: TaskDropPlacement | null,
  ) {
    dispatchOperation({
      op: "moveTask",
      taskId,
      lineId,
      status,
      ...(placement?.beforeTaskId ? { beforeTaskId: placement.beforeTaskId } : {}),
      ...(placement?.afterTaskId ? { afterTaskId: placement.afterTaskId } : {}),
    });
  },

  reorderTask(taskId: string, placement: TaskDropPlacement) {
    dispatchOperation({
      op: "reorderTask",
      taskId,
      ...(placement.beforeTaskId ? { beforeTaskId: placement.beforeTaskId } : {}),
      ...(placement.afterTaskId ? { afterTaskId: placement.afterTaskId } : {}),
    });
  },

  setTaskDates(taskId: string, start: string, end: string) {
    dispatchOperation({ op: "setTaskDates", taskId, start, end });
  },

  addTask(input: NewTaskInput): string {
    const id = newId("t");
    dispatchOperation({ op: "addTask", id, ...input });
    return id;
  },

  removeTask(taskId: string) {
    dispatchOperation({ op: "removeTask", taskId });
  },

  addLine(name: string, lead: string, background?: string): string {
    const id = newId("l");
    const trimmedBg = background?.trim();
    dispatchOperation({
      op: "addLine",
      id,
      name,
      lead,
      ...(trimmedBg ? { background: trimmedBg } : {}),
    });
    return id;
  },

  setLineBackground(
    lineId: string,
    background: string,
  ): Promise<{ ok: boolean; error?: string }> {
    return dispatchOperationWithAck({
      op: "setLineBackground",
      lineId,
      background,
    }).settled;
  },

  clearAll() {
    dispatchOperation({ op: "clearAll" });
  },

  async importBackupData(raw: unknown): Promise<{ ok: boolean; error?: string }> {
    let dataCandidate: unknown = raw;
    if (
      raw &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      "data" in (raw as Record<string, unknown>)
    ) {
      dataCandidate = (raw as Record<string, unknown>).data;
    }
    const checked = validatePlannerData(dataCandidate);
    if (!checked.ok) return { ok: false, error: checked.error };
    try {
      const serverRes = await postOperation({ op: "importMerge", data: checked.data });
      unsyncedLocalDirty = false;
      applyServerResponse(serverRes, true);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "导入失败",
      };
    }
  },

  async createSnapshot(label = "web-manual"): Promise<{ ok: boolean; snapshotName?: string; error?: string }> {
    try {
      const res = await fetch("/api/planner/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label }),
        cache: "no-store",
      });
      const payload = (await res.json().catch(() => null)) as
        | {
            snapshotName: string;
            backupCount: number;
            snapshotCount: number;
          }
        | { error?: string }
        | null;
      if (!res.ok || !payload || !("snapshotName" in payload)) {
        return {
          ok: false,
          error:
            (payload && "error" in payload && payload.error) ||
            `创建快照失败 (${res.status})`,
        };
      }
      setSyncState({
        backupCount: payload.backupCount,
        snapshotCount: payload.snapshotCount,
      });
      return { ok: true, snapshotName: payload.snapshotName };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "创建快照失败",
      };
    }
  },

  async retrySync(): Promise<void> {
    setSyncState({ status: "saving", error: null });
    try {
      let serverRes: ServerStoreResponse;
      if (unsyncedLocalDirty) {
        serverRes = await postOperation({ op: "importMerge", data: getSnapshot() });
      } else {
        serverRes = await fetchServerStore();
      }
      unsyncedLocalDirty = false;
      applyServerResponse(serverRes, true);
    } catch (err) {
      setSyncState({
        status: "error",
        error: err instanceof Error ? err.message : "重试同步失败",
      });
    }
  },

  async refreshFromServer(): Promise<void> {
    try {
      const serverRes = await fetchServerStore();
      applyServerResponse(serverRes, false);
    } catch {
      // Ignore transient refresh failures.
    }
  },
};
