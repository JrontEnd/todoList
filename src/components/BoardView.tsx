"use client";

import { Fragment, useState } from "react";
import { byStart, subtaskSummary, type LineModel, type TaskModel } from "@/lib/derive";
import { formatMD } from "@/lib/dates";
import { plannerActions } from "@/lib/store";
import { STATUS_LABEL, STATUS_ORDER, type Status } from "@/lib/types";
import { AddLineForm } from "./AddLineForm";
import { ColorDot, ProgressBar } from "./ui";

/** 「待开始」每格最多显示的任务数，其余收起。 */
const TODO_CAP = 3;

interface Props {
  lines: LineModel[];
  tasks: TaskModel[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onEditLineBackground?: (lineId: string) => void;
}

export function BoardView({
  lines,
  tasks,
  selectedId,
  onSelect,
  onEditLineBackground,
}: Props) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [addingLine, setAddingLine] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);

  const draggingTask = draggingId
    ? (tasks.find((t) => t.id === draggingId) ?? null)
    : null;
  const sourceKey = draggingTask
    ? `${draggingTask.lineId}:${draggingTask.status}`
    : null;

  const clearDrag = () => {
    setDraggingId(null);
    setOverKey(null);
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
                const cellTasks = tasks
                  .filter((t) => t.lineId === line.id && t.status === status)
                  .sort(byStart);
                const canDrop = draggingTask !== null && key !== sourceKey;
                return (
                  <Cell
                    key={key}
                    status={status}
                    tasks={cellTasks}
                    open={!!expanded[key]}
                    onToggle={() =>
                      setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))
                    }
                    selectedId={selectedId}
                    onSelect={onSelect}
                    draggingId={draggingId}
                    canDrop={canDrop}
                    isOver={canDrop && overKey === key}
                    onDragStart={(taskId) => {
                      setDraggingId(taskId);
                      setOverKey(null);
                    }}
                    onDragEnd={clearDrag}
                    onDragOverCell={() => {
                      if (canDrop) setOverKey(key);
                    }}
                    onDragLeaveCell={() => {
                      setOverKey((prev) => (prev === key ? null : prev));
                    }}
                    onDropTask={(taskId) => {
                      if (status === "todo" && cellTasks.length >= TODO_CAP) {
                        setExpanded((prev) => ({ ...prev, [key]: true }));
                      }
                      plannerActions.moveTask(taskId, line.id, status);
                      onSelect(taskId);
                      clearDrag();
                    }}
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
                拖动任务卡片可跨列改状态或跨工作线移动
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Cell({
  status,
  tasks,
  open,
  onToggle,
  selectedId,
  onSelect,
  draggingId,
  canDrop,
  isOver,
  onDragStart,
  onDragEnd,
  onDragOverCell,
  onDragLeaveCell,
  onDropTask,
}: {
  status: Status;
  tasks: TaskModel[];
  open: boolean;
  onToggle: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  draggingId: string | null;
  canDrop: boolean;
  isOver: boolean;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  onDragOverCell: () => void;
  onDragLeaveCell: () => void;
  onDropTask: (id: string) => void;
}) {
  const compact = status === "todo";
  const capped = compact && tasks.length > TODO_CAP;
  const shown = capped && !open ? tasks.slice(0, TODO_CAP) : tasks;

  return (
    <div
      onDragOver={(e) => {
        if (!canDrop) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        onDragOverCell();
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          onDragLeaveCell();
        }
      }}
      onDrop={(e) => {
        if (!canDrop) return;
        e.preventDefault();
        const taskId = e.dataTransfer.getData("text/plain") || draggingId;
        if (taskId) onDropTask(taskId);
      }}
      className={`flex min-h-[92px] flex-wrap content-start gap-2 border-b border-l border-edge-soft p-2.5 transition-colors ${
        isOver
          ? "bg-[#EEF3FF] ring-2 ring-inset ring-accent/60"
          : canDrop
            ? "bg-[#F9FAFC]"
            : "bg-[#FCFCFD]"
      }`}
    >
      {shown.map((t) =>
        compact ? (
          <CompactRow
            key={t.id}
            task={t}
            selected={t.id === selectedId}
            dragging={t.id === draggingId}
            onSelect={onSelect}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
          />
        ) : (
          <TaskCard
            key={t.id}
            task={t}
            selected={t.id === selectedId}
            dragging={t.id === draggingId}
            onSelect={onSelect}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
          />
        ),
      )}
      {isOver && shown.length === 0 && (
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

function selectedStyle(selected: boolean, color: string) {
  return selected
    ? { borderColor: color, boxShadow: `0 0 0 1px ${color}` }
    : undefined;
}

function CompactRow({
  task,
  selected,
  dragging,
  onSelect,
  onDragStart,
  onDragEnd,
}: {
  task: TaskModel;
  selected: boolean;
  dragging: boolean;
  onSelect: (id: string) => void;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      draggable
      onClick={() => onSelect(task.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(task.id);
        }
      }}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", task.id);
        onDragStart(task.id);
      }}
      onDragEnd={onDragEnd}
      className={`flex min-h-9 w-full cursor-grab select-none items-center gap-2 rounded-lg border border-edge bg-white px-2.5 text-left transition-opacity hover:border-[#C4C9D2] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent active:cursor-grabbing ${
        dragging ? "border-dashed opacity-40" : ""
      }`}
      style={selectedStyle(selected, task.color)}
    >
      <ColorDot color={task.color} size={6} />
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
        {task.title}
      </span>
      <span className="flex-none text-xs text-muted">
        {formatMD(task.start)} 开始
      </span>
    </div>
  );
}

function TaskCard({
  task,
  selected,
  dragging,
  onSelect,
  onDragStart,
  onDragEnd,
}: {
  task: TaskModel;
  selected: boolean;
  dragging: boolean;
  onSelect: (id: string) => void;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      draggable
      onClick={() => onSelect(task.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(task.id);
        }
      }}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", task.id);
        onDragStart(task.id);
      }}
      onDragEnd={onDragEnd}
      className={`block max-w-full flex-[1_1_200px] cursor-grab select-none rounded-[10px] border border-edge bg-white p-3 text-left shadow-[0_1px_2px_rgba(20,24,32,.06)] transition-opacity hover:border-[#C4C9D2] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent active:cursor-grabbing ${
        dragging ? "border-dashed opacity-40" : ""
      }`}
      style={selectedStyle(selected, task.color)}
    >
      <span className="block text-sm leading-[1.35] font-semibold">{task.title}</span>
      <span className="mt-2 flex items-center gap-2 text-xs text-muted">
        <span className="inline-flex size-5 items-center justify-center rounded-full bg-edge-soft text-[11px] font-semibold text-ink-2">
          {task.owner.slice(0, 1)}
        </span>
        {formatMD(task.end)} 截止
        <span className="ml-auto">{subtaskSummary(task)}</span>
      </span>
      <span className="mt-2 block">
        <ProgressBar pct={task.pct} color={task.color} />
      </span>
    </div>
  );
}
