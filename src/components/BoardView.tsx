"use client";

import { Fragment, useRef, useState, type DragEvent } from "react";
import type { AgentDispatchRecord } from "@/lib/agentDispatches";
import { subtaskSummary, type LineModel, type TaskModel } from "@/lib/derive";
import { formatMD } from "@/lib/dates";
import { plannerActions } from "@/lib/store";
import {
  computeTaskDropInsertIndex,
  detectCardDragAxis,
  isTaskInteractiveControl,
  parseTaskDragPayload,
  resolveTaskDropPlacement,
  serializeTaskDragPayload,
  TASK_DRAG_MIME,
  type DragAxis,
  type TaskDropPlacement,
} from "@/lib/taskDrag";
import { STATUS_LABEL, STATUS_ORDER, type Status } from "@/lib/types";
import { AddLineForm } from "./AddLineForm";
import { TaskAgentBadge } from "./AgentStatusBadge";
import { ColorDot, GripVerticalIcon, ProgressBar, TrashIcon } from "./ui";

/** 「待开始」每格最多显示的任务数，其余收起。 */
const TODO_CAP = 3;

interface Props {
  lines: LineModel[];
  tasks: TaskModel[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDeleteTask?: (task: TaskModel) => void;
  onEditLineBackground?: (lineId: string) => void;
  dispatchesByTask?: Map<string, AgentDispatchRecord[]>;
  nowMs?: number;
  onFocusAgent?: (record: AgentDispatchRecord) => void;
  focusingAgentId?: string | null;
}

interface BoardDropTarget {
  key: string;
  insertIndex: number | null;
  overIndex: number | null;
  edge: "before" | "after" | null;
  axis: DragAxis;
  appendToAll?: boolean;
}

interface DropIndicatorSpec {
  edge: "before" | "after";
  axis: DragAxis;
}

export function BoardView({
  lines,
  tasks,
  selectedId,
  onSelect,
  onDeleteTask,
  onEditLineBackground,
  dispatchesByTask,
  nowMs,
  onFocusAgent,
  focusingAgentId,
}: Props) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [addingLine, setAddingLine] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<BoardDropTarget | null>(null);

  const draggingIdRef = useRef<string | null>(null);
  const dropTargetRef = useRef<BoardDropTarget | null>(null);
  const blockDragRef = useRef(false);
  const handleRefs = useRef(new Map<string, HTMLElement>());

  const draggingTask = draggingId
    ? (tasks.find((t) => t.id === draggingId) ?? null)
    : null;
  const sourceKey = draggingTask
    ? `${draggingTask.lineId}:${draggingTask.status}`
    : null;

  const setActiveDropTarget = (next: BoardDropTarget | null) => {
    const prev = dropTargetRef.current;
    if (
      prev?.key === next?.key &&
      prev?.insertIndex === next?.insertIndex &&
      prev?.overIndex === next?.overIndex &&
      prev?.edge === next?.edge &&
      prev?.axis === next?.axis &&
      Boolean(prev?.appendToAll) === Boolean(next?.appendToAll)
    ) {
      return;
    }
    dropTargetRef.current = next;
    setDropTarget(next);
  };

  const clearDrag = () => {
    draggingIdRef.current = null;
    dropTargetRef.current = null;
    blockDragRef.current = false;
    setDraggingId(null);
    setDropTarget(null);
  };

  const moveTaskByKeyboard = (taskId: string, placement: TaskDropPlacement) => {
    plannerActions.reorderTask(taskId, placement);
    onSelect(taskId);
    window.requestAnimationFrame(() => {
      handleRefs.current.get(taskId)?.focus();
    });
  };

  return (
    <div className="overflow-hidden rounded-xl border border-edge bg-white">
      <div className="overflow-x-auto">
        <div className="grid min-w-[950px] grid-cols-[200px_repeat(3,minmax(250px,1fr))]">
          <div className="border-b border-edge bg-panel px-3.5 py-3 text-xs text-muted">
            工作线 \ 状态
          </div>
          {STATUS_ORDER.map((status) => (
            <div
              key={status}
              className="border-b border-l border-b-edge border-l-edge-soft bg-panel px-3.5 py-3 text-[13px] font-semibold text-ink-2"
            >
              {STATUS_LABEL[status]}
              <span className="ml-2 font-normal text-muted">
                {tasks.filter((t) => t.status === status).length} 项
              </span>
            </div>
          ))}

          {lines.map((line) => (
            <Fragment key={line.id}>
              <div className="flex flex-col gap-2 border-b border-edge-soft bg-white p-3.5">
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
                    <ColorDot color={line.color} size={10} square />
                    <span className="truncate">{line.name}</span>
                  </div>
                  {onEditLineBackground && (
                    <button
                      type="button"
                      onClick={() => onEditLineBackground(line.id)}
                      title={line.background ? "编辑项目背景" : "添加项目背景"}
                      className="flex-none rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted transition-colors hover:bg-panel hover:text-accent"
                    >
                      {line.background ? "编辑背景" : "+ 背景"}
                    </button>
                  )}
                </div>
                <ProgressBar pct={line.pct} color={line.color} label={`${line.name}完成度`} />
                <span className="text-xs text-muted">
                  完成 {line.pct}% · 负责人 {line.lead}
                </span>
                {line.background && (
                  <button
                    type="button"
                    onClick={() => onEditLineBackground?.(line.id)}
                    title={line.background}
                    className="mt-0.5 rounded-lg border border-edge-soft bg-panel px-2 py-1.5 text-left text-[11px] leading-[1.45] text-ink-2 transition-colors hover:border-[#C4C9D2] hover:bg-[#F3F5F8]"
                  >
                    <span className="line-clamp-2 whitespace-pre-line">{line.background}</span>
                  </button>
                )}
              </div>
              {STATUS_ORDER.map((status) => {
                const key = `${line.id}:${status}`;
                const cellTasks = tasks.filter(
                  (t) => t.lineId === line.id && t.status === status,
                );
                const isSameCell = draggingTask !== null && key === sourceKey;
                const canDropCrossCell = draggingTask !== null && key !== sourceKey;
                const cellDropTarget =
                  dropTarget?.key === key ? dropTarget : null;
                return (
                  <Cell
                    key={key}
                    cellKey={key}
                    status={status}
                    tasks={cellTasks}
                    open={!!expanded[key]}
                    onToggle={() =>
                      setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))
                    }
                    selectedId={selectedId}
                    onSelect={onSelect}
                    onDeleteTask={onDeleteTask}
                    draggingId={draggingId}
                    draggingIdRef={draggingIdRef}
                    dropTargetRef={dropTargetRef}
                    blockDragRef={blockDragRef}
                    handleRefs={handleRefs}
                    isSameCell={isSameCell}
                    canDropCrossCell={canDropCrossCell}
                    cellDropTarget={cellDropTarget}
                    onDragStart={(taskId) => {
                      draggingIdRef.current = taskId;
                      dropTargetRef.current = null;
                      setDraggingId(taskId);
                      setDropTarget(null);
                    }}
                    onDragEnd={clearDrag}
                    onUpdateDropTarget={setActiveDropTarget}
                    onLeaveCell={() => {
                      if (dropTargetRef.current?.key === key) {
                        setActiveDropTarget(null);
                      }
                    }}
                    onCommitDrop={(taskId, placement, crossCell) => {
                      if (!crossCell) {
                        if (placement) {
                          plannerActions.reorderTask(taskId, placement);
                          onSelect(taskId);
                        }
                      } else {
                        if (status === "todo" && cellTasks.length >= TODO_CAP) {
                          setExpanded((prev) => ({ ...prev, [key]: true }));
                        }
                        plannerActions.moveTask(taskId, line.id, status, placement);
                        onSelect(taskId);
                      }
                      clearDrag();
                    }}
                    onKeyboardReorder={moveTaskByKeyboard}
                    dispatchesByTask={dispatchesByTask}
                    nowMs={nowMs}
                    onFocusAgent={onFocusAgent}
                    focusingAgentId={focusingAgentId}
                  />
                );
              })}
            </Fragment>
          ))}
        </div>
        {lines.length === 0 && (
          <p className="px-3.5 py-6 text-center text-sm text-muted">
            还没有工作线，先添加一条吧。
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
        {addingLine ? (
          <AddLineForm onDone={() => setAddingLine(false)} />
        ) : (
          <>
            <button
              type="button"
              onClick={() => setAddingLine(true)}
              className="min-h-10 rounded-lg border border-dashed border-[#C4C9D2] bg-white px-3.5 text-[13px] font-semibold text-ink-2 hover:bg-panel"
            >
              + 添加工作线
            </button>
            {tasks.length > 0 && (
              <span className="text-xs text-muted">
                拖动任务卡片可调整排序、跨列改状态或跨工作线移动
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Cell({
  cellKey,
  status,
  tasks,
  open,
  onToggle,
  selectedId,
  onSelect,
  onDeleteTask,
  draggingId,
  draggingIdRef,
  dropTargetRef,
  blockDragRef,
  handleRefs,
  isSameCell,
  canDropCrossCell,
  cellDropTarget,
  onDragStart,
  onDragEnd,
  onUpdateDropTarget,
  onLeaveCell,
  onCommitDrop,
  onKeyboardReorder,
  dispatchesByTask,
  nowMs,
  onFocusAgent,
  focusingAgentId,
}: {
  cellKey: string;
  status: Status;
  tasks: TaskModel[];
  open: boolean;
  onToggle: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDeleteTask?: (task: TaskModel) => void;
  draggingId: string | null;
  draggingIdRef: React.RefObject<string | null>;
  dropTargetRef: React.RefObject<BoardDropTarget | null>;
  blockDragRef: React.RefObject<boolean>;
  handleRefs: React.RefObject<Map<string, HTMLElement>>;
  isSameCell: boolean;
  canDropCrossCell: boolean;
  cellDropTarget: BoardDropTarget | null;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  onUpdateDropTarget: (next: BoardDropTarget | null) => void;
  onLeaveCell: () => void;
  onCommitDrop: (
    taskId: string,
    placement: TaskDropPlacement | null,
    crossCell: boolean,
  ) => void;
  onKeyboardReorder: (taskId: string, placement: TaskDropPlacement) => void;
  dispatchesByTask?: Map<string, AgentDispatchRecord[]>;
  nowMs?: number;
  onFocusAgent?: (record: AgentDispatchRecord) => void;
  focusingAgentId?: string | null;
}) {
  const compact = status === "todo";
  const capped = compact && tasks.length > TODO_CAP;
  const shown = capped && !open ? tasks.slice(0, TODO_CAP) : tasks;
  const canReorderShown = shown.length > 1;
  const isOverCrossCell = canDropCrossCell && cellDropTarget !== null;

  const getDraggedTaskId = (e: DragEvent): string | null => {
    if (draggingIdRef.current) return draggingIdRef.current;
    return parseTaskDragPayload(e.dataTransfer.getData(TASK_DRAG_MIME))?.taskId ?? null;
  };

  const handleItemDragOver = (
    e: DragEvent<HTMLDivElement>,
    index: number,
  ) => {
    const activeId = draggingIdRef.current;
    if (!activeId) return;
    if (isSameCell && !canReorderShown) return;

    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";

    const axis: DragAxis = compact ? "vertical" : detectCardDragAxis(e.currentTarget);
    const fromIndex = shown.findIndex((item) => item.id === activeId);
    const rect = e.currentTarget.getBoundingClientRect();
    const nextInsert = computeTaskDropInsertIndex({
      fromIndex,
      overIndex: index,
      pointerPos: axis === "horizontal" ? e.clientX : e.clientY,
      rectStart: axis === "horizontal" ? rect.left : rect.top,
      rectSize: axis === "horizontal" ? rect.width : rect.height,
    });

    if (nextInsert === null) {
      onUpdateDropTarget(null);
      return;
    }

    onUpdateDropTarget({
      key: cellKey,
      insertIndex: nextInsert,
      overIndex: index,
      edge: nextInsert <= index ? "before" : "after",
      axis,
    });
  };

  const handleItemDrop = (
    e: DragEvent<HTMLDivElement>,
    index: number,
  ) => {
    const activeId = getDraggedTaskId(e);
    if (!activeId) {
      onDragEnd();
      return;
    }
    const crossCell = !tasks.some((item) => item.id === activeId);
    if (!crossCell && !canReorderShown) {
      onDragEnd();
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    const axis: DragAxis = compact ? "vertical" : detectCardDragAxis(e.currentTarget);
    const fromIndex = shown.findIndex((item) => item.id === activeId);
    const rect = e.currentTarget.getBoundingClientRect();
    const fallbackInsert =
      dropTargetRef.current?.key === cellKey
        ? dropTargetRef.current.insertIndex
        : null;
    const effectiveInsert =
      e.clientX === 0 && e.clientY === 0 && fallbackInsert !== null
        ? fallbackInsert
        : computeTaskDropInsertIndex({
            fromIndex,
            overIndex: index,
            pointerPos: axis === "horizontal" ? e.clientX : e.clientY,
            rectStart: axis === "horizontal" ? rect.left : rect.top,
            rectSize: axis === "horizontal" ? rect.width : rect.height,
          });

    const placement = resolveTaskDropPlacement(shown, activeId, effectiveInsert);
    onCommitDrop(activeId, placement, crossCell);
  };

  return (
    <div
      data-board-cell={cellKey}
      onDragOver={(e) => {
        const activeId = draggingIdRef.current;
        if (!activeId) return;
        if (isSameCell && !canReorderShown) return;

        e.preventDefault();
        e.dataTransfer.dropEffect = "move";

        if (shown.length === 0) {
          if (!isSameCell) {
            onUpdateDropTarget({
              key: cellKey,
              insertIndex: null,
              overIndex: null,
              edge: null,
              axis: "vertical",
            });
          }
          return;
        }

        const items = Array.from(
          e.currentTarget.querySelectorAll<HTMLElement>("[data-board-task-item]"),
        );
        if (items.length === 0) return;

        const firstEl = items[0];
        const lastEl = items[items.length - 1];
        const firstRect = firstEl.getBoundingClientRect();
        const lastRect = lastEl.getBoundingClientRect();
        const fromIndex = shown.findIndex((item) => item.id === activeId);

        if (e.clientY < firstRect.top) {
          if (!isSameCell || fromIndex !== 0) {
            onUpdateDropTarget({
              key: cellKey,
              insertIndex: 0,
              overIndex: 0,
              edge: "before",
              axis: compact ? "vertical" : detectCardDragAxis(firstEl),
            });
          } else {
            onUpdateDropTarget(null);
          }
          return;
        }

        const lastAxis: DragAxis = compact
          ? "vertical"
          : detectCardDragAxis(lastEl);
        const pastLastCard =
          e.clientY > lastRect.bottom ||
          (lastAxis === "horizontal" &&
            e.clientY >= lastRect.top &&
            e.clientX > lastRect.right);

        if (pastLastCard) {
          if (!isSameCell) {
            onUpdateDropTarget({
              key: cellKey,
              insertIndex: shown.length,
              overIndex: shown.length - 1,
              edge: "after",
              axis: lastAxis,
              appendToAll: capped && !open,
            });
          } else if (fromIndex !== shown.length - 1) {
            onUpdateDropTarget({
              key: cellKey,
              insertIndex: shown.length,
              overIndex: shown.length - 1,
              edge: "after",
              axis: lastAxis,
            });
          } else {
            onUpdateDropTarget(null);
          }
          return;
        }

        // 光标落在卡片间隙或内边距中：保留已有目标，避免闪烁；若是刚进入跨列单元格则默认指向末尾
        if (dropTargetRef.current?.key === cellKey) {
          return;
        }
        if (!isSameCell) {
          onUpdateDropTarget({
            key: cellKey,
            insertIndex: shown.length,
            overIndex: shown.length - 1,
            edge: "after",
            axis: lastAxis,
            appendToAll: capped && !open,
          });
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          onLeaveCell();
        }
      }}
      onDrop={(e) => {
        const activeId = getDraggedTaskId(e);
        if (!activeId) {
          onDragEnd();
          return;
        }
        const crossCell = !tasks.some((item) => item.id === activeId);
        if (!crossCell && !canReorderShown) {
          onDragEnd();
          return;
        }
        e.preventDefault();

        const currentTarget =
          dropTargetRef.current?.key === cellKey ? dropTargetRef.current : null;

        if (!crossCell) {
          const placement = currentTarget
            ? resolveTaskDropPlacement(shown, activeId, currentTarget.insertIndex)
            : null;
          onCommitDrop(activeId, placement, false);
          return;
        }

        const placement = currentTarget?.appendToAll
          ? resolveTaskDropPlacement(tasks, activeId, tasks.length)
          : currentTarget && currentTarget.insertIndex !== null
            ? resolveTaskDropPlacement(shown, activeId, currentTarget.insertIndex)
            : tasks.length > 0
              ? resolveTaskDropPlacement(tasks, activeId, tasks.length)
              : null;
        onCommitDrop(activeId, placement, true);
      }}
      className={`flex min-h-[92px] flex-wrap content-start gap-2 border-b border-l border-edge-soft p-2.5 transition-colors ${
        isOverCrossCell
          ? "bg-[#EEF3FF] ring-2 ring-inset ring-accent/60"
          : canDropCrossCell
            ? "bg-[#F9FAFC]"
            : "bg-[#FCFCFD]"
      }`}
    >
      {shown.map((t, index) => {
        const dropIndicator: DropIndicatorSpec | null =
          cellDropTarget &&
          cellDropTarget.overIndex === index &&
          cellDropTarget.edge !== null
            ? { edge: cellDropTarget.edge, axis: cellDropTarget.axis }
            : null;
        const movePrev =
          index > 0
            ? () => onKeyboardReorder(t.id, { beforeTaskId: shown[index - 1].id })
            : undefined;
        const moveNext =
          index < shown.length - 1
            ? () => onKeyboardReorder(t.id, { afterTaskId: shown[index + 1].id })
            : undefined;

        return compact ? (
          <CompactRow
            key={t.id}
            task={t}
            dispatches={dispatchesByTask?.get(t.id) ?? []}
            nowMs={nowMs}
            selected={t.id === selectedId}
            dragging={t.id === draggingId}
            canReorder={canReorderShown}
            dropIndicator={dropIndicator}
            blockDragRef={blockDragRef}
            setHandleRef={(el) => {
              if (el) handleRefs.current.set(t.id, el);
              else handleRefs.current.delete(t.id);
            }}
            onSelect={onSelect}
            onDeleteTask={onDeleteTask}
            onDragStart={onDragStart}
            onDragOver={(e) => handleItemDragOver(e, index)}
            onDrop={(e) => handleItemDrop(e, index)}
            onDragEnd={onDragEnd}
            onMovePrev={movePrev}
            onMoveNext={moveNext}
            onFocusAgent={onFocusAgent}
            focusingAgentId={focusingAgentId}
          />
        ) : (
          <TaskCard
            key={t.id}
            task={t}
            dispatches={dispatchesByTask?.get(t.id) ?? []}
            nowMs={nowMs}
            selected={t.id === selectedId}
            dragging={t.id === draggingId}
            canReorder={canReorderShown}
            dropIndicator={dropIndicator}
            blockDragRef={blockDragRef}
            setHandleRef={(el) => {
              if (el) handleRefs.current.set(t.id, el);
              else handleRefs.current.delete(t.id);
            }}
            onSelect={onSelect}
            onDeleteTask={onDeleteTask}
            onDragStart={onDragStart}
            onDragOver={(e) => handleItemDragOver(e, index)}
            onDrop={(e) => handleItemDrop(e, index)}
            onDragEnd={onDragEnd}
            onMovePrev={movePrev}
            onMoveNext={moveNext}
            onFocusAgent={onFocusAgent}
            focusingAgentId={focusingAgentId}
          />
        );
      })}
      {isOverCrossCell && shown.length === 0 && (
        <div className="pointer-events-none flex min-h-[72px] w-full items-center justify-center rounded-lg border border-dashed border-accent/50 text-xs font-medium text-accent">
          松手移到这里
        </div>
      )}
      {capped && (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="min-h-9 w-full rounded-lg border border-dashed border-[#C4C9D2] bg-white text-xs font-semibold text-ink-2 hover:bg-panel"
        >
          {open ? "收起" : `还有 ${tasks.length - TODO_CAP} 项`}
        </button>
      )}
    </div>
  );
}

function DropIndicator({ edge, axis }: DropIndicatorSpec) {
  if (axis === "horizontal") {
    return (
      <div
        aria-hidden="true"
        data-drop-indicator={`${axis}-${edge}`}
        className={`pointer-events-none absolute top-0 bottom-0 z-10 flex flex-col items-center ${
          edge === "before" ? "-left-[5px]" : "-right-[5px]"
        }`}
      >
        <span className="-mt-0.5 size-1.5 rounded-full bg-accent" />
        <span className="w-[2px] flex-1 rounded-full bg-accent" />
      </div>
    );
  }
  return (
    <div
      aria-hidden="true"
      data-drop-indicator={`${axis}-${edge}`}
      className={`pointer-events-none absolute right-0 left-0 z-10 flex items-center ${
        edge === "before" ? "-top-[5px]" : "-bottom-[5px]"
      }`}
    >
      <span className="-ml-0.5 size-1.5 rounded-full bg-accent" />
      <span className="h-[2px] flex-1 rounded-full bg-accent" />
    </div>
  );
}

function selectedStyle(selected: boolean, color: string) {
  return selected
    ? { borderColor: color, boxShadow: `0 0 0 1px ${color}` }
    : undefined;
}

function CompactRow({
  task,
  dispatches,
  nowMs,
  selected,
  dragging,
  canReorder,
  dropIndicator,
  blockDragRef,
  setHandleRef,
  onSelect,
  onDeleteTask,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onMovePrev,
  onMoveNext,
  onFocusAgent,
  focusingAgentId,
}: {
  task: TaskModel;
  dispatches: AgentDispatchRecord[];
  nowMs?: number;
  selected: boolean;
  dragging: boolean;
  canReorder: boolean;
  dropIndicator: DropIndicatorSpec | null;
  blockDragRef: React.RefObject<boolean>;
  setHandleRef: (el: HTMLElement | null) => void;
  onSelect: (id: string) => void;
  onDeleteTask?: (task: TaskModel) => void;
  onDragStart: (id: string) => void;
  onDragOver: (e: DragEvent<HTMLDivElement>) => void;
  onDrop: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  onMovePrev?: () => void;
  onMoveNext?: () => void;
  onFocusAgent?: (record: AgentDispatchRecord) => void;
  focusingAgentId?: string | null;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      data-board-task-item="true"
      data-task-id={task.id}
      draggable
      onMouseDown={(e) => {
        blockDragRef.current = isTaskInteractiveControl(e.target);
      }}
      onMouseUp={() => {
        blockDragRef.current = false;
      }}
      onClick={() => onSelect(task.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(task.id);
        }
      }}
      onDragStart={(e) => {
        if (blockDragRef.current) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(
          TASK_DRAG_MIME,
          serializeTaskDragPayload({ taskId: task.id }),
        );
        e.dataTransfer.setData("text/plain", task.id);
        onDragStart(task.id);
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={`group relative flex min-h-9 w-full cursor-grab select-none items-center gap-1.5 rounded-lg border border-edge bg-white px-2 text-left transition-opacity hover:border-[#C4C9D2] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent active:cursor-grabbing ${
        dragging ? "border-dashed opacity-40" : ""
      }`}
      style={selectedStyle(selected, task.color)}
    >
      {dropIndicator && (
        <DropIndicator edge={dropIndicator.edge} axis={dropIndicator.axis} />
      )}
      {canReorder && (
        <span
          ref={setHandleRef}
          role="button"
          tabIndex={0}
          data-drag-handle="true"
          aria-label={`拖动调整主任务「${task.title}」位置，或按上下方向键移动`}
          title="拖动调整位置（聚焦后也可用 ↑ / ↓ 键移动）"
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" && onMovePrev) {
              e.preventDefault();
              e.stopPropagation();
              onMovePrev();
            } else if (e.key === "ArrowDown" && onMoveNext) {
              e.preventDefault();
              e.stopPropagation();
              onMoveNext();
            }
          }}
          className="-ml-0.5 inline-flex h-6 w-3.5 flex-none cursor-grab items-center justify-center rounded text-faint opacity-35 transition-all group-hover:opacity-100 hover:bg-edge-soft hover:text-ink-2 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent active:cursor-grabbing"
        >
          <GripVerticalIcon size={12} />
        </span>
      )}
      <ColorDot color={task.color} size={6} />
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
        {task.title}
      </span>
      <TaskAgentBadge
        dispatches={dispatches}
        variant="compact"
        nowMs={nowMs}
        onFocus={onFocusAgent}
        focusingId={focusingAgentId}
      />
      <span className="flex-none text-xs text-muted">
        {formatMD(task.start)} 开始
      </span>
      {onDeleteTask && (
        <button
          type="button"
          draggable={false}
          aria-label={`删除主任务「${task.title}」`}
          title="删除主任务"
          onMouseDown={(e) => e.stopPropagation()}
          onDragStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDeleteTask(task);
          }}
          className={`inline-flex size-6 -mr-0.5 flex-none items-center justify-center rounded-md text-faint transition-all hover:bg-[#FDECEC] hover:text-[#B42318] focus-visible:opacity-100 ${
            selected
              ? "opacity-65 group-hover:opacity-100"
              : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          }`}
        >
          <TrashIcon size={13} />
        </button>
      )}
    </div>
  );
}

function TaskCard({
  task,
  dispatches,
  nowMs,
  selected,
  dragging,
  canReorder,
  dropIndicator,
  blockDragRef,
  setHandleRef,
  onSelect,
  onDeleteTask,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onMovePrev,
  onMoveNext,
  onFocusAgent,
  focusingAgentId,
}: {
  task: TaskModel;
  dispatches: AgentDispatchRecord[];
  nowMs?: number;
  selected: boolean;
  dragging: boolean;
  canReorder: boolean;
  dropIndicator: DropIndicatorSpec | null;
  blockDragRef: React.RefObject<boolean>;
  setHandleRef: (el: HTMLElement | null) => void;
  onSelect: (id: string) => void;
  onDeleteTask?: (task: TaskModel) => void;
  onDragStart: (id: string) => void;
  onDragOver: (e: DragEvent<HTMLDivElement>) => void;
  onDrop: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  onMovePrev?: () => void;
  onMoveNext?: () => void;
  onFocusAgent?: (record: AgentDispatchRecord) => void;
  focusingAgentId?: string | null;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      data-board-task-item="true"
      data-task-id={task.id}
      draggable
      onMouseDown={(e) => {
        blockDragRef.current = isTaskInteractiveControl(e.target);
      }}
      onMouseUp={() => {
        blockDragRef.current = false;
      }}
      onClick={() => onSelect(task.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(task.id);
        }
      }}
      onDragStart={(e) => {
        if (blockDragRef.current) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(
          TASK_DRAG_MIME,
          serializeTaskDragPayload({ taskId: task.id }),
        );
        e.dataTransfer.setData("text/plain", task.id);
        onDragStart(task.id);
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={`group relative block max-w-full flex-[1_1_200px] cursor-grab select-none rounded-[10px] border border-edge bg-white p-3 text-left shadow-[0_1px_2px_rgba(20,24,32,.06)] transition-opacity hover:border-[#C4C9D2] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent active:cursor-grabbing ${
        dragging ? "border-dashed opacity-40" : ""
      }`}
      style={selectedStyle(selected, task.color)}
    >
      {dropIndicator && (
        <DropIndicator edge={dropIndicator.edge} axis={dropIndicator.axis} />
      )}
      <div className="flex items-start justify-between gap-1.5">
        {canReorder && (
          <span
            ref={setHandleRef}
            role="button"
            tabIndex={0}
            data-drag-handle="true"
            aria-label={`拖动调整主任务「${task.title}」位置，或按方向键移动`}
            title="拖动调整位置（聚焦后也可用方向键移动）"
            onKeyDown={(e) => {
              if ((e.key === "ArrowUp" || e.key === "ArrowLeft") && onMovePrev) {
                e.preventDefault();
                e.stopPropagation();
                onMovePrev();
              } else if (
                (e.key === "ArrowDown" || e.key === "ArrowRight") &&
                onMoveNext
              ) {
                e.preventDefault();
                e.stopPropagation();
                onMoveNext();
              }
            }}
            className="-ml-1 mt-0.5 inline-flex h-5 w-3.5 flex-none cursor-grab items-center justify-center rounded text-faint opacity-35 transition-all group-hover:opacity-100 hover:bg-edge-soft hover:text-ink-2 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent active:cursor-grabbing"
          >
            <GripVerticalIcon size={12} />
          </span>
        )}
        <span className="min-w-0 flex-1 text-sm leading-[1.35] font-semibold">
          {task.title}
        </span>
        {onDeleteTask && (
          <button
            type="button"
            draggable={false}
            aria-label={`删除主任务「${task.title}」`}
            title="删除主任务"
            onMouseDown={(e) => e.stopPropagation()}
            onDragStart={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onKeyDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onDeleteTask(task);
            }}
            className={`-mt-0.5 -mr-1 inline-flex size-6 flex-none items-center justify-center rounded-md text-faint transition-all hover:bg-[#FDECEC] hover:text-[#B42318] focus-visible:opacity-100 ${
              selected
                ? "opacity-65 group-hover:opacity-100"
                : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            }`}
          >
            <TrashIcon size={13} />
          </button>
        )}
      </div>
      <span className="mt-2 flex items-center gap-2 text-xs text-muted">
        <span className="inline-flex size-5 items-center justify-center rounded-full bg-edge-soft text-[11px] font-semibold text-ink-2">
          {task.owner.slice(0, 1)}
        </span>
        {formatMD(task.end)} 截止
        <span className="ml-auto">{subtaskSummary(task)}</span>
      </span>
      <TaskAgentBadge
        dispatches={dispatches}
        variant="card"
        nowMs={nowMs}
        onFocus={onFocusAgent}
        focusingId={focusingAgentId}
      />
      <span className="mt-2 block">
        <ProgressBar pct={task.pct} color={task.color} />
      </span>
    </div>
  );
}
