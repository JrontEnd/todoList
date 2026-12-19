"use client";

import { Fragment, useRef, useState } from "react";
import {
  pickPrimaryDispatch,
  type AgentDispatchRecord,
} from "@/lib/agentDispatches";
import { subtaskSummary, type TaskModel } from "@/lib/derive";
import { formatMD } from "@/lib/dates";
import { plannerActions } from "@/lib/store";
import {
  computeSubtaskDropInsertIndex,
  insertIndexToTargetIndex,
  isSubtaskInteractiveControl,
  parseSubtaskDragPayload,
  serializeSubtaskDragPayload,
  SUBTASK_DRAG_MIME,
} from "@/lib/subtaskDrag";
import {
  computeTaskDropInsertIndex,
  isTaskInteractiveControl,
  parseTaskDragPayload,
  resolveTaskDropPlacement,
  serializeTaskDragPayload,
  TASK_DRAG_MIME,
  type TaskDropPlacement,
} from "@/lib/taskDrag";
import type { Subtask } from "@/lib/types";
import { AgentStatusPill, TaskAgentBadge } from "./AgentStatusBadge";
import {
  ColorDot,
  GripVerticalIcon,
  NoteIcon,
  SubtaskCheck,
  SubtaskText,
  TrashIcon,
} from "./ui";

interface Props {
  tasks: TaskModel[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDeleteTask?: (task: TaskModel) => void;
  onDeleteSubtask?: (task: TaskModel, subtask: Subtask) => void;
  onEditSubtaskDetail?: (task: TaskModel, subtask: Subtask) => void;
  dispatchesByTask?: Map<string, AgentDispatchRecord[]>;
  dispatchesBySubtask?: Map<string, AgentDispatchRecord[]>;
  nowMs?: number;
  onFocusAgent?: (record: AgentDispatchRecord) => void;
  focusingAgentId?: string | null;
}

const th = "border-b border-edge bg-panel px-3 py-2.5 text-left font-semibold text-muted";
const td = "border-b border-edge-soft px-3 py-2 align-middle";

export function ListView({
  tasks,
  selectedId,
  onSelect,
  onDeleteTask,
  onDeleteSubtask,
  onEditSubtaskDetail,
  dispatchesByTask,
  dispatchesBySubtask,
  nowMs,
  onFocusAgent,
  focusingAgentId,
}: Props) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [draggingSub, setDraggingSub] = useState<{
    taskId: string;
    subId: string;
  } | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    taskId: string;
    insertIndex: number;
  } | null>(null);
  const draggingSubRef = useRef<{ taskId: string; subId: string } | null>(null);
  const dropTargetRef = useRef<{ taskId: string; insertIndex: number } | null>(
    null,
  );
  const blockDragRef = useRef(false);
  const handleRefs = useRef(new Map<string, HTMLElement>());

  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [taskDropInsertIndex, setTaskDropInsertIndex] = useState<number | null>(
    null,
  );
  const draggingTaskIdRef = useRef<string | null>(null);
  const taskDropInsertIndexRef = useRef<number | null>(null);
  const blockTaskDragRef = useRef(false);
  const taskHandleRefs = useRef(new Map<string, HTMLElement>());

  const canReorderTasks = tasks.length > 1;

  const setActiveTaskDropInsert = (next: number | null) => {
    if (taskDropInsertIndexRef.current === next) return;
    taskDropInsertIndexRef.current = next;
    setTaskDropInsertIndex(next);
  };

  const clearTaskDrag = () => {
    draggingTaskIdRef.current = null;
    taskDropInsertIndexRef.current = null;
    blockTaskDragRef.current = false;
    setDraggingTaskId(null);
    setTaskDropInsertIndex(null);
  };

  const moveTaskByKeyboard = (taskId: string, placement: TaskDropPlacement) => {
    plannerActions.reorderTask(taskId, placement);
    onSelect(taskId);
    window.requestAnimationFrame(() => {
      taskHandleRefs.current.get(taskId)?.focus();
    });
  };

  const setActiveDropTarget = (
    next: { taskId: string; insertIndex: number } | null,
  ) => {
    const prev = dropTargetRef.current;
    if (
      prev?.taskId === next?.taskId &&
      prev?.insertIndex === next?.insertIndex
    ) {
      return;
    }
    dropTargetRef.current = next;
    setDropTarget(next);
  };

  const clearSubtaskDrag = () => {
    draggingSubRef.current = null;
    dropTargetRef.current = null;
    blockDragRef.current = false;
    setDraggingSub(null);
    setDropTarget(null);
  };

  const moveSubtaskByKeyboard = (
    taskId: string,
    subId: string,
    toIndex: number,
  ) => {
    plannerActions.reorderSubtask(taskId, subId, toIndex);
    const key = `${taskId}:${subId}`;
    window.requestAnimationFrame(() => {
      handleRefs.current.get(key)?.focus();
    });
  };

  return (
    <div className="overflow-x-auto rounded-xl border border-edge bg-white">
      <table className="w-full min-w-[760px] border-separate border-spacing-0 text-[13px]">
        <thead>
          <tr>
            <th scope="col" className={`${th} w-[40%]`}>任务 / 子任务</th>
            <th scope="col" className={`${th} w-[15%]`}>工作线</th>
            <th scope="col" className={`${th} w-[11%]`}>负责人</th>
            <th scope="col" className={`${th} w-[11%]`}>截止</th>
            <th scope="col" className={`${th} w-[15%]`}>进度</th>
            <th scope="col" className={`${th} w-[8%] text-right`}>操作</th>
          </tr>
        </thead>
        <tbody
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setActiveDropTarget(null);
              setActiveTaskDropInsert(null);
            }
          }}
        >
          {tasks.map((t, taskIndex) => {
            const isOpen = !!open[t.id];
            const hasSubs = t.subtasks.length > 0;
            const isExpandedGroup = isOpen && hasSubs;
            const canReorderSubs = t.subtasks.length > 1;
            const isSelected = t.id === selectedId;
            const isDraggingTask = draggingTaskId === t.id;
            const showTaskIndicatorBefore =
              draggingTaskId !== null && taskDropInsertIndex === taskIndex;
            const showTaskIndicatorAfter =
              draggingTaskId !== null &&
              !isExpandedGroup &&
              taskIndex === tasks.length - 1 &&
              taskDropInsertIndex === tasks.length;
            return (
              <Fragment key={t.id}>
                <tr
                  data-task-row-id={t.id}
                  draggable={canReorderTasks}
                  onMouseDown={(e) => {
                    blockTaskDragRef.current = isTaskInteractiveControl(e.target);
                  }}
                  onMouseUp={() => {
                    blockTaskDragRef.current = false;
                  }}
                  onDragStart={(e) => {
                    if (!canReorderTasks || blockTaskDragRef.current) {
                      e.preventDefault();
                      return;
                    }
                    clearSubtaskDrag();
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData(
                      TASK_DRAG_MIME,
                      serializeTaskDragPayload({ taskId: t.id }),
                    );
                    e.dataTransfer.setData("text/plain", t.id);
                    draggingTaskIdRef.current = t.id;
                    taskDropInsertIndexRef.current = null;
                    setDraggingTaskId(t.id);
                    setTaskDropInsertIndex(null);
                  }}
                  onDragOver={(e) => {
                    if (draggingSubRef.current) {
                      setActiveDropTarget(null);
                      return;
                    }
                    const activeTaskId = draggingTaskIdRef.current;
                    if (!activeTaskId) return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = "move";
                    const fromIndex = tasks.findIndex(
                      (item) => item.id === activeTaskId,
                    );
                    const rect = e.currentTarget.getBoundingClientRect();
                    const nextInsert = computeTaskDropInsertIndex({
                      fromIndex,
                      overIndex: taskIndex,
                      pointerPos: e.clientY,
                      rectStart: rect.top,
                      rectSize: rect.height,
                    });
                    setActiveTaskDropInsert(nextInsert);
                  }}
                  onDrop={(e) => {
                    if (draggingSubRef.current) {
                      clearSubtaskDrag();
                      return;
                    }
                    const fromMime = parseTaskDragPayload(
                      e.dataTransfer.getData(TASK_DRAG_MIME),
                    );
                    const activeTaskId =
                      draggingTaskIdRef.current ?? fromMime?.taskId ?? null;
                    if (!activeTaskId) {
                      clearTaskDrag();
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    const fromIndex = tasks.findIndex(
                      (item) => item.id === activeTaskId,
                    );
                    const rect = e.currentTarget.getBoundingClientRect();
                    const fallbackInsert = taskDropInsertIndexRef.current;
                    const effectiveInsert =
                      e.clientX === 0 &&
                      e.clientY === 0 &&
                      fallbackInsert !== null
                        ? fallbackInsert
                        : computeTaskDropInsertIndex({
                            fromIndex,
                            overIndex: taskIndex,
                            pointerPos: e.clientY,
                            rectStart: rect.top,
                            rectSize: rect.height,
                          });
                    clearTaskDrag();
                    const placement = resolveTaskDropPlacement(
                      tasks,
                      activeTaskId,
                      effectiveInsert,
                    );
                    if (placement) {
                      plannerActions.reorderTask(activeTaskId, placement);
                      onSelect(activeTaskId);
                    }
                  }}
                  onDragEnd={clearTaskDrag}
                  className={`group transition-opacity ${
                    canReorderTasks
                      ? "cursor-grab select-none active:cursor-grabbing"
                      : ""
                  } ${
                    isDraggingTask
                      ? "bg-[#F7F9FC] opacity-40"
                      : isSelected
                        ? "bg-[#F3F6FE]"
                        : "hover:bg-[#FAFBFC]"
                  } ${
                    showTaskIndicatorBefore
                      ? "[&>td]:shadow-[inset_0_2px_0_0_var(--color-accent)]"
                      : ""
                  } ${
                    showTaskIndicatorAfter
                      ? "[&>td]:shadow-[inset_0_-2px_0_0_var(--color-accent)]"
                      : ""
                  }`}
                >
                  <td className={td}>
                    <div className="flex items-center gap-2">
                      {canReorderTasks && (
                        <span
                          ref={(el) => {
                            if (el) taskHandleRefs.current.set(t.id, el);
                            else taskHandleRefs.current.delete(t.id);
                          }}
                          role="button"
                          tabIndex={0}
                          data-drag-handle="true"
                          aria-label={`拖动调整主任务「${t.title}」顺序，或按上下方向键移动`}
                          title="拖动调整顺序（聚焦后也可用 ↑ / ↓ 键移动）"
                          onKeyDown={(e) => {
                            if (e.key === "ArrowUp" && taskIndex > 0) {
                              e.preventDefault();
                              moveTaskByKeyboard(t.id, {
                                beforeTaskId: tasks[taskIndex - 1].id,
                              });
                            } else if (
                              e.key === "ArrowDown" &&
                              taskIndex < tasks.length - 1
                            ) {
                              e.preventDefault();
                              moveTaskByKeyboard(t.id, {
                                afterTaskId: tasks[taskIndex + 1].id,
                              });
                            }
                          }}
                          className="-ml-1 inline-flex h-6 w-4 flex-none cursor-grab items-center justify-center rounded text-faint opacity-45 transition-all group-hover:opacity-100 hover:bg-edge-soft hover:text-ink-2 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent active:cursor-grabbing"
                        >
                          <GripVerticalIcon size={13} />
                        </span>
                      )}
                      <button
                        type="button"
                        draggable={false}
                        disabled={!hasSubs}
                        aria-expanded={hasSubs ? isOpen : undefined}
                        aria-label={hasSubs ? `展开或收起「${t.title}」的子任务` : "没有子任务"}
                        onClick={() => setOpen((p) => ({ ...p, [t.id]: !p[t.id] }))}
                        className="size-7 flex-none rounded-md bg-edge-soft text-xs disabled:text-faint"
                      >
                        {hasSubs ? (isOpen ? "▾" : "▸") : "·"}
                      </button>
                      <span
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
                        className="cursor-pointer py-1.5 text-left text-sm font-semibold hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
                      >
                        {t.title}
                      </span>
                      <TaskAgentBadge
                        dispatches={dispatchesByTask?.get(t.id) ?? []}
                        variant="inline"
                        nowMs={nowMs}
                        onFocus={onFocusAgent}
                        focusingId={focusingAgentId}
                      />
                    </div>
                  </td>
                  <td className={td}>
                    <span className="inline-flex items-center gap-1.5 text-ink-2">
                      <ColorDot color={t.color} />
                      {t.lineName}
                    </span>
                  </td>
                  <td className={`${td} text-ink-2`}>{t.owner}</td>
                  <td className={`${td} text-muted`}>{formatMD(t.end)}</td>
                  <td className={`${td} text-xs text-muted`}>
                    {t.pct}% · {subtaskSummary(t)}
                  </td>
                  <td className={`${td} text-right`}>
                    {onDeleteTask && (
                      <button
                        type="button"
                        draggable={false}
                        aria-label={`删除主任务「${t.title}」`}
                        title="删除主任务"
                        onClick={() => onDeleteTask(t)}
                        className={`inline-flex size-7 items-center justify-center rounded-md text-faint transition-all hover:bg-[#FDECEC] hover:text-[#B42318] focus-visible:opacity-100 ${
                          isSelected
                            ? "opacity-75 group-hover:opacity-100"
                            : "opacity-45 group-hover:opacity-100 group-focus-within:opacity-100"
                        }`}
                      >
                        <TrashIcon size={14} />
                      </button>
                    )}
                  </td>
                </tr>
                {isOpen &&
                  t.subtasks.map((s, subIndex) => {
                    const subKey = `${t.id}:${s.id}`;
                    const subPrimary = pickPrimaryDispatch(
                      dispatchesBySubtask?.get(subKey) ?? [],
                    );
                    const isDragging =
                      draggingSub?.taskId === t.id && draggingSub?.subId === s.id;
                    const showIndicatorBefore =
                      dropTarget?.taskId === t.id &&
                      dropTarget.insertIndex === subIndex;
                    const showSubIndicatorAfter =
                      dropTarget?.taskId === t.id &&
                      subIndex === t.subtasks.length - 1 &&
                      dropTarget.insertIndex === t.subtasks.length;
                    const showTaskGroupIndicatorAfter =
                      draggingTaskId !== null &&
                      taskIndex === tasks.length - 1 &&
                      subIndex === t.subtasks.length - 1 &&
                      taskDropInsertIndex === tasks.length;
                    const showIndicatorAfter =
                      showSubIndicatorAfter || showTaskGroupIndicatorAfter;
                    return (
                      <tr
                        key={s.id}
                        data-task-id={t.id}
                        data-subtask-id={s.id}
                        draggable={canReorderSubs}
                        onMouseDown={(e) => {
                          blockDragRef.current = isSubtaskInteractiveControl(
                            e.target,
                          );
                        }}
                        onMouseUp={() => {
                          blockDragRef.current = false;
                        }}
                        onDragStart={(e) => {
                          if (!canReorderSubs || blockDragRef.current) {
                            e.preventDefault();
                            return;
                          }
                          clearTaskDrag();
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData(
                            SUBTASK_DRAG_MIME,
                            serializeSubtaskDragPayload({
                              taskId: t.id,
                              subId: s.id,
                            }),
                          );
                          e.dataTransfer.setData("text/plain", s.id);
                          const active = { taskId: t.id, subId: s.id };
                          draggingSubRef.current = active;
                          dropTargetRef.current = null;
                          setDraggingSub(active);
                          setDropTarget(null);
                        }}
                        onDragOver={(e) => {
                          const activeTaskId = draggingTaskIdRef.current;
                          if (activeTaskId) {
                            if (activeTaskId === t.id) {
                              setActiveTaskDropInsert(null);
                              return;
                            }
                            e.preventDefault();
                            e.stopPropagation();
                            e.dataTransfer.dropEffect = "move";
                            const fromIndex = tasks.findIndex(
                              (item) => item.id === activeTaskId,
                            );
                            const nextInsert =
                              taskIndex === fromIndex - 1
                                ? taskIndex
                                : taskIndex + 1;
                            setActiveTaskDropInsert(nextInsert);
                            return;
                          }
                          const active = draggingSubRef.current;
                          if (!active) return;
                          if (active.taskId !== t.id) {
                            setActiveDropTarget(null);
                            return;
                          }
                          e.preventDefault();
                          e.stopPropagation();
                          e.dataTransfer.dropEffect = "move";
                          const fromIndex = t.subtasks.findIndex(
                            (item) => item.id === active.subId,
                          );
                          const rect = e.currentTarget.getBoundingClientRect();
                          const nextInsert = computeSubtaskDropInsertIndex({
                            fromIndex,
                            overIndex: subIndex,
                            clientY: e.clientY,
                            rectTop: rect.top,
                            rectHeight: rect.height,
                          });
                          setActiveDropTarget(
                            nextInsert === null
                              ? null
                              : { taskId: t.id, insertIndex: nextInsert },
                          );
                        }}
                        onDrop={(e) => {
                          const fromTaskMime = parseTaskDragPayload(
                            e.dataTransfer.getData(TASK_DRAG_MIME),
                          );
                          const activeTaskId =
                            draggingTaskIdRef.current ??
                            fromTaskMime?.taskId ??
                            null;
                          if (activeTaskId) {
                            e.preventDefault();
                            e.stopPropagation();
                            const fromIndex = tasks.findIndex(
                              (item) => item.id === activeTaskId,
                            );
                            const fallbackInsert =
                              taskDropInsertIndexRef.current ??
                              (activeTaskId === t.id
                                ? null
                                : taskIndex === fromIndex - 1
                                  ? taskIndex
                                  : taskIndex + 1);
                            clearTaskDrag();
                            const placement = resolveTaskDropPlacement(
                              tasks,
                              activeTaskId,
                              fallbackInsert,
                            );
                            if (placement) {
                              plannerActions.reorderTask(activeTaskId, placement);
                              onSelect(activeTaskId);
                            }
                            return;
                          }
                          const fromData = parseSubtaskDragPayload(
                            e.dataTransfer.getData(SUBTASK_DRAG_MIME),
                          );
                          const active =
                            draggingSubRef.current ??
                            (fromData && fromData.taskId === t.id
                              ? fromData
                              : null);
                          if (!active || active.taskId !== t.id) {
                            clearSubtaskDrag();
                            return;
                          }
                          e.preventDefault();
                          e.stopPropagation();
                          const fromIndex = t.subtasks.findIndex(
                            (item) => item.id === active.subId,
                          );
                          const rect = e.currentTarget.getBoundingClientRect();
                          const fallbackInsert =
                            dropTargetRef.current?.taskId === t.id
                              ? dropTargetRef.current.insertIndex
                              : null;
                          const effectiveInsert =
                            e.clientX === 0 &&
                            e.clientY === 0 &&
                            fallbackInsert !== null
                              ? fallbackInsert
                              : computeSubtaskDropInsertIndex({
                                  fromIndex,
                                  overIndex: subIndex,
                                  clientY: e.clientY,
                                  rectTop: rect.top,
                                  rectHeight: rect.height,
                                });
                          clearSubtaskDrag();
                          const toIndex = insertIndexToTargetIndex(
                            fromIndex,
                            effectiveInsert,
                            t.subtasks.length,
                          );
                          if (toIndex !== null) {
                            plannerActions.reorderSubtask(
                              t.id,
                              active.subId,
                              toIndex,
                            );
                          }
                        }}
                        onDragEnd={clearSubtaskDrag}
                        className={`group transition-opacity hover:bg-[#FAFBFC] ${
                          canReorderSubs
                            ? "cursor-grab select-none active:cursor-grabbing"
                            : ""
                        } ${isDragging || isDraggingTask ? "bg-[#F7F9FC] opacity-40" : ""} ${
                          showIndicatorBefore
                            ? "[&>td]:shadow-[inset_0_2px_0_0_var(--color-accent)]"
                            : ""
                        } ${
                          showIndicatorAfter
                            ? "[&>td]:shadow-[inset_0_-2px_0_0_var(--color-accent)]"
                            : ""
                        }`}
                      >
                        <td className={td}>
                          <div
                            className={`flex flex-col gap-1 ${
                              canReorderSubs ? "pl-3" : "pl-9"
                            }`}
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              {canReorderSubs && (
                                <span
                                  ref={(el) => {
                                    if (el) handleRefs.current.set(subKey, el);
                                    else handleRefs.current.delete(subKey);
                                  }}
                                  role="button"
                                  tabIndex={0}
                                  data-drag-handle="true"
                                  aria-label={`拖动调整子任务「${s.title}」顺序，或按上下方向键移动`}
                                  title="拖动调换顺序（聚焦后也可用 ↑ / ↓ 键移动）"
                                  onKeyDown={(e) => {
                                    if (e.key === "ArrowUp" && subIndex > 0) {
                                      e.preventDefault();
                                      moveSubtaskByKeyboard(
                                        t.id,
                                        s.id,
                                        subIndex - 1,
                                      );
                                    } else if (
                                      e.key === "ArrowDown" &&
                                      subIndex < t.subtasks.length - 1
                                    ) {
                                      e.preventDefault();
                                      moveSubtaskByKeyboard(
                                        t.id,
                                        s.id,
                                        subIndex + 1,
                                      );
                                    }
                                  }}
                                  className="inline-flex h-6 w-4 flex-none cursor-grab items-center justify-center rounded text-faint opacity-45 transition-all group-hover:opacity-100 hover:bg-edge-soft hover:text-ink-2 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent active:cursor-grabbing"
                                >
                                  <GripVerticalIcon size={13} />
                                </span>
                              )}
                              <SubtaskCheck
                                done={s.done}
                                color={t.color}
                                title={s.title}
                                onToggle={() => plannerActions.toggleSubtask(t.id, s.id)}
                              />
                              <SubtaskText done={s.done}>{s.title}</SubtaskText>
                              {s.detail && onEditSubtaskDetail && (
                                <button
                                  type="button"
                                  draggable={false}
                                  onClick={() => onEditSubtaskDetail(t, s)}
                                  title={`${s.detail}\n点击编辑任务详情`}
                                  className="inline-flex items-center gap-1 rounded-md border border-accent/25 bg-[#EEF3FF] px-1.5 py-0.5 text-[11px] font-medium text-accent transition-colors hover:bg-[#DFE9FF]"
                                >
                                  <NoteIcon size={11} />
                                  <span>详情</span>
                                </button>
                              )}
                              {subPrimary && (
                                <AgentStatusPill
                                  record={subPrimary}
                                  compact
                                  nowMs={nowMs}
                                  onFocus={onFocusAgent}
                                  focusing={focusingAgentId === subPrimary.id}
                                />
                              )}
                            </div>
                            {s.detail && (
                              <div className={canReorderSubs ? "pl-14" : "pl-8"}>
                                {onEditSubtaskDetail ? (
                                  <button
                                    type="button"
                                    draggable={false}
                                    onClick={() => onEditSubtaskDetail(t, s)}
                                    title={`${s.detail}\n点击编辑任务详情`}
                                    className="max-w-full truncate text-left text-[11px] text-muted transition-colors hover:text-ink"
                                  >
                                    {s.detail.replace(/\s+/g, " ")}
                                  </button>
                                ) : (
                                  <div
                                    title={s.detail}
                                    className="max-w-full truncate text-[11px] text-muted"
                                  >
                                    {s.detail.replace(/\s+/g, " ")}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </td>
                        <td className={td} />
                        <td className={td} />
                        <td className={td} />
                        <td className={`${td} text-xs text-muted`}>
                          {s.done ? "完成" : "待办"}
                        </td>
                        <td className={`${td} text-right`}>
                          <div className="inline-flex items-center justify-end gap-0.5">
                            {onEditSubtaskDetail && (
                              <button
                                type="button"
                                draggable={false}
                                aria-label={
                                  s.detail
                                    ? `编辑子任务「${s.title}」的任务详情`
                                    : `为子任务「${s.title}」编写任务详情`
                                }
                                title={
                                  s.detail
                                    ? "查看/编辑任务详情"
                                    : "提前编写任务详情"
                                }
                                onClick={() => onEditSubtaskDetail(t, s)}
                                className={`inline-flex size-7 items-center justify-center rounded-md transition-all focus-visible:opacity-100 ${
                                  s.detail
                                    ? "text-accent opacity-85 hover:bg-[#EEF3FF] group-hover:opacity-100"
                                    : "text-faint opacity-45 hover:bg-panel hover:text-ink group-hover:opacity-100 group-focus-within:opacity-100"
                                }`}
                              >
                                <NoteIcon size={13} />
                              </button>
                            )}
                            {onDeleteSubtask && (
                              <button
                                type="button"
                                draggable={false}
                                aria-label={`删除子任务「${s.title}」`}
                                title="删除子任务"
                                onClick={() => onDeleteSubtask(t, s)}
                                className="inline-flex size-7 items-center justify-center rounded-md text-faint opacity-45 transition-all group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-[#FDECEC] hover:text-[#B42318] focus-visible:opacity-100"
                              >
                                <TrashIcon size={13} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </Fragment>
            );
          })}
          {tasks.length === 0 && (
            <tr>
              <td colSpan={6} className="px-3 py-6 text-center text-muted">
                还没有任务。
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
