import { useSyncExternalStore } from "react";
import {
  getDispatchKeys,
  isAgentActiveState,
  sortAgentDispatches,
  type AgentDispatchRecord,
  type AgentDispatchesResponse,
} from "./agentDispatches";

export interface AgentDispatchesState {
  dispatches: AgentDispatchRecord[];
  orcaReachable: boolean;
  loading: boolean;
  lastSyncedAt: string | null;
  error: string | null;
}

const ACTIVE_POLL_MS = 2_000;
const IDLE_POLL_MS = 5_000;

const SERVER_SNAPSHOT: AgentDispatchesState = {
  dispatches: [],
  orcaReachable: true,
  loading: false,
  lastSyncedAt: null,
  error: null,
};

let state: AgentDispatchesState = {
  dispatches: [],
  orcaReachable: true,
  loading: true,
  lastSyncedAt: null,
  error: null,
};

const listeners = new Set<() => void>();
let pollTimer: number | null = null;
let optimisticSyncTimer: number | null = null;
let inFlight = false;
let pendingFreshRetry = false;
let windowListenersAttached = false;

function notify() {
  listeners.forEach((l) => l());
}

function setState(next: AgentDispatchesState) {
  state = next;
  notify();
}

function getPollDelayMs(): number {
  return state.dispatches.some((d) => isAgentActiveState(d.state))
    ? ACTIVE_POLL_MS
    : IDLE_POLL_MS;
}

function clearPollTimer() {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function scheduleNextPoll() {
  if (typeof window === "undefined") return;
  if (listeners.size === 0) return;
  clearPollTimer();
  pollTimer = window.setTimeout(() => {
    pollTimer = null;
    if (document.visibilityState === "visible") {
      void fetchDispatches(false);
    } else {
      scheduleNextPoll();
    }
  }, getPollDelayMs());
}

async function fetchDispatches(fresh: boolean): Promise<void> {
  if (typeof window === "undefined") return;
  if (inFlight) {
    if (fresh) pendingFreshRetry = true;
    return;
  }

  inFlight = true;
  clearPollTimer();
  try {
    const url = fresh ? "/api/orca/dispatches?fresh=1" : "/api/orca/dispatches";
    const res = await fetch(url, { cache: "no-store" });
    const payload = (await res.json().catch(() => null)) as
      | (AgentDispatchesResponse & { error?: string })
      | null;
    if (!res.ok || !payload || !Array.isArray(payload.dispatches)) {
      setState({
        ...state,
        loading: false,
        orcaReachable: false,
        error: payload?.error ?? `获取关联 Agent 状态失败 (${res.status})`,
      });
    } else {
      setState({
        dispatches: payload.dispatches,
        orcaReachable: payload.orcaReachable,
        loading: false,
        lastSyncedAt: payload.updatedAt || new Date().toISOString(),
        error: null,
      });
    }
  } catch (err) {
    setState({
      ...state,
      loading: false,
      error:
        err instanceof Error ? err.message : "连接关联 Agent 状态接口失败",
    });
  } finally {
    inFlight = false;
    if (pendingFreshRetry) {
      pendingFreshRetry = false;
      void fetchDispatches(true);
    } else {
      scheduleNextPoll();
    }
  }
}

function handleVisibilityOrFocus() {
  if (typeof document !== "undefined" && document.visibilityState !== "visible") {
    return;
  }
  void fetchDispatches(false);
}

function ensureStarted() {
  if (typeof window === "undefined") return;
  if (!windowListenersAttached) {
    windowListenersAttached = true;
    window.addEventListener("focus", handleVisibilityOrFocus);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);
  }
  if (state.lastSyncedAt === null && !inFlight) {
    void fetchDispatches(false);
  } else if (pollTimer === null && !inFlight) {
    scheduleNextPoll();
  }
}

function stopIfIdle() {
  if (listeners.size === 0) {
    clearPollTimer();
    if (optimisticSyncTimer !== null) {
      window.clearTimeout(optimisticSyncTimer);
      optimisticSyncTimer = null;
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  ensureStarted();
  return () => {
    listeners.delete(listener);
    stopIfIdle();
  };
}

function getSnapshot(): AgentDispatchesState {
  return state;
}

function getServerSnapshot(): AgentDispatchesState {
  return SERVER_SNAPSHOT;
}

export function useAgentDispatches(): AgentDispatchesState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export const agentDispatchActions = {
  recordOptimistic(record: AgentDispatchRecord) {
    const recKeys = new Set(getDispatchKeys(record));
    const others = state.dispatches.filter(
      (d) => !getDispatchKeys(d).some((k) => recKeys.has(k)),
    );
    setState({
      ...state,
      dispatches: sortAgentDispatches([record, ...others]),
      orcaReachable: true,
      loading: false,
      lastSyncedAt: new Date().toISOString(),
      error: null,
    });
    if (typeof window !== "undefined") {
      if (optimisticSyncTimer !== null) {
        window.clearTimeout(optimisticSyncTimer);
      }
      optimisticSyncTimer = window.setTimeout(() => {
        optimisticSyncTimer = null;
        void fetchDispatches(true);
      }, 1200);
      scheduleNextPoll();
    }
  },

  async refresh(fresh = true): Promise<void> {
    await fetchDispatches(fresh);
  },

  async dismiss(
    record: AgentDispatchRecord,
  ): Promise<{ ok: boolean; error?: string }> {
    const recKeys = new Set(getDispatchKeys(record));
    const prev = state;
    setState({
      ...state,
      dispatches: state.dispatches.filter(
        (d) => !getDispatchKeys(d).some((k) => recKeys.has(k)),
      ),
    });
    try {
      const res = await fetch("/api/orca/dispatches", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: record.id,
          handle: record.handle,
          orcaSessionId: record.orcaSessionId,
          paneKey: record.paneKey,
        }),
        cache: "no-store",
      });
      const payload = (await res.json().catch(() => null)) as
        | (AgentDispatchesResponse & { error?: string })
        | null;
      if (!res.ok || !payload || !Array.isArray(payload.dispatches)) {
        setState(prev);
        return {
          ok: false,
          error: payload?.error ?? `移除失败 (${res.status})`,
        };
      }
      setState({
        dispatches: payload.dispatches,
        orcaReachable: payload.orcaReachable,
        loading: false,
        lastSyncedAt: payload.updatedAt || new Date().toISOString(),
        error: null,
      });
      return { ok: true };
    } catch (err) {
      setState(prev);
      return {
        ok: false,
        error: err instanceof Error ? err.message : "移除关联记录失败",
      };
    }
  },

  async focus(
    record: AgentDispatchRecord,
  ): Promise<{
    ok: boolean;
    method?: "terminal" | "worktree" | "window";
    windowRaised?: boolean;
    note?: string;
    error?: string;
  }> {
    try {
      const res = await fetch("/api/orca/focus", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          handle: record.handle,
          orcaSessionId: record.orcaSessionId,
          paneKey: record.paneKey,
          worktreeId: record.worktreeId,
          projectPath: record.projectPath,
          surface: record.surface,
        }),
        cache: "no-store",
      });
      const payload = (await res.json().catch(() => null)) as
        | {
            ok?: boolean;
            method?: "terminal" | "worktree" | "window";
            windowRaised?: boolean;
            note?: string;
            error?: string;
          }
        | null;
      if (!res.ok || !payload?.ok) {
        return {
          ok: false,
          error: payload?.error ?? `跳转 Orca 失败 (${res.status})`,
        };
      }
      return {
        ok: true,
        method: payload.method,
        windowRaised: payload.windowRaised,
        ...(payload.note ? { note: payload.note } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "跳转 Orca 失败",
      };
    }
  },
};
