export const TASK_DRAG_MIME = "application/x-todolist-task";

export type DragAxis = "vertical" | "horizontal";

export interface TaskDragPayload {
  taskId: string;
}

export type TaskDropPlacement =
  | { beforeTaskId: string; afterTaskId?: never }
  | { afterTaskId: string; beforeTaskId?: never };

export function serializeTaskDragPayload(payload: TaskDragPayload): string {
  return JSON.stringify(payload);
}

export function parseTaskDragPayload(raw: string): TaskDragPayload | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.taskId === "string" && obj.taskId.trim().length > 0) {
      return { taskId: obj.taskId };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 判断点击目标是否落在主任务项内的独立交互控件上（删除按钮、展开按钮、输入框、链接等），
 * 避免点击这些控件时的轻微鼠标抖动误触发整项拖拽。
 */
export function isTaskInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest("button:not([data-drag-handle]), input, a, textarea, select"),
  );
}

/**
 * 计算拖拽主任务悬停在目标项上时的插入槽位索引（0..count），返回 null 表示位置不变。
 *
 * - 当源任务不在当前列表中（fromIndex < 0，例如跨列或跨工作线拖入）时：
 *   按目标项主轴中线划分前半/后半，对应插入到该项之前（overIndex）或之后（overIndex + 1）。
 * - 当源任务在当前列表中（fromIndex >= 0，同列表调整排序）时：
 *   - 悬停在自身（overIndex === fromIndex）时返回 null；
 *   - 悬停在紧邻前一项（overIndex === fromIndex - 1）时直接落到其前，消除相邻前移的半格死区；
 *   - 悬停在紧邻后一项（overIndex === fromIndex + 1）时直接落到其后，消除相邻后移的半格死区；
 *   - 其余项按主轴中线划分前半/后半，对应插入到该项之前或之后。
 */
export function computeTaskDropInsertIndex(params: {
  fromIndex: number;
  overIndex: number;
  pointerPos: number;
  rectStart: number;
  rectSize: number;
}): number | null {
  const { fromIndex, overIndex, pointerPos, rectStart, rectSize } = params;
  if (overIndex < 0) return null;

  const mid = rectStart + rectSize / 2;
  if (fromIndex < 0) {
    return pointerPos < mid ? overIndex : overIndex + 1;
  }

  if (fromIndex === overIndex) {
    return null;
  }
  if (overIndex === fromIndex - 1) {
    return overIndex;
  }
  if (overIndex === fromIndex + 1) {
    return overIndex + 1;
  }

  const insertIndex = pointerPos < mid ? overIndex : overIndex + 1;
  if (insertIndex === fromIndex || insertIndex === fromIndex + 1) {
    return null;
  }
  return insertIndex;
}

/**
 * 将针对有序可见列表的插入槽位索引（0..items.length）换算为基于锚点任务 ID 的落位指令。
 * 若位置未发生变化或列表为空则返回 null。
 */
export function resolveTaskDropPlacement(
  items: ReadonlyArray<{ id: string }>,
  draggedTaskId: string,
  insertIndex: number | null,
): TaskDropPlacement | null {
  if (insertIndex === null || items.length === 0) return null;
  const fromIndex = items.findIndex((item) => item.id === draggedTaskId);
  const clamped = Math.max(0, Math.min(items.length, insertIndex));

  if (
    fromIndex !== -1 &&
    (clamped === fromIndex || clamped === fromIndex + 1)
  ) {
    return null;
  }

  for (let i = clamped; i < items.length; i++) {
    if (items[i].id !== draggedTaskId) {
      return { beforeTaskId: items[i].id };
    }
  }
  for (let i = Math.min(clamped - 1, items.length - 1); i >= 0; i--) {
    if (items[i].id !== draggedTaskId) {
      return { afterTaskId: items[i].id };
    }
  }
  return null;
}

/**
 * 判断泳道网格中某个任务卡片是否与其他卡片处于同一视觉行，
 * 以便自动切换水平（左右）或垂直（上下）拖拽轴与落位指示线方向。
 */
export function detectCardDragAxis(
  cardEl: HTMLElement,
  itemSelector = "[data-board-task-item]",
): DragAxis {
  const container = cardEl.parentElement;
  if (!container) return "vertical";
  const cardRect = cardEl.getBoundingClientRect();
  const siblings = container.querySelectorAll<HTMLElement>(itemSelector);
  for (const sib of siblings) {
    if (sib === cardEl) continue;
    const sibRect = sib.getBoundingClientRect();
    if (Math.abs(sibRect.top - cardRect.top) < 12) {
      return "horizontal";
    }
  }
  return "vertical";
}
