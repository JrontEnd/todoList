"use client";

import { useState } from "react";
import { subtaskSummary, type TaskModel } from "@/lib/derive";
import { formatMD } from "@/lib/dates";
import { plannerActions } from "@/lib/store";
import { STATUS_LABEL, STATUS_ORDER, type Subtask } from "@/lib/types";
import { DispatchAgentDialog } from "./DispatchAgentDialog";
import { ColorDot, ProgressBar, SubtaskCheck, SubtaskText } from "./ui";

export function TaskDetail({
  task,
  onNotice,
}: {
  task: TaskModel | null;
  onNotice?: (message: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [dispatching, setDispatching] = useState<{
    task: TaskModel;
    subtask?: Subtask;
  } | null>(null);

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
    plannerActions.addSubtask(task.id, title);
    setDraft("");
  };

  return (
    <aside
      aria-label="任务详情"
      className="box-border flex max-w-[420px] flex-[1_1_320px] flex-col gap-4 self-start rounded-xl border border-edge bg-white p-5"
    >
      <div className="flex items-center gap-2 text-xs text-muted">
        <ColorDot color={task.color} />
        {task.lineName}
        <span className="ml-auto rounded-md bg-edge-soft px-2 py-[3px] text-ink-2">
          {STATUS_LABEL[task.status]}
        </span>
      </div>
      <div className="flex items-start justify-between gap-2">
        <h2 className="m-0 text-lg leading-[1.35] font-bold">{task.title}</h2>
        <button
          type="button"
          onClick={() => setDispatching({ task })}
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
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {task.subtasks.map((s) => (
            <li key={s.id} className="group flex items-center gap-2.5 border-b border-[#F1F2F5] py-1.5">
              <SubtaskCheck
                done={s.done}
                color={task.color}
                title={s.title}
                onToggle={() => plannerActions.toggleSubtask(task.id, s.id)}
              />
              <SubtaskText done={s.done}>{s.title}</SubtaskText>
              <button
                type="button"
                title={`派发子任务「${s.title}」给 Orca Agent`}
                onClick={() => setDispatching({ task, subtask: s })}
                className="ml-auto flex-none rounded-md border border-accent/35 bg-[#EEF3FF] px-2 py-1 text-[11px] font-semibold text-accent hover:bg-[#DFE9FF]"
              >
                派发
              </button>
              <button
                type="button"
                aria-label={`删除子任务「${s.title}」`}
                onClick={() => plannerActions.removeSubtask(task.id, s.id)}
                className="size-7 flex-none rounded-md text-faint opacity-60 group-hover:opacity-100 hover:bg-edge-soft hover:text-ink focus-visible:opacity-100"
              >
                ×
              </button>
            </li>
          ))}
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
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          addSub();
        }}
      >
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
      </form>
      <p className="m-0 text-xs leading-normal text-muted">
        子任务全部勾完，父任务自动移到「已完成」；勾了一部分就算「进行中」。
      </p>

      <button
        type="button"
        onClick={() => {
          if (window.confirm(`删除任务「${task.title}」？`)) plannerActions.removeTask(task.id);
        }}
        className="self-start rounded-md px-2 py-1 text-xs text-muted hover:bg-[#FDECEC] hover:text-[#B42318]"
      >
        删除任务
      </button>

      {dispatching && (
        <DispatchAgentDialog
          task={dispatching.task}
          subtask={dispatching.subtask}
          onClose={() => setDispatching(null)}
          onDispatched={(summary) => {
            setDispatching(null);
            onNotice?.(summary);
            void plannerActions.refreshFromServer();
          }}
        />
      )}
    </aside>
  );
}
