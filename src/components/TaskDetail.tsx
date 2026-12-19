"use client";

import { useRef, useState } from "react";
import {
  pickPrimaryDispatch,
  type AgentDispatchRecord,
} from "@/lib/agentDispatches";
import { agentDispatchActions } from "@/lib/agentStore";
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
import { STATUS_LABEL, STATUS_ORDER, type Subtask } from "@/lib/types";
import { AgentStatusPill, canFocusDispatch } from "./AgentStatusBadge";
import { DispatchAgentDialog } from "./DispatchAgentDialog";
import {
  ColorDot,
  GripVerticalIcon,
  NoteIcon,
  ProgressBar,
  SubtaskCheck,
  SubtaskText,
  TrashIcon,
} from "./ui";

export function TaskDetail({
  task,
  dispatchesBySubtask,
  nowMs,
  onNotice,
  onEditLineBackground,
  onEditSubtaskDetail,
  onDeleteTask,
  onDeleteSubtask,
  onFocusAgent,
  focusingAgentId,
}: {
  task: TaskModel | null;
  dispatchesBySubtask?: Map<string, AgentDispatchRecord[]>;
  nowMs?: number;
  onNotice?: (message: string) => void;
  onEditLineBackground?: (lineId: string) => void;
  onEditSubtaskDetail?: (task: TaskModel, subtask: Subtask) => void;
  onDeleteTask?: (task: TaskModel) => void;
  onDeleteSubtask?: (task: TaskModel, subtask: Subtask) => void;
  onFocusAgent?: (record: AgentDispatchRecord) => void | Promise<void>;
  focusingAgentId?: string | null;
}) {
  const [draft, setDraft] = useState("");
  const [detailDraft, setDetailDraft] = useState("");
  const [showNewDetail, setShowNewDetail] = useState(false);
  const [localFocusingId, setLocalFocusingId] = useState<string | null>(null);
  const activeFocusingId = focusingAgentId ?? localFocusingId;

  const handleFocusRecord = async (record: AgentDispatchRecord) => {
    if (onFocusAgent) {
      await onFocusAgent(record);
      return;
    }
    if (localFocusingId) return;
    setLocalFocusingId(record.id);
    const res = await agentDispatchActions.focus(record);
    setLocalFocusingId(null);
    if (!res.ok) {
      onNotice?.(res.error ?? "无法跳转到 Orca 会话");
    } else if (res.note) {
      onNotice?.(res.note);
    }
  };
  const [dispatchTarget, setDispatchTarget] = useState<
    { kind: "task" } | { kind: "subtask"; subId: string } | null
  >(null);
  const [draggingSubId, setDraggingSubId] = useState<string | null>(null);
  const [dropInsertIndex, setDropInsertIndex] = useState<number | null>(null);
  const draggingSubIdRef = useRef<string | null>(null);
  const dropInsertIndexRef = useRef<number | null>(null);
  const blockDragRef = useRef(false);
  const handleRefs = useRef(new Map<string, HTMLElement>());

  if (!task) {
    return (
      <aside
        aria-label="任务详情"
        className="box-border flex max-w-[420px] flex-[1_1_320px] flex-col gap-2 rounded-xl border border-edge bg-white p-5 text-sm text-muted"
      >
        选一个任务查看详情，或点右上角新建任务。
      </aside>
    );
  }

  const addSub = () => {
    const title = draft.trim();
    if (!title) return;
    plannerActions.addSubtask(task.id, title, detailDraft);
    setDraft("");
    setDetailDraft("");
    setShowNewDetail(false);
  };

  const canReorderSubtasks = task.subtasks.length > 1;

  const setActiveDropInsertIndex = (next: number | null) => {
    if (dropInsertIndexRef.current === next) return;
    dropInsertIndexRef.current = next;
    setDropInsertIndex(next);
  };

  const clearSubtaskDrag = () => {
    draggingSubIdRef.current = null;
    dropInsertIndexRef.current = null;
    blockDragRef.current = false;
    setDraggingSubId(null);
    setDropInsertIndex(null);
  };

  const commitSubtaskDrop = (
    overrideInsertIndex?: number | null,
    dataTransfer?: DataTransfer | null,
  ) => {
    const fromData = dataTransfer
      ? parseSubtaskDragPayload(dataTransfer.getData(SUBTASK_DRAG_MIME))
      : null;
    const activeSubId =
      draggingSubIdRef.current ??
      (fromData && fromData.taskId === task.id ? fromData.subId : null);
    const effectiveInsertIndex =
      overrideInsertIndex !== undefined
        ? overrideInsertIndex
        : dropInsertIndexRef.current;

    clearSubtaskDrag();
    if (!activeSubId) return;

    const fromIndex = task.subtasks.findIndex((s) => s.id === activeSubId);
    const toIndex = insertIndexToTargetIndex(
      fromIndex,
      effectiveInsertIndex,
      task.subtasks.length,
    );
    if (toIndex !== null) {
      plannerActions.reorderSubtask(task.id, activeSubId, toIndex);
    }
  };

  const moveSubtaskByKeyboard = (subId: string, toIndex: number) => {
    plannerActions.reorderSubtask(task.id, subId, toIndex);
    window.requestAnimationFrame(() => {
      handleRefs.current.get(subId)?.focus();
    });
  };

  const dispatchSubtask: Subtask | undefined =
    dispatchTarget?.kind === "subtask"
      ? task.subtasks.find((s) => s.id === dispatchTarget.subId)
      : undefined;
  const showDispatchDialog =
    dispatchTarget !== null &&
    (dispatchTarget.kind === "task" || dispatchSubtask !== undefined);

  return (
    <aside
      aria-label="任务详情"
      className="box-border flex max-w-[420px] flex-[1_1_320px] flex-col gap-4 self-start rounded-xl border border-edge bg-white p-5"
    >
      <div className="flex items-center gap-2 text-xs text-muted">
        <ColorDot color={task.color} />
        <span className="truncate">{task.lineName}</span>
        {onEditLineBackground && (
          <button
            type="button"
            onClick={() => onEditLineBackground(task.lineId)}
            title={
              task.lineBackground
                ? `项目背景：${task.lineBackground}\n点击编辑`
                : "为所属工作线添加项目背景（派发 Agent 时自动传入）"
            }
            className={`flex-none rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
              task.lineBackground
                ? "bg-[#EEF3FF] text-accent hover:bg-[#DFE9FF]"
                : "text-muted hover:bg-panel hover:text-ink"
            }`}
          >
            {task.lineBackground ? "项目背景" : "+ 背景"}
          </button>
        )}
        <span className="ml-auto flex-none rounded-md bg-edge-soft px-2 py-[3px] text-ink-2">
          {STATUS_LABEL[task.status]}
        </span>
      </div>
      <div className="flex items-start justify-between gap-2">
        <h2 className="m-0 text-lg leading-[1.35] font-bold">{task.title}</h2>
        <button
          type="button"
          onClick={() => setDispatchTarget({ kind: "task" })}
          className="flex-none rounded-lg bg-accent px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-accent-ink"
        >
          派发 Agent
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2.5 text-[13px]">
        <div>
          <div className="text-xs text-muted">负责人</div>
          {task.owner}
        </div>
        <div>
          <div className="text-xs text-muted">时间</div>
          {formatMD(task.start)} – {formatMD(task.end)}
        </div>
      </div>

      <div>
        <div className="mb-1.5 flex justify-between text-[13px]">
          <span className="font-semibold">拆分 · 子任务</span>
          <span className="text-muted">{subtaskSummary(task)}</span>
        </div>
        <ProgressBar pct={task.pct} color={task.color} height={6} label="子任务完成度" />
      </div>

      {task.subtasks.length > 0 ? (
        <ul
          className="m-0 flex list-none flex-col gap-0.5 p-0"
          onDragOver={(e) => {
            if (!draggingSubIdRef.current) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setActiveDropInsertIndex(null);
            }
          }}
          onDrop={(e) => {
            if (!draggingSubIdRef.current) return;
            e.preventDefault();
            commitSubtaskDrop(undefined, e.dataTransfer);
          }}
        >
          {task.subtasks.map((s, index) => {
            const subDispatches =
              dispatchesBySubtask?.get(`${task.id}:${s.id}`) ?? [];
            const subPrimary = pickPrimaryDispatch(subDispatches);
            const isDragging = draggingSubId === s.id;
            const showIndicatorBefore =
              draggingSubId !== null && dropInsertIndex === index;
            const showIndicatorAfter =
              draggingSubId !== null &&
              index === task.subtasks.length - 1 &&
              dropInsertIndex === task.subtasks.length;
            return (
              <li
                key={s.id}
                data-subtask-id={s.id}
                draggable={canReorderSubtasks}
                onMouseDown={(e) => {
                  blockDragRef.current = isSubtaskInteractiveControl(e.target);
                }}
                onMouseUp={() => {
                  blockDragRef.current = false;
                }}
                onDragStart={(e) => {
                  if (!canReorderSubtasks || blockDragRef.current) {
                    e.preventDefault();
                    return;
                  }
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData(
                    SUBTASK_DRAG_MIME,
                    serializeSubtaskDragPayload({ taskId: task.id, subId: s.id }),
                  );
                  e.dataTransfer.setData("text/plain", s.id);
                  draggingSubIdRef.current = s.id;
                  dropInsertIndexRef.current = null;
                  setDraggingSubId(s.id);
                  setDropInsertIndex(null);
                }}
                onDragOver={(e) => {
                  const activeSubId = draggingSubIdRef.current;
                  if (!activeSubId) return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = "move";
                  const fromIndex = task.subtasks.findIndex(
                    (item) => item.id === activeSubId,
                  );
                  const rect = e.currentTarget.getBoundingClientRect();
                  const nextInsert = computeSubtaskDropInsertIndex({
                    fromIndex,
                    overIndex: index,
                    clientY: e.clientY,
                    rectTop: rect.top,
                    rectHeight: rect.height,
                  });
                  setActiveDropInsertIndex(nextInsert);
                }}
                onDrop={(e) => {
                  const activeSubId = draggingSubIdRef.current;
                  if (!activeSubId) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const fromIndex = task.subtasks.findIndex(
                    (item) => item.id === activeSubId,
                  );
                  const rect = e.currentTarget.getBoundingClientRect();
                  const computedInsert =
                    e.clientX === 0 &&
                    e.clientY === 0 &&
                    dropInsertIndexRef.current !== null
                      ? dropInsertIndexRef.current
                      : computeSubtaskDropInsertIndex({
                          fromIndex,
                          overIndex: index,
                          clientY: e.clientY,
                          rectTop: rect.top,
                          rectHeight: rect.height,
                        });
                  commitSubtaskDrop(computedInsert, e.dataTransfer);
                }}
                onDragEnd={clearSubtaskDrag}
                className={`group relative flex flex-col gap-1 border-b border-[#F1F2F5] py-1.5 transition-opacity ${
                  canReorderSubtasks ? "cursor-grab select-none active:cursor-grabbing" : ""
                } ${isDragging ? "rounded-md bg-[#F7F9FC] opacity-40" : ""}`}
              >
                {showIndicatorBefore && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -top-[2px] right-0 left-0 z-10 flex items-center"
                  >
                    <span className="-ml-0.5 size-1.5 rounded-full bg-accent" />
                    <span className="h-[2px] flex-1 rounded-full bg-accent" />
                  </div>
                )}
                {showIndicatorAfter && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute right-0 -bottom-[2px] left-0 z-10 flex items-center"
                  >
                    <span className="-ml-0.5 size-1.5 rounded-full bg-accent" />
                    <span className="h-[2px] flex-1 rounded-full bg-accent" />
                  </div>
                )}
                <div className="flex items-center gap-2">
                  {canReorderSubtasks && (
                    <span
                      ref={(el) => {
                        if (el) handleRefs.current.set(s.id, el);
                        else handleRefs.current.delete(s.id);
                      }}
                      role="button"
                      tabIndex={0}
                      data-drag-handle="true"
                      aria-label={`拖动调整子任务「${s.title}」顺序，或按上下方向键移动`}
                      title="拖动调换顺序（聚焦后也可用 ↑ / ↓ 键移动）"
                      onKeyDown={(e) => {
                        if (e.key === "ArrowUp" && index > 0) {
                          e.preventDefault();
                          moveSubtaskByKeyboard(s.id, index - 1);
                        } else if (
                          e.key === "ArrowDown" &&
                          index < task.subtasks.length - 1
                        ) {
                          e.preventDefault();
                          moveSubtaskByKeyboard(s.id, index + 1);
                        }
                      }}
                      className="-ml-1 inline-flex h-6 w-4 flex-none cursor-grab items-center justify-center rounded text-faint opacity-45 transition-all group-hover:opacity-100 hover:bg-edge-soft hover:text-ink-2 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent active:cursor-grabbing"
                    >
                      <GripVerticalIcon size={13} />
                    </span>
                  )}
                  <SubtaskCheck
                    done={s.done}
                    color={task.color}
                    title={s.title}
                    onToggle={() => plannerActions.toggleSubtask(task.id, s.id)}
                  />
                  <div className="min-w-0 flex-1">
                    <SubtaskText done={s.done}>{s.title}</SubtaskText>
                  </div>
                  {onEditSubtaskDetail && (
                    <button
                      type="button"
                      draggable={false}
                      aria-label={
                        s.detail
                          ? `查看或编辑子任务「${s.title}」的任务详情`
                          : `为子任务「${s.title}」编写任务详情`
                      }
                      title={
                        s.detail
                          ? `任务详情：${s.detail}\n点击编辑`
                          : "提前编写子任务详情（派发 Agent 时自动传入）"
                      }
                      onClick={() => onEditSubtaskDetail(task, s)}
                      className={`ml-auto inline-flex flex-none items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
                        s.detail
                          ? "border border-accent/25 bg-[#EEF3FF] text-accent hover:bg-[#DFE9FF]"
                          : "text-muted opacity-75 group-hover:opacity-100 hover:bg-panel hover:text-ink focus-visible:opacity-100"
                      }`}
                    >
                      <NoteIcon size={12} />
                      <span>详情</span>
                    </button>
                  )}
                  <button
                    type="button"
                    draggable={false}
                    title={`派发子任务「${s.title}」给 Orca Agent`}
                    onClick={() => setDispatchTarget({ kind: "subtask", subId: s.id })}
                    className={`${onEditSubtaskDetail ? "" : "ml-auto "}flex-none rounded-md border border-accent/35 bg-[#EEF3FF] px-2 py-1 text-[11px] font-semibold text-accent hover:bg-[#DFE9FF]`}
                  >
                    派发
                  </button>
                  <button
                    type="button"
                    draggable={false}
                    aria-label={`删除子任务「${s.title}」`}
                    title="删除子任务"
                    onClick={() => {
                      if (onDeleteSubtask) {
                        onDeleteSubtask(task, s);
                      } else {
                        plannerActions.removeSubtask(task.id, s.id);
                      }
                    }}
                    className="inline-flex size-7 flex-none items-center justify-center rounded-md text-faint opacity-60 transition-all group-hover:opacity-100 hover:bg-[#FDECEC] hover:text-[#B42318] focus-visible:opacity-100"
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
                {s.detail && (
                  <div className={canReorderSubtasks ? "pl-13" : "pl-8"}>
                    {onEditSubtaskDetail ? (
                      <button
                        type="button"
                        draggable={false}
                        onClick={() => onEditSubtaskDetail(task, s)}
                        title={`${s.detail}\n点击编辑任务详情`}
                        className="w-full rounded-lg border border-edge-soft bg-panel px-2.5 py-1.5 text-left text-[11px] leading-[1.45] text-ink-2 transition-colors hover:border-[#C4C9D2] hover:bg-[#F3F5F8]"
                      >
                        <span className="line-clamp-2 whitespace-pre-line break-words">
                          {s.detail}
                        </span>
                      </button>
                    ) : (
                      <div
                        title={s.detail}
                        className="rounded-lg border border-edge-soft bg-panel px-2.5 py-1.5 text-[11px] leading-[1.45] text-ink-2"
                      >
                        <span className="line-clamp-2 whitespace-pre-line break-words">
                          {s.detail}
                        </span>
                      </div>
                    )}
                  </div>
                )}
                {subPrimary && (
                  <div
                    className={`flex flex-wrap items-center gap-1.5 ${
                      canReorderSubtasks ? "pl-13" : "pl-8"
                    }`}
                  >
                    <AgentStatusPill
                      record={subPrimary}
                      compact
                      nowMs={nowMs}
                      onFocus={
                        canFocusDispatch(subPrimary)
                          ? (rec) => void handleFocusRecord(rec)
                          : undefined
                      }
                      focusing={activeFocusingId === subPrimary.id}
                    />
                    {subDispatches.length > 1 && (
                      <span className="text-[10px] text-faint">
                        共 {subDispatches.length} 次
                      </span>
                    )}
                    {subPrimary.branch && (
                      <span
                        title={subPrimary.projectPath || subPrimary.branch}
                        className="min-w-0 max-w-[140px] truncate text-[10px] text-muted"
                      >
                        {subPrimary.branch}
                      </span>
                    )}
                    {canFocusDispatch(subPrimary) && (
                      <button
                        type="button"
                        draggable={false}
                        disabled={activeFocusingId === subPrimary.id}
                        onClick={() => void handleFocusRecord(subPrimary)}
                        className="ml-auto flex-none rounded px-1.5 py-0.5 text-[10px] font-medium text-accent hover:bg-[#EEF3FF] disabled:opacity-50"
                      >
                        {activeFocusingId === subPrimary.id
                          ? "跳转中…"
                          : subPrimary.isLive
                            ? "查看"
                            : "工作区"}
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <fieldset className="m-0 border-0 p-0">
          <legend className="mb-1.5 text-xs text-muted">还没拆分，手动设置状态</legend>
          <div className="flex gap-1 rounded-lg bg-edge-soft p-1">
            {STATUS_ORDER.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={task.manualStatus === s}
                onClick={() => plannerActions.setManualStatus(task.id, s)}
                className={`min-h-8 flex-1 rounded-md text-[13px] font-semibold ${
                  task.manualStatus === s ? "bg-white text-ink shadow-sm" : "text-muted"
                }`}
              >
                {STATUS_LABEL[s]}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          addSub();
        }}
      >
        <div className="flex gap-2">
          <label htmlFor="new-subtask" className="sr-only">
            新子任务
          </label>
          <input
            id="new-subtask"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="再拆一步，比如：约设计评审"
            className="min-h-10 min-w-0 flex-1 rounded-lg border border-[#D5D9E0] px-3 text-[13px]"
          />
          <button
            type="submit"
            className="min-h-10 rounded-lg bg-ink px-3.5 text-[13px] font-semibold text-white"
          >
            拆分
          </button>
        </div>
        {showNewDetail ? (
          <div className="flex flex-col gap-1.5 rounded-xl border border-edge bg-panel p-2.5">
            <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
              <span className="inline-flex items-center gap-1 font-medium">
                <NoteIcon size={12} />
                任务详情（可选，派发 Agent 时自动传入）
              </span>
              <button
                type="button"
                onClick={() => setShowNewDetail(false)}
                className="rounded px-1.5 py-0.5 text-muted hover:bg-edge-soft hover:text-ink"
              >
                收起
              </button>
            </div>
            <textarea
              id="new-subtask-detail"
              rows={3}
              value={detailDraft}
              onChange={(e) => setDetailDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  addSub();
                }
              }}
              placeholder="提前写明需求说明、涉及文件、约束条件或验收标准…"
              className="w-full resize-y rounded-lg border border-[#D5D9E0] bg-white px-2.5 py-2 text-xs leading-relaxed text-ink placeholder:text-[#9CA3AF] focus:border-accent focus:outline-none"
            />
            <div className="flex items-center justify-between text-[11px] text-faint">
              <span>
                {detailDraft.trim().length > 0
                  ? `${detailDraft.trim().length} 字 · Ctrl+↵ 创建`
                  : "Ctrl+↵ 直接创建子任务"}
              </span>
              {detailDraft.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => setDetailDraft("")}
                  className="rounded px-1 text-muted hover:bg-[#FDECEC] hover:text-[#B42318]"
                >
                  清空
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setShowNewDetail(true)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-muted transition-colors hover:bg-panel hover:text-accent"
            >
              <NoteIcon size={13} />
              <span>
                {detailDraft.trim()
                  ? `已写任务详情（${detailDraft.trim().length} 字）`
                  : "+ 提前编写任务详情"}
              </span>
            </button>
          </div>
        )}
      </form>
      <p className="m-0 text-xs leading-normal text-muted">
        子任务全部勾完，父任务自动移到「已完成」；勾了一部分就算「进行中」
        {canReorderSubtasks ? "。拖动子任务可调换顺序。" : "。"}
      </p>

      <div className="flex items-center justify-between border-t border-edge-soft pt-3">
        <button
          type="button"
          onClick={() => {
            if (onDeleteTask) {
              onDeleteTask(task);
            } else if (window.confirm(`删除主任务「${task.title}」？`)) {
              plannerActions.removeTask(task.id);
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-transparent px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:border-[#FECACA] hover:bg-[#FDECEC] hover:text-[#B42318]"
        >
          <TrashIcon size={14} />
          删除主任务
        </button>
      </div>

      {showDispatchDialog && (
        <DispatchAgentDialog
          task={task}
          subtask={dispatchSubtask}
          onClose={() => setDispatchTarget(null)}
          onDispatched={(summary, dispatch) => {
            setDispatchTarget(null);
            onNotice?.(summary);
            if (dispatch) {
              agentDispatchActions.recordOptimistic(dispatch);
            } else {
              void agentDispatchActions.refresh(true);
            }
            void plannerActions.refreshFromServer();
          }}
        />
      )}
    </aside>
  );
}
