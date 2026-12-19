import { taskProgress } from "./derive";
import {
  LINE_COLORS,
  type Line,
  type PlannerData,
  type Status,
  type Subtask,
  type Task,
} from "./types";

export interface NewTaskInput {
  lineId: string;
  title: string;
  owner: string;
  start: string;
  end: string;
}

export type PlannerOperation =
  | { op: "addLine"; id?: string; name: string; lead: string; background?: string }
  | { op: "setLineBackground"; lineId: string; background: string }
  | {
      op: "addTask";
      id?: string;
      lineId: string;
      title: string;
      owner: string;
      start: string;
      end: string;
    }
  | { op: "removeTask"; taskId: string }
  | {
      op: "moveTask";
      taskId: string;
      lineId: string;
      status: Status;
      beforeTaskId?: string;
      afterTaskId?: string;
    }
  | {
      op: "reorderTask";
      taskId: string;
      beforeTaskId?: string;
      afterTaskId?: string;
    }
  | { op: "setTaskDates"; taskId: string; start: string; end: string }
  | { op: "setManualStatus"; taskId: string; status: Status }
  | { op: "toggleSubtask"; taskId: string; subId: string }
  | { op: "addSubtask"; id?: string; taskId: string; title: string; detail?: string }
  | { op: "setSubtaskDetail"; taskId: string; subId: string; detail: string }
  | { op: "removeSubtask"; taskId: string; subId: string }
  | { op: "reorderSubtask"; taskId: string; subId: string; toIndex: number }
  | { op: "importMerge"; data: PlannerData }
  | { op: "clearAll" };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function createEmptyPlannerData(): PlannerData {
  return { version: 1, lines: [], tasks: [] };
}

export function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function isStatus(value: unknown): value is Status {
  return value === "todo" || value === "doing" || value === "done";
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function validatePlannerData(
  value: unknown,
): { ok: true; data: PlannerData } | { ok: false; error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "数据根节点必须是对象" };
  }
  const v = value as Record<string, unknown>;
  if (v.version !== 1) {
    return { ok: false, error: `不支持的数据版本: ${String(v.version)}` };
  }
  if (!Array.isArray(v.lines) || !Array.isArray(v.tasks)) {
    return { ok: false, error: "lines 和 tasks 必须是数组" };
  }

  const lines: Line[] = [];
  const lineIds = new Set<string>();
  for (let i = 0; i < v.lines.length; i++) {
    const raw = v.lines[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: `lines[${i}] 格式无效` };
    }
    const item = raw as Record<string, unknown>;
    if (
      !isNonEmptyString(item.id) ||
      typeof item.name !== "string" ||
      typeof item.color !== "string" ||
      typeof item.lead !== "string" ||
      (item.background !== undefined && typeof item.background !== "string")
    ) {
      return { ok: false, error: `lines[${i}] 缺少必要字段` };
    }
    if (lineIds.has(item.id)) {
      return { ok: false, error: `工作线 ID 重复: ${item.id}` };
    }
    lineIds.add(item.id);
    const background =
      typeof item.background === "string" ? item.background.trim() : "";
    lines.push({
      id: item.id,
      name: item.name,
      color: item.color,
      lead: item.lead,
      ...(background ? { background } : {}),
    });
  }

  const tasks: Task[] = [];
  const taskIds = new Set<string>();
  for (let i = 0; i < v.tasks.length; i++) {
    const raw = v.tasks[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: `tasks[${i}] 格式无效` };
    }
    const item = raw as Record<string, unknown>;
    if (
      !isNonEmptyString(item.id) ||
      !isNonEmptyString(item.lineId) ||
      typeof item.title !== "string" ||
      typeof item.owner !== "string" ||
      typeof item.start !== "string" ||
      !DATE_RE.test(item.start) ||
      typeof item.end !== "string" ||
      !DATE_RE.test(item.end) ||
      !isStatus(item.manualStatus) ||
      !Array.isArray(item.subtasks)
    ) {
      return { ok: false, error: `tasks[${i}] 字段不合法` };
    }
    if (taskIds.has(item.id)) {
      return { ok: false, error: `任务 ID 重复: ${item.id}` };
    }
    taskIds.add(item.id);

    const subtasks: Subtask[] = [];
    const subIds = new Set<string>();
    for (let j = 0; j < item.subtasks.length; j++) {
      const rawSub = item.subtasks[j];
      if (!rawSub || typeof rawSub !== "object" || Array.isArray(rawSub)) {
        return { ok: false, error: `tasks[${i}].subtasks[${j}] 格式无效` };
      }
      const sub = rawSub as Record<string, unknown>;
      if (
        !isNonEmptyString(sub.id) ||
        typeof sub.title !== "string" ||
        typeof sub.done !== "boolean" ||
        (sub.detail !== undefined && typeof sub.detail !== "string")
      ) {
        return { ok: false, error: `tasks[${i}].subtasks[${j}] 字段不合法` };
      }
      if (subIds.has(sub.id)) {
        return { ok: false, error: `子任务 ID 重复: ${sub.id}` };
      }
      subIds.add(sub.id);
      const detail = typeof sub.detail === "string" ? sub.detail.trim() : "";
      subtasks.push({
        id: sub.id,
        title: sub.title,
        done: sub.done,
        ...(detail ? { detail } : {}),
      });
    }

    tasks.push({
      id: item.id,
      lineId: item.lineId,
      title: item.title,
      owner: item.owner,
      start: item.start,
      end: item.end,
      subtasks,
      manualStatus: item.manualStatus,
    });
  }

  return { ok: true, data: { version: 1, lines, tasks } };
}

export function isValidPlannerOperation(value: unknown): value is PlannerOperation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  switch (v.op) {
    case "addLine":
      return (
        (v.id === undefined || isNonEmptyString(v.id)) &&
        typeof v.name === "string" &&
        typeof v.lead === "string" &&
        (v.background === undefined || typeof v.background === "string")
      );
    case "setLineBackground":
      return isNonEmptyString(v.lineId) && typeof v.background === "string";
    case "addTask":
      return (
        (v.id === undefined || isNonEmptyString(v.id)) &&
        isNonEmptyString(v.lineId) &&
        typeof v.title === "string" &&
        typeof v.owner === "string" &&
        typeof v.start === "string" &&
        DATE_RE.test(v.start) &&
        typeof v.end === "string" &&
        DATE_RE.test(v.end)
      );
    case "removeTask":
      return isNonEmptyString(v.taskId);
    case "moveTask":
      return (
        isNonEmptyString(v.taskId) &&
        isNonEmptyString(v.lineId) &&
        isStatus(v.status) &&
        (v.beforeTaskId === undefined || isNonEmptyString(v.beforeTaskId)) &&
        (v.afterTaskId === undefined || isNonEmptyString(v.afterTaskId)) &&
        !(v.beforeTaskId !== undefined && v.afterTaskId !== undefined)
      );
    case "reorderTask":
      return (
        isNonEmptyString(v.taskId) &&
        ((isNonEmptyString(v.beforeTaskId) && v.afterTaskId === undefined) ||
          (isNonEmptyString(v.afterTaskId) && v.beforeTaskId === undefined))
      );
    case "setTaskDates":
      return (
        isNonEmptyString(v.taskId) &&
        isValidIsoDate(v.start) &&
        isValidIsoDate(v.end) &&
        v.end >= v.start
      );
    case "setManualStatus":
      return isNonEmptyString(v.taskId) && isStatus(v.status);
    case "toggleSubtask":
    case "removeSubtask":
      return isNonEmptyString(v.taskId) && isNonEmptyString(v.subId);
    case "addSubtask":
      return (
        (v.id === undefined || isNonEmptyString(v.id)) &&
        isNonEmptyString(v.taskId) &&
        typeof v.title === "string" &&
        (v.detail === undefined || typeof v.detail === "string")
      );
    case "setSubtaskDetail":
      return (
        isNonEmptyString(v.taskId) &&
        isNonEmptyString(v.subId) &&
        typeof v.detail === "string"
      );
    case "reorderSubtask":
      return (
        isNonEmptyString(v.taskId) &&
        isNonEmptyString(v.subId) &&
        typeof v.toIndex === "number" &&
        Number.isInteger(v.toIndex) &&
        v.toIndex >= 0
      );
    case "importMerge":
      return validatePlannerData(v.data).ok;
    case "clearAll":
      return true;
    default:
      return false;
  }
}

function statusFromSubtasks(subtasks: Subtask[], fallback: Status): Status {
  if (subtasks.length === 0) return fallback;
  const doneCount = subtasks.filter((s) => s.done).length;
  if (doneCount === subtasks.length) return "done";
  if (doneCount > 0) return "doing";
  return "todo";
}

function repositionTaskInArray(
  tasks: Task[],
  taskId: string,
  placement: { beforeTaskId?: string; afterTaskId?: string },
): { tasks: Task[]; moved: boolean } {
  const { beforeTaskId, afterTaskId } = placement;
  if ((!beforeTaskId && !afterTaskId) || (beforeTaskId && afterTaskId)) {
    return { tasks, moved: false };
  }
  const fromIndex = tasks.findIndex((t) => t.id === taskId);
  if (fromIndex === -1) {
    return { tasks, moved: false };
  }
  const anchorId = beforeTaskId ?? afterTaskId;
  if (!anchorId || anchorId === taskId) {
    return { tasks, moved: false };
  }
  const withoutMoved = tasks.filter((t) => t.id !== taskId);
  const anchorIndex = withoutMoved.findIndex((t) => t.id === anchorId);
  if (anchorIndex === -1) {
    return { tasks, moved: false };
  }
  const insertAt = beforeTaskId ? anchorIndex : anchorIndex + 1;
  if (insertAt === fromIndex) {
    return { tasks, moved: false };
  }
  const next = [...withoutMoved];
  next.splice(insertAt, 0, tasks[fromIndex]);
  return { tasks: next, moved: true };
}

export function applyPlannerOperation(
  data: PlannerData,
  operation: PlannerOperation,
): { next: PlannerData; changed: boolean; createdId?: string } {
  switch (operation.op) {
    case "addLine": {
      const name = operation.name.trim();
      if (!name) return { next: data, changed: false };
      const id = operation.id ?? newId("l");
      if (data.lines.some((l) => l.id === id)) {
        return { next: data, changed: false, createdId: id };
      }
      const lead = operation.lead.trim() || "我";
      const background = operation.background?.trim() ?? "";
      const used = new Set(data.lines.map((l) => l.color));
      const color =
        LINE_COLORS.find((c) => !used.has(c)) ??
        LINE_COLORS[data.lines.length % LINE_COLORS.length];
      return {
        next: {
          ...data,
          lines: [
            ...data.lines,
            { id, name, lead, color, ...(background ? { background } : {}) },
          ],
        },
        changed: true,
        createdId: id,
      };
    }

    case "setLineBackground": {
      const nextBg = operation.background.trim();
      let changed = false;
      const lines = data.lines.map((l) => {
        if (l.id !== operation.lineId) return l;
        const prevBg = l.background?.trim() ?? "";
        if (prevBg === nextBg) return l;
        changed = true;
        if (nextBg) {
          return { ...l, background: nextBg };
        }
        const rest = { id: l.id, name: l.name, color: l.color, lead: l.lead };
        return rest;
      });
      return { next: changed ? { ...data, lines } : data, changed };
    }

    case "addTask": {
      const title = operation.title.trim();
      if (!title) return { next: data, changed: false };
      if (!data.lines.some((l) => l.id === operation.lineId)) {
        return { next: data, changed: false };
      }
      if (operation.end < operation.start) {
        return { next: data, changed: false };
      }
      const id = operation.id ?? newId("t");
      if (data.tasks.some((t) => t.id === id)) {
        return { next: data, changed: false, createdId: id };
      }
      const owner = operation.owner.trim() || "我";
      return {
        next: {
          ...data,
          tasks: [
            ...data.tasks,
            {
              id,
              lineId: operation.lineId,
              title,
              owner,
              start: operation.start,
              end: operation.end,
              subtasks: [],
              manualStatus: "todo",
            },
          ],
        },
        changed: true,
        createdId: id,
      };
    }

    case "removeTask": {
      const nextTasks = data.tasks.filter((t) => t.id !== operation.taskId);
      if (nextTasks.length === data.tasks.length) {
        return { next: data, changed: false };
      }
      return { next: { ...data, tasks: nextTasks }, changed: true };
    }

    case "moveTask": {
      const target = data.tasks.find((t) => t.id === operation.taskId);
      if (!target || !data.lines.some((l) => l.id === operation.lineId)) {
        return { next: data, changed: false };
      }
      const currentStatus = taskProgress(target).status;
      const metaChanged =
        target.lineId !== operation.lineId || currentStatus !== operation.status;

      const updatedTasks = metaChanged
        ? data.tasks.map((t) => {
            if (t.id !== operation.taskId) return t;
            if (currentStatus === operation.status) {
              return { ...t, lineId: operation.lineId };
            }
            let subtasks = t.subtasks;
            if (subtasks.length > 0 && operation.status === "done") {
              subtasks = subtasks.map((s) => (s.done ? s : { ...s, done: true }));
            } else if (subtasks.length > 0 && operation.status === "todo") {
              subtasks = subtasks.map((s) => (s.done ? { ...s, done: false } : s));
            }
            return {
              ...t,
              lineId: operation.lineId,
              subtasks,
              manualStatus: operation.status,
            };
          })
        : data.tasks;

      const repositioned = repositionTaskInArray(updatedTasks, operation.taskId, {
        beforeTaskId: operation.beforeTaskId,
        afterTaskId: operation.afterTaskId,
      });

      if (!metaChanged && !repositioned.moved) {
        return { next: data, changed: false };
      }
      return {
        next: { ...data, tasks: repositioned.tasks },
        changed: true,
      };
    }

    case "reorderTask": {
      const repositioned = repositionTaskInArray(data.tasks, operation.taskId, {
        beforeTaskId: operation.beforeTaskId,
        afterTaskId: operation.afterTaskId,
      });
      if (!repositioned.moved) {
        return { next: data, changed: false };
      }
      return {
        next: { ...data, tasks: repositioned.tasks },
        changed: true,
      };
    }

    case "setTaskDates": {
      if (!isValidIsoDate(operation.start) || !isValidIsoDate(operation.end)) {
        return { next: data, changed: false };
      }
      if (operation.end < operation.start) {
        return { next: data, changed: false };
      }
      let changed = false;
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t;
        if (t.start === operation.start && t.end === operation.end) return t;
        changed = true;
        return { ...t, start: operation.start, end: operation.end };
      });
      return { next: changed ? { ...data, tasks } : data, changed };
    }

    case "setManualStatus": {
      let changed = false;
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t;
        if (t.manualStatus === operation.status) return t;
        changed = true;
        return { ...t, manualStatus: operation.status };
      });
      return { next: changed ? { ...data, tasks } : data, changed };
    }

    case "toggleSubtask": {
      let changed = false;
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t;
        if (!t.subtasks.some((s) => s.id === operation.subId)) return t;
        changed = true;
        const subtasks = t.subtasks.map((s) =>
          s.id === operation.subId ? { ...s, done: !s.done } : s,
        );
        return {
          ...t,
          subtasks,
          manualStatus: statusFromSubtasks(subtasks, t.manualStatus),
        };
      });
      return { next: changed ? { ...data, tasks } : data, changed };
    }

    case "addSubtask": {
      const title = operation.title.trim();
      if (!title) return { next: data, changed: false };
      const detail = operation.detail?.trim() ?? "";
      let changed = false;
      let createdId: string | undefined;
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t;
        const subId = operation.id ?? newId("s");
        if (t.subtasks.some((s) => s.id === subId)) {
          createdId = subId;
          return t;
        }
        changed = true;
        createdId = subId;
        const subtasks = [
          ...t.subtasks,
          { id: subId, title, done: false, ...(detail ? { detail } : {}) },
        ];
        const doneCount = subtasks.filter((s) => s.done).length;
        const manualStatus: Status =
          doneCount > 0
            ? "doing"
            : t.manualStatus === "doing"
              ? "doing"
              : "todo";
        return { ...t, subtasks, manualStatus };
      });
      return { next: changed ? { ...data, tasks } : data, changed, createdId };
    }

    case "setSubtaskDetail": {
      const nextDetail = operation.detail.trim();
      let changed = false;
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t;
        let subChanged = false;
        const subtasks = t.subtasks.map((s) => {
          if (s.id !== operation.subId) return s;
          const prevDetail = s.detail?.trim() ?? "";
          if (prevDetail === nextDetail) return s;
          subChanged = true;
          if (nextDetail) {
            return { ...s, detail: nextDetail };
          }
          return { id: s.id, title: s.title, done: s.done };
        });
        if (!subChanged) return t;
        changed = true;
        return { ...t, subtasks };
      });
      return { next: changed ? { ...data, tasks } : data, changed };
    }

    case "removeSubtask": {
      let changed = false;
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t;
        const subtasks = t.subtasks.filter((s) => s.id !== operation.subId);
        if (subtasks.length === t.subtasks.length) return t;
        changed = true;
        return {
          ...t,
          subtasks,
          manualStatus: statusFromSubtasks(subtasks, t.manualStatus),
        };
      });
      return { next: changed ? { ...data, tasks } : data, changed };
    }

    case "reorderSubtask": {
      if (!Number.isInteger(operation.toIndex) || operation.toIndex < 0) {
        return { next: data, changed: false };
      }
      let changed = false;
      const tasks = data.tasks.map((t) => {
        if (t.id !== operation.taskId) return t;
        if (t.subtasks.length < 2) return t;
        const fromIndex = t.subtasks.findIndex((s) => s.id === operation.subId);
        if (fromIndex === -1) return t;
        const toIndex = Math.max(
          0,
          Math.min(t.subtasks.length - 1, operation.toIndex),
        );
        if (fromIndex === toIndex) return t;
        changed = true;
        const subtasks = [...t.subtasks];
        const [moved] = subtasks.splice(fromIndex, 1);
        subtasks.splice(toIndex, 0, moved);
        return { ...t, subtasks };
      });
      return { next: changed ? { ...data, tasks } : data, changed };
    }

    case "importMerge": {
      const checked = validatePlannerData(operation.data);
      if (!checked.ok) return { next: data, changed: false };
      const existingLineIds = new Set(data.lines.map((l) => l.id));
      const incomingBgById = new Map<string, string>();
      for (const l of checked.data.lines) {
        if (l.background?.trim()) {
          incomingBgById.set(l.id, l.background.trim());
        }
      }
      let bgFilled = false;
      const updatedExistingLines = data.lines.map((l) => {
        if (l.background?.trim()) return l;
        const incomingBg = incomingBgById.get(l.id);
        if (!incomingBg) return l;
        bgFilled = true;
        return { ...l, background: incomingBg };
      });
      const addedLines = checked.data.lines.filter(
        (l) => !existingLineIds.has(l.id),
      );
      const mergedLines = [...updatedExistingLines, ...addedLines];
      const validLineIds = new Set(mergedLines.map((l) => l.id));

      const incomingSubDetailByKey = new Map<string, string>();
      for (const t of checked.data.tasks) {
        for (const s of t.subtasks) {
          const detail = s.detail?.trim();
          if (detail) {
            incomingSubDetailByKey.set(`${t.id}:${s.id}`, detail);
          }
        }
      }
      let subDetailFilled = false;
      const updatedExistingTasks = data.tasks.map((t) => {
        let taskChanged = false;
        const subtasks = t.subtasks.map((s) => {
          if (s.detail?.trim()) return s;
          const incomingDetail = incomingSubDetailByKey.get(`${t.id}:${s.id}`);
          if (!incomingDetail) return s;
          taskChanged = true;
          subDetailFilled = true;
          return { ...s, detail: incomingDetail };
        });
        return taskChanged ? { ...t, subtasks } : t;
      });

      const existingTaskIds = new Set(data.tasks.map((t) => t.id));
      const addedTasks = checked.data.tasks.filter(
        (t) => !existingTaskIds.has(t.id) && validLineIds.has(t.lineId),
      );
      if (
        !bgFilled &&
        !subDetailFilled &&
        addedLines.length === 0 &&
        addedTasks.length === 0
      ) {
        return { next: data, changed: false };
      }
      return {
        next: {
          version: 1,
          lines: mergedLines,
          tasks: [...updatedExistingTasks, ...addedTasks],
        },
        changed: true,
      };
    }

    case "clearAll": {
      if (data.lines.length === 0 && data.tasks.length === 0) {
        return { next: data, changed: false };
      }
      return { next: createEmptyPlannerData(), changed: true };
    }
  }
}
