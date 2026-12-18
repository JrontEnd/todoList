import { addDays, diffDays } from "./dates";

export type TimelineDragMode = "start" | "end" | "move";

export interface DraggedDateRange {
  start: string;
  end: string;
}

export interface VisibleBarBounds {
  /** 左边缘在时间轴轨道中的百分比 [0, 100] */
  leftPct: number;
  /** 宽度百分比 [0, 100 - leftPct] */
  widthPct: number;
  /** 开始日期早于当前可视时间轴左端 */
  clippedStart: boolean;
  /** 截止日期晚于当前可视时间轴右端 */
  clippedEnd: boolean;
  /** 任务跨度天数（含起止当天，至少 1 天） */
  durationDays: number;
}

/** 根据时间轴总跨度计算展示周数：至少 minWeeks 周，且在最晚任务后至少保留 1 周右侧拖拽缓冲。 */
export function computeTimelineWeeks(
  rangeStart: string,
  rangeEnd: string,
  minWeeks = 8,
): number {
  const spanDays = Math.max(1, diffDays(rangeStart, rangeEnd) + 1);
  return Math.max(minWeeks, Math.ceil(spanDays / 7) + 1);
}

/** 将横向拖拽像素偏移换算为按天吸附的天数偏移。 */
export function pixelDeltaToDays(
  deltaPx: number,
  trackWidthPx: number,
  totalDays: number,
): number {
  if (trackWidthPx <= 0 || totalDays <= 0) return 0;
  const dayWidthPx = trackWidthPx / totalDays;
  const rounded = Math.round(deltaPx / dayWidthPx);
  return rounded === 0 ? 0 : rounded;
}

/**
 * 根据拖拽模式和天数偏移计算预览起止日期：
 * - start：仅调整开始日期，且不超过原截止日期（至少保留 1 天）
 * - end：仅调整截止日期，且不早于原开始日期（至少保留 1 天）
 * - move：起止日期整体平移，保持跨度天数不变
 */
export function computeDraggedDates(
  origStart: string,
  origEnd: string,
  mode: TimelineDragMode,
  deltaDays: number,
): DraggedDateRange {
  if (deltaDays === 0) {
    return { start: origStart, end: origEnd };
  }
  if (mode === "start") {
    const candidate = addDays(origStart, deltaDays);
    return {
      start: candidate > origEnd ? origEnd : candidate,
      end: origEnd,
    };
  }
  if (mode === "end") {
    const candidate = addDays(origEnd, deltaDays);
    return {
      start: origStart,
      end: candidate < origStart ? origStart : candidate,
    };
  }
  return {
    start: addDays(origStart, deltaDays),
    end: addDays(origEnd, deltaDays),
  };
}

/** 计算任务条在 [rangeStart, rangeStart + totalDays) 可视轨道内的定位与越界裁剪信息。 */
export function computeVisibleBarBounds(
  start: string,
  end: string,
  rangeStart: string,
  totalDays: number,
): VisibleBarBounds {
  const safeTotal = Math.max(1, totalDays);
  const startOffset = diffDays(rangeStart, start);
  const endExclusive = diffDays(rangeStart, end) + 1;
  const durationDays = Math.max(1, diffDays(start, end) + 1);
  const clippedStart = startOffset < 0;
  const clippedEnd = endExclusive > safeTotal;
  const clampedStart = Math.max(0, Math.min(safeTotal, startOffset));
  const clampedEnd = Math.max(clampedStart, Math.min(safeTotal, endExclusive));

  return {
    leftPct: (clampedStart / safeTotal) * 100,
    widthPct: ((clampedEnd - clampedStart) / safeTotal) * 100,
    clippedStart,
    clippedEnd,
    durationDays,
  };
}
