import { useSyncExternalStore } from "react";
import { createSeed, LINE_COLORS } from "./seed";
import type { PlannerData, Status, Task } from "./types";

const STORAGE_KEY = "todolist.planner.v1";

const SERVER_SNAPSHOT: PlannerData = createSeed();

let cache: PlannerData | null = null;
const listeners = new Set<() => void>();

function isPlannerData(value: unknown): value is PlannerData {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<PlannerData>;
  return v.version === 1 && Array.isArray(v.lines) && Array.isArray(v.tasks);
}

function load(): PlannerData {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isPlannerData(parsed)) return parsed;
    }
  } catch {
    // 本地存储不可用或数据损坏时，退回示例数据
  }
  return createSeed();
}

function getSnapshot(): PlannerData {
  if (!cache) cache = load();
  return cache;
}

function getServerSnapshot(): PlannerData {
  return SERVER_SNAPSHOT;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // 其他标签页改了数据时同步过来
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      cache = null;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function commit(next: PlannerData) {
  cache = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 存储写满或被禁用时仍保留内存里的状态
  }
  listeners.forEach((l) => l());
}

function updateTask(taskId: string, fn: (task: Task) => Task) {
  const data = getSnapshot();
  commit({
    ...data,
    tasks: data.tasks.map((t) => (t.id === taskId ? fn(t) : t)),
  });
}

function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function usePlanner(): PlannerData {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export interface NewTaskInput {
  lineId: string;
  title: string;
  owner: string;
  start: string;
  end: string;
}

export const plannerActions = {
  toggleSubtask(taskId: string, subId: string) {
    updateTask(taskId, (t) => ({
      ...t,
      subtasks: t.subtasks.map((s) =>
        s.id === subId ? { ...s, done: !s.done } : s,
      ),
    }));
  },

  addSubtask(taskId: string, title: string) {
    updateTask(taskId, (t) => ({
      ...t,
      subtasks: [...t.subtasks, { id: newId("s"), title, done: false }],
    }));
  },

  removeSubtask(taskId: string, subId: string) {
    updateTask(taskId, (t) => ({
      ...t,
      subtasks: t.subtasks.filter((s) => s.id !== subId),
    }));
  },

  setManualStatus(taskId: string, status: Status) {
    updateTask(taskId, (t) => ({ ...t, manualStatus: status }));
  },

  addTask(input: NewTaskInput): string {
    const id = newId("t");
    const data = getSnapshot();
    commit({
      ...data,
      tasks: [
        ...data.tasks,
        { id, ...input, subtasks: [], manualStatus: "todo" },
      ],
    });
    return id;
  },

  removeTask(taskId: string) {
    const data = getSnapshot();
    commit({ ...data, tasks: data.tasks.filter((t) => t.id !== taskId) });
  },

  addLine(name: string, lead: string): string {
    const data = getSnapshot();
    const used = new Set(data.lines.map((l) => l.color));
    const color =
      LINE_COLORS.find((c) => !used.has(c)) ??
      LINE_COLORS[data.lines.length % LINE_COLORS.length];
    const id = newId("l");
    commit({ ...data, lines: [...data.lines, { id, name, lead, color }] });
    return id;
  },

  resetToSample() {
    commit(createSeed());
  },
};
