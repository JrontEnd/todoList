"use client";

import { Fragment, useState } from "react";
import { byStart, subtaskSummary, type LineModel, type TaskModel } from "@/lib/derive";
import { formatMD } from "@/lib/dates";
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
}

export function BoardView({ lines, tasks, selectedId, onSelect }: Props) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [addingLine, setAddingLine] = useState(false);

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
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <ColorDot color={line.color} size={10} square />
                  {line.name}
                </div>
                <ProgressBar pct={line.pct} color={line.color} label={`${line.name}完成度`} />
                <span className="text-xs text-muted">
                  完成 {line.pct}% · 负责人 {line.lead}
                </span>
              </div>
              {STATUS_ORDER.map((status) => {
                const key = `${line.id}:${status}`;
                return (
                  <Cell
                    key={key}
                    status={status}
                    tasks={tasks
                      .filter((t) => t.lineId === line.id && t.status === status)
                      .sort(byStart)}
                    open={!!expanded[key]}
                    onToggle={() =>
                      setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))
                    }
                    selectedId={selectedId}
                    onSelect={onSelect}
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
      <div className="px-3.5 py-2.5">
        {addingLine ? (
          <AddLineForm onDone={() => setAddingLine(false)} />
        ) : (
          <button
            type="button"
            onClick={() => setAddingLine(true)}
            className="min-h-10 rounded-lg border border-dashed border-[#C4C9D2] bg-white px-3.5 text-[13px] font-semibold text-ink-2 hover:bg-panel"
          >
            + 添加工作线
          </button>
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
}: {
  status: Status;
  tasks: TaskModel[];
  open: boolean;
  onToggle: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const compact = status === "todo";
  const capped = compact && tasks.length > TODO_CAP;
  const shown = capped && !open ? tasks.slice(0, TODO_CAP) : tasks;

  return (
    <div className="flex min-h-[92px] flex-wrap content-start gap-2 border-b border-l border-edge-soft bg-[#FCFCFD] p-2.5">
      {shown.map((t) =>
        compact ? (
          <CompactRow
            key={t.id}
            task={t}
            selected={t.id === selectedId}
            onSelect={onSelect}
          />
        ) : (
          <TaskCard
            key={t.id}
            task={t}
            selected={t.id === selectedId}
            onSelect={onSelect}
          />
        ),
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
  onSelect,
}: {
  task: TaskModel;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onSelect(task.id)}
      className="flex min-h-9 w-full items-center gap-2 rounded-lg border border-edge bg-white px-2.5 text-left hover:border-[#C4C9D2]"
      style={selectedStyle(selected, task.color)}
    >
      <ColorDot color={task.color} size={6} />
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
        {task.title}
      </span>
      <span className="flex-none text-xs text-muted">
        {formatMD(task.start)} 开始
      </span>
    </button>
  );
}

function TaskCard({
  task,
  selected,
  onSelect,
}: {
  task: TaskModel;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onSelect(task.id)}
      className="block max-w-full flex-[1_1_200px] rounded-[10px] border border-edge bg-white p-3 text-left shadow-[0_1px_2px_rgba(20,24,32,.06)] hover:border-[#C4C9D2]"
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
    </button>
  );
}
