"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { AgentDispatchRecord } from "@/lib/agentDispatches";
import type { LineModel, TaskModel } from "@/lib/derive";
import { addDays, diffDays, formatMD, maxISO, minISO, startOfWeek } from "@/lib/dates";
import { plannerActions } from "@/lib/store";
import {
  computeTaskDropInsertIndex,
  isTaskInteractiveControl,
  parseTaskDragPayload,
  resolveTaskDropPlacement,
  serializeTaskDragPayload,
  TASK_DRAG_MIME,
  type TaskDropPlacement,
} from "@/lib/taskDrag";
import {
  computeDraggedDates,
  computeTimelineWeeks,
  computeVisibleBarBounds,
  pixelDeltaToDays,
  type TimelineDragMode,
} from "@/lib/timelineDrag";
import { TaskAgentBadge } from "./AgentStatusBadge";
import { GripVerticalIcon, TrashIcon } from "./ui";

interface Props {
  lines: LineModel[];
  tasks: TaskModel[];
  today: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDeleteTask?: (task: TaskModel) => void;
  onEditLineBackground?: (lineId: string) => void;
  dispatchesByTask?: Map<string, AgentDispatchRecord[]>;
  nowMs?: number;
  onFocusAgent?: (record: AgentDispatchRecord) => void;
  focusingAgentId?: string | null;
}

interface DragSession {
  taskId: string;
  mode: TimelineDragMode;
  pointerId: number;
  captureEl: HTMLElement | null;
  originClientX: number;
  lastClientX: number;
  originScrollLeft: number;
  trackWidthPx: number;
  rangeStart: string;
  weeks: number;
  totalDays: number;
  origStart: string;
  origEnd: string;
  draftStart: string;
  draftEnd: string;
  activated: boolean;
}

interface DragPreview {
  taskId: string;
  mode: TimelineDragMode;
  rangeStart: string;
  weeks: number;
  totalDays: number;
  draftStart: string;
  draftEnd: string;
}

/** 至少显示 8 周；任务跨度更长时自动加宽。 */
const MIN_WEEKS = 8;
/** 拖动任务条主体时的最小触发位移，避免误把单击当成平移。 */
const MOVE_THRESHOLD_PX = 4;
/** 拖近水平滚动容器边缘时自动滚动的触发区域（px）。 */
const AUTO_SCROLL_EDGE_PX = 36;
const AUTO_SCROLL_MAX_STEP_PX = 12;

export function TimelineView({
  lines,
  tasks,
  today,
  selectedId,
  onSelect,
  onDeleteTask,
  onEditLineBackground,
  dispatchesByTask,
  nowMs,
  onFocusAgent,
  focusingAgentId,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<DragSession | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const rafRef = useRef<number | null>(null);
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);

  const [draggingRow, setDraggingRow] = useState<{
    lineId: string;
    taskId: string;
  } | null>(null);
  const [rowDropTarget, setRowDropTarget] = useState<{
    lineId: string;
    insertIndex: number;
  } | null>(null);
  const draggingRowRef = useRef<{ lineId: string; taskId: string } | null>(null);
  const rowDropTargetRef = useRef<{
    lineId: string;
    insertIndex: number;
  } | null>(null);
  const blockRowDragRef = useRef(false);
  const rowHandleRefs = useRef(new Map<string, HTMLElement>());

  const setActiveRowDropTarget = (
    next: { lineId: string; insertIndex: number } | null,
  ) => {
    const prev = rowDropTargetRef.current;
    if (
      prev?.lineId === next?.lineId &&
      prev?.insertIndex === next?.insertIndex
    ) {
      return;
    }
    rowDropTargetRef.current = next;
    setRowDropTarget(next);
  };

  const clearRowDrag = () => {
    draggingRowRef.current = null;
    rowDropTargetRef.current = null;
    blockRowDragRef.current = false;
    setDraggingRow(null);
    setRowDropTarget(null);
  };

  const moveRowByKeyboard = (taskId: string, placement: TaskDropPlacement) => {
    plannerActions.reorderTask(taskId, placement);
    onSelect(taskId);
    window.requestAnimationFrame(() => {
      rowHandleRefs.current.get(taskId)?.focus();
    });
  };

  const computedRangeStart = startOfWeek(minISO([today, ...tasks.map((t) => t.start)]));
  const computedRangeEnd = maxISO([today, ...tasks.map((t) => t.end)]);
  const computedWeeks = computeTimelineWeeks(computedRangeStart, computedRangeEnd, MIN_WEEKS);

  // 拖拽期间锁定时间轴范围，避免边界变化导致轨道坐标系跳动
  const rangeStart = dragPreview?.rangeStart ?? computedRangeStart;
  const weeks = dragPreview?.weeks ?? computedWeeks;
  const totalDays = dragPreview?.totalDays ?? weeks * 7;

  const todayLeft = ((diffDays(rangeStart, today) + 0.5) / totalDays) * 100;
  const weekStarts = Array.from({ length: weeks }, (_, i) => addDays(rangeStart, i * 7));
  const weeklyGrid = `repeating-linear-gradient(90deg, var(--color-edge-soft) 0 1px, transparent 1px ${100 / weeks}%)`;
  const dailyGrid = `repeating-linear-gradient(90deg, rgba(26, 29, 35, 0.045) 0 1px, transparent 1px ${100 / totalDays}%)`;
  const trackGrid = dragPreview ? `${weeklyGrid}, ${dailyGrid}` : weeklyGrid;
  const minWidth = Math.max(900, 220 + weeks * 85);

  const teardownDrag = useCallback(() => {
    const active = sessionRef.current;
    if (active?.captureEl) {
      try {
        if (active.captureEl.hasPointerCapture(active.pointerId)) {
          active.captureEl.releasePointerCapture(active.pointerId);
        }
      } catch {
        // Ignore release errors on detached elements.
      }
    }
    sessionRef.current = null;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    cleanupRef.current?.();
    cleanupRef.current = null;
    setDragPreview(null);
  }, []);

  useEffect(() => {
    return () => {
      teardownDrag();
    };
  }, [teardownDrag]);

  const dragMode = dragPreview?.mode ?? null;
  useEffect(() => {
    if (!dragMode) return;
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = dragMode === "move" ? "grabbing" : "ew-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
    };
  }, [dragMode]);

  const syncSessionFromPointer = useCallback((clientX: number) => {
    const session = sessionRef.current;
    if (!session) return;
    session.lastClientX = clientX;
    const scrollLeft = scrollRef.current?.scrollLeft ?? 0;
    const deltaPx =
      clientX - session.originClientX + (scrollLeft - session.originScrollLeft);

    if (!session.activated) {
      if (Math.abs(deltaPx) < MOVE_THRESHOLD_PX) return;
      session.activated = true;
    }

    const deltaDays = pixelDeltaToDays(
      deltaPx,
      session.trackWidthPx,
      session.totalDays,
    );
    const next = computeDraggedDates(
      session.origStart,
      session.origEnd,
      session.mode,
      deltaDays,
    );

    const changed =
      next.start !== session.draftStart || next.end !== session.draftEnd;
    session.draftStart = next.start;
    session.draftEnd = next.end;

    setDragPreview((prev) => {
      if (
        prev &&
        prev.taskId === session.taskId &&
        prev.mode === session.mode &&
        !changed
      ) {
        return prev;
      }
      return {
        taskId: session.taskId,
        mode: session.mode,
        rangeStart: session.rangeStart,
        weeks: session.weeks,
        totalDays: session.totalDays,
        draftStart: session.draftStart,
        draftEnd: session.draftEnd,
      };
    });
  }, []);

  const beginDrag = (
    e: ReactPointerEvent<HTMLElement>,
    task: TaskModel,
    mode: TimelineDragMode,
  ) => {
    if (e.button !== 0) return;
    const trackEl = e.currentTarget.closest<HTMLElement>("[data-timeline-track]");
    if (!trackEl) return;
    const trackWidthPx = trackEl.getBoundingClientRect().width;
    if (trackWidthPx <= 0) return;

    e.stopPropagation();
    e.preventDefault();
    teardownDrag();
    onSelect(task.id);

    const captureEl = e.currentTarget;
    try {
      captureEl.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without an active browser pointer.
    }

    const immediate = mode !== "move";
    const session: DragSession = {
      taskId: task.id,
      mode,
      pointerId: e.pointerId,
      captureEl,
      originClientX: e.clientX,
      lastClientX: e.clientX,
      originScrollLeft: scrollRef.current?.scrollLeft ?? 0,
      trackWidthPx,
      rangeStart,
      weeks,
      totalDays,
      origStart: task.start,
      origEnd: task.end,
      draftStart: task.start,
      draftEnd: task.end,
      activated: immediate,
    };
    sessionRef.current = session;

    if (immediate) {
      setDragPreview({
        taskId: task.id,
        mode,
        rangeStart,
        weeks,
        totalDays,
        draftStart: task.start,
        draftEnd: task.end,
      });
    }

    const commitAndEnd = () => {
      const current = sessionRef.current;
      teardownDrag();
      if (
        current &&
        current.activated &&
        (current.draftStart !== current.origStart ||
          current.draftEnd !== current.origEnd)
      ) {
        plannerActions.setTaskDates(
          current.taskId,
          current.draftStart,
          current.draftEnd,
        );
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!sessionRef.current || ev.pointerId !== sessionRef.current.pointerId) {
        return;
      }
      syncSessionFromPointer(ev.clientX);
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (!sessionRef.current || ev.pointerId !== sessionRef.current.pointerId) {
        return;
      }
      syncSessionFromPointer(ev.clientX);
      commitAndEnd();
    };

    const onPointerCancel = (ev: PointerEvent) => {
      if (!sessionRef.current || ev.pointerId !== sessionRef.current.pointerId) {
        return;
      }
      teardownDrag();
    };

    const onKeyDown = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        teardownDrag();
      }
    };

    const onWindowBlur = () => {
      teardownDrag();
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onWindowBlur);

    cleanupRef.current = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onWindowBlur);
    };

    const stepAutoScroll = () => {
      const active = sessionRef.current;
      if (!active) return;
      const container = scrollRef.current;
      if (active.activated && container && container.scrollWidth > container.clientWidth) {
        const rect = container.getBoundingClientRect();
        let scrollDelta = 0;
        if (active.lastClientX > rect.right - AUTO_SCROLL_EDGE_PX) {
          const ratio = Math.min(
            1,
            (active.lastClientX - (rect.right - AUTO_SCROLL_EDGE_PX)) /
              AUTO_SCROLL_EDGE_PX,
          );
          scrollDelta = Math.ceil(ratio * AUTO_SCROLL_MAX_STEP_PX);
        } else if (active.lastClientX < rect.left + AUTO_SCROLL_EDGE_PX) {
          const ratio = Math.min(
            1,
            (rect.left + AUTO_SCROLL_EDGE_PX - active.lastClientX) /
              AUTO_SCROLL_EDGE_PX,
          );
          scrollDelta = -Math.ceil(ratio * AUTO_SCROLL_MAX_STEP_PX);
        }
        if (scrollDelta !== 0) {
          const prevLeft = container.scrollLeft;
          container.scrollLeft += scrollDelta;
          if (container.scrollLeft !== prevLeft) {
            syncSessionFromPointer(active.lastClientX);
          }
        }
      }
      rafRef.current = window.requestAnimationFrame(stepAutoScroll);
    };
    rafRef.current = window.requestAnimationFrame(stepAutoScroll);
  };

  const nudgeEdgeByKey = (
    e: KeyboardEvent<HTMLElement>,
    task: TaskModel,
    edge: "start" | "end",
  ) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.key === "ArrowRight" ? 1 : -1;
    const next = computeDraggedDates(task.start, task.end, edge, step);
    onSelect(task.id);
    if (next.start !== task.start || next.end !== task.end) {
      plannerActions.setTaskDates(task.id, next.start, next.end);
    }
  };

  const activeHeaderBounds = dragPreview
    ? computeVisibleBarBounds(
        dragPreview.draftStart,
        dragPreview.draftEnd,
        rangeStart,
        totalDays,
      )
    : null;

  return (
    <div className="overflow-hidden rounded-xl border border-edge bg-white">
      <div ref={scrollRef} className="overflow-x-auto">
        <div style={{ minWidth }}>
          <div className="flex border-b border-edge bg-panel">
            <div className="w-[220px] flex-none px-3.5 py-2.5 text-xs text-muted">任务</div>
            <div
              className="relative grid flex-1"
              style={{ gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` }}
            >
              {weekStarts.map((w) => (
                <div key={w} className="border-l border-edge-soft px-2 py-2.5 text-xs text-muted">
                  {formatMD(w)}
                </div>
              ))}
              {activeHeaderBounds && activeHeaderBounds.widthPct > 0 && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-0 h-0.5 bg-accent"
                  style={{
                    left: `${activeHeaderBounds.leftPct}%`,
                    width: `${activeHeaderBounds.widthPct}%`,
                  }}
                />
              )}
            </div>
          </div>

          {lines.map((line) => {
            const own = tasks.filter((t) => t.lineId === line.id);
            const canReorderLine = own.length > 1;
            return (
              <div
                key={line.id}
                onDragLeave={(e) => {
                  if (
                    !e.currentTarget.contains(e.relatedTarget as Node | null) &&
                    rowDropTargetRef.current?.lineId === line.id
                  ) {
                    setActiveRowDropTarget(null);
                  }
                }}
              >
                <div
                  onDragOver={() => {
                    if (draggingRowRef.current) {
                      setActiveRowDropTarget(null);
                    }
                  }}
                  className="flex items-center gap-2 border-b border-edge-soft bg-[#F7F8FA] px-3.5 py-2 text-[13px] font-semibold"
                >
                  <span
                    aria-hidden="true"
                    className="size-2.5 flex-none rounded-[3px]"
                    style={{ background: line.color }}
                  />
                  <span className="flex-none">{line.name}</span>
                  {line.background && (
                    <span
                      title={line.background}
                      className="min-w-0 truncate text-xs font-normal text-muted"
                    >
                      · {line.background.replace(/\s+/g, " ")}
                    </span>
                  )}
                  {onEditLineBackground && (
                    <button
                      type="button"
                      onClick={() => onEditLineBackground(line.id)}
                      className="ml-auto flex-none rounded-md px-2 py-0.5 text-xs font-medium text-muted transition-colors hover:bg-white hover:text-accent"
                    >
                      {line.background ? "编辑背景" : "+ 项目背景"}
                    </button>
                  )}
                </div>
                {own.length === 0 && (
                  <div className="border-b border-edge-soft px-3.5 py-2.5 text-xs text-muted">
                    这条线还没有任务
                  </div>
                )}
                {own.map((t, rowIndex) => {
                  const selected = t.id === selectedId;
                  const isDraggingThis = dragPreview?.taskId === t.id;
                  const isDraggingThisRow =
                    draggingRow?.lineId === line.id && draggingRow.taskId === t.id;
                  const showRowIndicatorBefore =
                    rowDropTarget?.lineId === line.id &&
                    rowDropTarget.insertIndex === rowIndex;
                  const showRowIndicatorAfter =
                    rowDropTarget?.lineId === line.id &&
                    rowIndex === own.length - 1 &&
                    rowDropTarget.insertIndex === own.length;
                  const displayStart = isDraggingThis ? dragPreview.draftStart : t.start;
                  const displayEnd = isDraggingThis ? dragPreview.draftEnd : t.end;
                  const bounds = computeVisibleBarBounds(
                    displayStart,
                    displayEnd,
                    rangeStart,
                    totalDays,
                  );
                  const barCenterPct = bounds.leftPct + bounds.widthPct / 2;
                  const tooltipAlignClass =
                    barCenterPct < 14
                      ? "left-0"
                      : barCenterPct > 86
                        ? "right-0"
                        : "left-1/2 -translate-x-1/2";
                  const barStyle =
                    bounds.widthPct > 0
                      ? { left: `${bounds.leftPct}%`, width: `${bounds.widthPct}%` }
                      : bounds.clippedEnd
                        ? { left: "calc(100% - 4px)", width: "4px" }
                        : { left: "0%", width: "4px" };
                  const isDraggingLeft =
                    isDraggingThis && dragPreview.mode === "start";
                  const isDraggingRight =
                    isDraggingThis && dragPreview.mode === "end";
                  const showHandlesVisible = selected || isDraggingThis;

                  const handleRowDragOver = (e: DragEvent<HTMLDivElement>) => {
                    const active = draggingRowRef.current;
                    if (!active) return;
                    if (active.lineId !== line.id) {
                      setActiveRowDropTarget(null);
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = "move";
                    const fromIndex = own.findIndex(
                      (item) => item.id === active.taskId,
                    );
                    const rect = e.currentTarget.getBoundingClientRect();
                    const nextInsert = computeTaskDropInsertIndex({
                      fromIndex,
                      overIndex: rowIndex,
                      pointerPos: e.clientY,
                      rectStart: rect.top,
                      rectSize: rect.height,
                    });
                    setActiveRowDropTarget(
                      nextInsert === null
                        ? null
                        : { lineId: line.id, insertIndex: nextInsert },
                    );
                  };

                  const handleRowDrop = (e: DragEvent<HTMLDivElement>) => {
                    const fromMime = parseTaskDragPayload(
                      e.dataTransfer.getData(TASK_DRAG_MIME),
                    );
                    const active =
                      draggingRowRef.current ??
                      (fromMime && own.some((item) => item.id === fromMime.taskId)
                        ? { lineId: line.id, taskId: fromMime.taskId }
                        : null);
                    if (!active || active.lineId !== line.id) {
                      clearRowDrag();
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    const fromIndex = own.findIndex(
                      (item) => item.id === active.taskId,
                    );
                    const rect = e.currentTarget.getBoundingClientRect();
                    const fallbackInsert =
                      rowDropTargetRef.current?.lineId === line.id
                        ? rowDropTargetRef.current.insertIndex
                        : null;
                    const effectiveInsert =
                      e.clientX === 0 &&
                      e.clientY === 0 &&
                      fallbackInsert !== null
                        ? fallbackInsert
                        : computeTaskDropInsertIndex({
                            fromIndex,
                            overIndex: rowIndex,
                            pointerPos: e.clientY,
                            rectStart: rect.top,
                            rectSize: rect.height,
                          });
                    clearRowDrag();
                    const placement = resolveTaskDropPlacement(
                      own,
                      active.taskId,
                      effectiveInsert,
                    );
                    if (placement) {
                      plannerActions.reorderTask(active.taskId, placement);
                      onSelect(active.taskId);
                    }
                  };

                  return (
                    <div
                      key={t.id}
                      data-timeline-task-id={t.id}
                      onDragOver={handleRowDragOver}
                      onDrop={handleRowDrop}
                      className={`group/row relative flex border-b border-edge-soft transition-opacity ${
                        isDraggingThis ? "bg-[#F9FBFF]" : ""
                      } ${isDraggingThisRow ? "bg-[#F7F9FC] opacity-40" : ""}`}
                    >
                      {showRowIndicatorBefore && (
                        <div
                          aria-hidden="true"
                          data-drop-indicator="vertical-before"
                          className="pointer-events-none absolute -top-[1px] right-0 left-0 z-30 flex items-center"
                        >
                          <span className="ml-1 size-1.5 rounded-full bg-accent" />
                          <span className="h-[2px] flex-1 rounded-full bg-accent" />
                        </div>
                      )}
                      {showRowIndicatorAfter && (
                        <div
                          aria-hidden="true"
                          data-drop-indicator="vertical-after"
                          className="pointer-events-none absolute right-0 -bottom-[1px] left-0 z-30 flex items-center"
                        >
                          <span className="ml-1 size-1.5 rounded-full bg-accent" />
                          <span className="h-[2px] flex-1 rounded-full bg-accent" />
                        </div>
                      )}
                      <div
                        draggable={canReorderLine}
                        onMouseDown={(e) => {
                          blockRowDragRef.current = isTaskInteractiveControl(
                            e.target,
                          );
                        }}
                        onMouseUp={() => {
                          blockRowDragRef.current = false;
                        }}
                        onDragStart={(e) => {
                          if (
                            !canReorderLine ||
                            blockRowDragRef.current ||
                            sessionRef.current !== null
                          ) {
                            e.preventDefault();
                            return;
                          }
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData(
                            TASK_DRAG_MIME,
                            serializeTaskDragPayload({ taskId: t.id }),
                          );
                          e.dataTransfer.setData("text/plain", t.id);
                          const active = { lineId: line.id, taskId: t.id };
                          draggingRowRef.current = active;
                          rowDropTargetRef.current = null;
                          setDraggingRow(active);
                          setRowDropTarget(null);
                        }}
                        onDragEnd={clearRowDrag}
                        className={`flex w-[220px] flex-none items-center gap-1 pr-1.5 ${
                          canReorderLine
                            ? "cursor-grab select-none pl-1.5 active:cursor-grabbing"
                            : "pl-3.5"
                        }`}
                      >
                        {canReorderLine && (
                          <span
                            ref={(el) => {
                              if (el) rowHandleRefs.current.set(t.id, el);
                              else rowHandleRefs.current.delete(t.id);
                            }}
                            role="button"
                            tabIndex={0}
                            data-drag-handle="true"
                            aria-label={`拖动调整主任务「${t.title}」在工作线中的顺序，或按上下方向键移动`}
                            title="拖动调整排序（聚焦后也可用 ↑ / ↓ 键移动）"
                            onKeyDown={(e) => {
                              if (e.key === "ArrowUp" && rowIndex > 0) {
                                e.preventDefault();
                                moveRowByKeyboard(t.id, {
                                  beforeTaskId: own[rowIndex - 1].id,
                                });
                              } else if (
                                e.key === "ArrowDown" &&
                                rowIndex < own.length - 1
                              ) {
                                e.preventDefault();
                                moveRowByKeyboard(t.id, {
                                  afterTaskId: own[rowIndex + 1].id,
                                });
                              }
                            }}
                            className="inline-flex h-6 w-4 flex-none cursor-grab items-center justify-center rounded text-faint opacity-45 transition-all group-hover/row:opacity-100 hover:bg-edge-soft hover:text-ink-2 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent active:cursor-grabbing"
                          >
                            <GripVerticalIcon size={13} />
                          </span>
                        )}
                        <div
                          role="button"
                          tabIndex={0}
                          data-drag-handle="true"
                          onClick={() => onSelect(t.id)}
                          onKeyDown={(e) => {
                            if (e.target !== e.currentTarget) return;
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              onSelect(t.id);
                            }
                          }}
                          className={`flex min-w-0 flex-1 items-center gap-1.5 py-2.5 text-left text-[13px] hover:text-accent focus-visible:outline-2 focus-visible:outline-accent ${
                            canReorderLine ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
                          } ${selected ? "font-semibold" : ""}`}
                        >
                          <span className="min-w-0 flex-1 truncate">{t.title}</span>
                          <TaskAgentBadge
                            dispatches={dispatchesByTask?.get(t.id) ?? []}
                            variant="compact"
                            nowMs={nowMs}
                            onFocus={onFocusAgent}
                            focusingId={focusingAgentId}
                          />
                        </div>
                        {onDeleteTask && (
                          <button
                            type="button"
                            draggable={false}
                            aria-label={`删除主任务「${t.title}」`}
                            title="删除主任务"
                            onMouseDown={(e) => e.stopPropagation()}
                            onDragStart={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteTask(t);
                            }}
                            className={`inline-flex size-6 flex-none items-center justify-center rounded-md text-faint transition-all hover:bg-[#FDECEC] hover:text-[#B42318] focus-visible:opacity-100 ${
                              selected
                                ? "opacity-65 group-hover/row:opacity-100"
                                : "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100"
                            }`}
                          >
                            <TrashIcon size={13} />
                          </button>
                        )}
                      </div>
                      <div
                        data-timeline-track
                        className="relative min-h-11 flex-1"
                        style={{ backgroundImage: trackGrid }}
                      >
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-y-0 w-0.5 bg-today"
                          style={{ left: `${todayLeft}%` }}
                        />

                        {isDraggingThis && bounds.widthPct > 0 && (
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-y-0 bg-accent/[0.08]"
                            style={{
                              left: `${bounds.leftPct}%`,
                              width: `${bounds.widthPct}%`,
                            }}
                          />
                        )}
                        {isDraggingLeft && !bounds.clippedStart && (
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-y-0 z-10 w-px bg-accent/80"
                            style={{ left: `${bounds.leftPct}%` }}
                          />
                        )}
                        {isDraggingRight && !bounds.clippedEnd && (
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-y-0 z-10 w-px bg-accent/80"
                            style={{ left: `${bounds.leftPct + bounds.widthPct}%` }}
                          />
                        )}

                        <div
                          className="group/bar absolute top-[9px] h-[26px]"
                          style={{
                            ...barStyle,
                            zIndex: isDraggingThis ? 20 : selected ? 10 : 1,
                          }}
                        >
                          {isDraggingThis && (
                            <div
                              role="status"
                              aria-live="polite"
                              className={`pointer-events-none absolute bottom-[calc(100%+6px)] z-30 rounded-md bg-ink px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-white shadow-[0_4px_12px_rgba(20,24,32,.22)] ${tooltipAlignClass}`}
                            >
                              {bounds.clippedStart ? "← " : ""}
                              {formatMD(displayStart)} – {formatMD(displayEnd)} ·{" "}
                              {bounds.durationDays} 天
                              {bounds.clippedEnd ? " →" : ""}
                            </div>
                          )}

                          <div
                            role="button"
                            tabIndex={0}
                            aria-pressed={selected}
                            aria-label={`${t.title}：${formatMD(displayStart)} 到 ${formatMD(displayEnd)}，完成 ${t.pct}%`}
                            title={`${t.title}：${formatMD(displayStart)} – ${formatMD(displayEnd)}（${bounds.durationDays} 天）`}
                            onPointerDown={(e) => beginDrag(e, t, "move")}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelect(t.id);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                onSelect(t.id);
                              }
                            }}
                            className={`flex h-full w-full touch-none select-none items-center overflow-hidden rounded-md px-2 text-left text-xs font-semibold whitespace-nowrap text-white transition-shadow focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink ${
                              isDraggingThis
                                ? dragPreview.mode === "move"
                                  ? "cursor-grabbing shadow-[0_4px_12px_rgba(20,24,32,.22)]"
                                  : "cursor-ew-resize shadow-[0_4px_12px_rgba(20,24,32,.22)]"
                                : "cursor-grab"
                            } ${bounds.clippedStart ? "rounded-l-none" : ""} ${bounds.clippedEnd ? "rounded-r-none" : ""}`}
                            style={{
                              background: t.status === "done" ? `${t.color}99` : t.color,
                              outline:
                                selected || isDraggingThis
                                  ? "2px solid #1A1D23"
                                  : undefined,
                              outlineOffset: 1,
                            }}
                          >
                            {bounds.widthPct >= 3.5 ? `${t.pct}%` : ""}
                          </div>

                          <div
                            role="slider"
                            tabIndex={0}
                            data-resize-handle="start"
                            aria-label={`调整「${t.title}」开始日期`}
                            aria-valuenow={diffDays(rangeStart, displayStart)}
                            aria-valuemax={diffDays(rangeStart, displayEnd)}
                            aria-valuetext={formatMD(displayStart)}
                            title={`拖动调整开始日期（当前 ${formatMD(displayStart)}）`}
                            onPointerDown={(e) => beginDrag(e, t, "start")}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelect(t.id);
                            }}
                            onKeyDown={(e) => nudgeEdgeByKey(e, t, "start")}
                            className="group/handle absolute inset-y-0 -left-[6px] z-10 flex w-[10px] cursor-ew-resize touch-none items-center justify-center rounded-l-md focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                          >
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none w-[3px] rounded-full transition-all ${
                                isDraggingLeft
                                  ? "h-4 bg-ink shadow-[0_0_0_1.5px_#fff]"
                                  : showHandlesVisible
                                    ? "h-3.5 bg-white shadow-[0_0_0_1px_rgba(26,29,35,0.4)] group-hover/handle:h-4 group-hover/handle:bg-ink group-hover/handle:shadow-[0_0_0_1.5px_#fff]"
                                    : "h-3 bg-white/0 group-hover/bar:h-3.5 group-hover/bar:bg-white/95 group-hover/bar:shadow-[0_0_0_1px_rgba(26,29,35,0.32)] group-hover/handle:h-4 group-hover/handle:bg-ink group-hover/handle:shadow-[0_0_0_1.5px_#fff]"
                              }`}
                            />
                          </div>

                          <div
                            role="slider"
                            tabIndex={0}
                            data-resize-handle="end"
                            aria-label={`调整「${t.title}」截止日期`}
                            aria-valuenow={diffDays(rangeStart, displayEnd)}
                            aria-valuemin={diffDays(rangeStart, displayStart)}
                            aria-valuetext={formatMD(displayEnd)}
                            title={`拖动调整截止日期（当前 ${formatMD(displayEnd)}）`}
                            onPointerDown={(e) => beginDrag(e, t, "end")}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelect(t.id);
                            }}
                            onKeyDown={(e) => nudgeEdgeByKey(e, t, "end")}
                            className="group/handle absolute inset-y-0 -right-[6px] z-10 flex w-[10px] cursor-ew-resize touch-none items-center justify-center rounded-r-md focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                          >
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none w-[3px] rounded-full transition-all ${
                                isDraggingRight
                                  ? "h-4 bg-ink shadow-[0_0_0_1.5px_#fff]"
                                  : showHandlesVisible
                                    ? "h-3.5 bg-white shadow-[0_0_0_1px_rgba(26,29,35,0.4)] group-hover/handle:h-4 group-hover/handle:bg-ink group-hover/handle:shadow-[0_0_0_1.5px_#fff]"
                                    : "h-3 bg-white/0 group-hover/bar:h-3.5 group-hover/bar:bg-white/95 group-hover/bar:shadow-[0_0_0_1px_rgba(26,29,35,0.32)] group-hover/handle:h-4 group-hover/handle:bg-ink group-hover/handle:shadow-[0_0_0_1.5px_#fff]"
                              }`}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
          {lines.length === 0 && (
            <p className="px-3.5 py-6 text-center text-sm text-muted">
              还没有工作线，先在泳道视图添加一条吧。
            </p>
          )}
        </div>
      </div>
      {tasks.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-edge-soft px-3.5 py-2 text-xs text-muted">
          <span>拖动左侧任务可调整工作线内排序；拖动任务条两端可调整起止日期，拖动中间可整体平移</span>
          <span>拖拽中按 Esc 可取消</span>
        </div>
      )}
    </div>
  );
}
