import type { Line, PlannerData, Status, Task } from "./types";

export interface TaskModel extends Task {
  status: Status;
  pct: number;
  doneCount: number;
  total: number;
  color: string;
  lineName: string;
  lineBackground: string;
}

export interface LineModel extends Line {
  pct: number;
  taskCount: number;
  openCount: number;
}

export interface PlannerModel {
  lines: LineModel[];
  tasks: TaskModel[];
}

/** 有子任务时：默认按子任务推算状态，也允许通过泳道拖动显式置为「进行中」。 */
export function taskProgress(task: Task) {
  const total = task.subtasks.length;
  const doneCount = task.subtasks.filter((s) => s.done).length;
  let status: Status;
  let pct: number;
  if (total > 0) {
    if (doneCount === total) {
      status = task.manualStatus === "doing" ? "doing" : "done";
    } else if (doneCount > 0) {
      status = "doing";
    } else {
      status = task.manualStatus === "doing" ? "doing" : "todo";
    }
    pct = Math.round((doneCount / total) * 100);
  } else {
    status = task.manualStatus;
    pct = status === "done" ? 100 : 0;
  }
  return { status, pct, doneCount, total };
}

export function subtaskSummary(task: { total: number; doneCount: number }) {
  return task.total ? `${task.doneCount}/${task.total} 子任务` : "未拆分";
}

export function buildModel(data: PlannerData): PlannerModel {
  const lineById = new Map(data.lines.map((l) => [l.id, l]));
  const tasks: TaskModel[] = data.tasks.flatMap((t) => {
    const line = lineById.get(t.lineId);
    if (!line) return [];
    return [
      {
        ...t,
        ...taskProgress(t),
        color: line.color,
        lineName: line.name,
        lineBackground: line.background?.trim() ?? "",
      },
    ];
  });
  const lines: LineModel[] = data.lines.map((l) => {
    const own = tasks.filter((t) => t.lineId === l.id);
    const pct = own.length
      ? Math.round(own.reduce((sum, t) => sum + t.pct, 0) / own.length)
      : 0;
    return {
      ...l,
      pct,
      taskCount: own.length,
      openCount: own.filter((t) => t.status !== "done").length,
    };
  });
  return { lines, tasks };
}

export function byStart(a: Task, b: Task) {
  return a.start < b.start ? -1 : a.start > b.start ? 1 : 0;
}
