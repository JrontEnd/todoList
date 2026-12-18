export const SUBTASK_DRAG_MIME = "application/x-todolist-subtask";

export interface SubtaskDragPayload {
  taskId: string;
  subId: string;
}

export function serializeSubtaskDragPayload(payload: SubtaskDragPayload): string {
  return JSON.stringify(payload);
}

export function parseSubtaskDragPayload(raw: string): SubtaskDragPayload | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.taskId === "string" &&
      obj.taskId.trim().length > 0 &&
      typeof obj.subId === "string" &&
      obj.subId.trim().length > 0
    ) {
      return { taskId: obj.taskId, subId: obj.subId };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 判断点击目标是否落在子任务行内的独立交互控件上（复选框、按钮、链接等），
 * 避免点击这些控件时的轻微鼠标抖动误触发整行拖拽。
 */
export function isSubtaskInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest("button:not([data-drag-handle]), input, a, textarea, select"),
  );
}

/**
 * 计算垂直拖拽悬停在目标子任务项上时的插入槽位索引（0..count），返回 null 表示位置不变。
 *
 * 规则：
 * - 悬停在自身（overIndex === fromIndex）时返回 null；
 * - 悬停在紧邻上方项（overIndex === fromIndex - 1）时直接落到其上方，消除相邻上移的半格死区；
 * - 悬停在紧邻下方项（overIndex === fromIndex + 1）时直接落到其下方，消除相邻下移的半格死区；
 * - 其余项按元素纵向中线划分上半/下半，对应插入到该项之前或之后。
 */
export function computeSubtaskDropInsertIndex(params: {
  fromIndex: number;
  overIndex: number;
  clientY: number;
  rectTop: number;
  rectHeight: number;
}): number | null {
  const { fromIndex, overIndex, clientY, rectTop, rectHeight } = params;
  if (fromIndex < 0 || overIndex < 0 || fromIndex === overIndex) {
    return null;
  }
  if (overIndex === fromIndex - 1) {
    return overIndex;
  }
  if (overIndex === fromIndex + 1) {
    return overIndex + 1;
  }
  const midY = rectTop + rectHeight / 2;
  const insertIndex = clientY < midY ? overIndex : overIndex + 1;
  if (insertIndex === fromIndex || insertIndex === fromIndex + 1) {
    return null;
  }
  return insertIndex;
}

/**
 * 将插入槽位索引（0..count）换算为移除 fromIndex 后的最终目标数组下标（0..count-1）。
 * 若位置未发生变化返回 null。
 */
export function insertIndexToTargetIndex(
  fromIndex: number,
  insertIndex: number | null,
  count: number,
): number | null {
  if (insertIndex === null || count < 2) return null;
  if (fromIndex < 0 || fromIndex >= count) return null;
  const clampedInsert = Math.max(0, Math.min(count, insertIndex));
  if (clampedInsert === fromIndex || clampedInsert === fromIndex + 1) {
    return null;
  }
  const targetIndex =
    clampedInsert > fromIndex ? clampedInsert - 1 : clampedInsert;
  return targetIndex === fromIndex ? null : targetIndex;
}
