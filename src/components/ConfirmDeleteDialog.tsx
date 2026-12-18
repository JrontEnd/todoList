"use client";

import type { TaskModel } from "@/lib/derive";
import type { Subtask } from "@/lib/types";
import { ColorDot, TrashIcon } from "./ui";

export type DeleteTarget =
  | { kind: "task"; task: TaskModel }
  | { kind: "subtask"; task: TaskModel; subtask: Subtask };

interface Props {
  target: DeleteTarget;
  activeAgentCount?: number;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDeleteDialog({
  target,
  activeAgentCount = 0,
  onCancel,
  onConfirm,
}: Props) {
  const isTask = target.kind === "task";
  const heading = isTask ? "删除主任务" : "删除子任务";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(15,23,42,.34)] p-4 backdrop-blur-[1px]"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-delete-title"
        aria-describedby="confirm-delete-desc"
        className="w-full max-w-md rounded-2xl border border-[#E5E7EB] bg-white p-5 shadow-[0_24px_64px_rgba(15,23,42,.2)]"
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex size-8 flex-none items-center justify-center rounded-xl bg-[#FEF2F2] text-[#B42318]">
              <TrashIcon size={16} />
            </span>
            <h2
              id="confirm-delete-title"
              className="m-0 text-[16px] font-bold tracking-[-0.01em] text-ink"
            >
              {heading}
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="关闭"
            className="flex size-7 flex-none items-center justify-center rounded-lg text-base text-muted transition-colors hover:bg-panel hover:text-ink"
          >
            ×
          </button>
        </div>

        <div id="confirm-delete-desc" className="flex flex-col gap-2.5 text-[13px] text-ink-2">
          <p className="m-0 leading-relaxed">
            {isTask
              ? "确定要删除以下主任务吗？"
              : "确定要删除以下子任务吗？"}
          </p>

          <div className="flex flex-col gap-1 rounded-xl border border-edge bg-panel px-3 py-2.5">
            <div className="flex items-center gap-2 text-xs text-muted">
              <ColorDot color={target.task.color} size={7} />
              <span className="truncate">
                {isTask
                  ? target.task.lineName
                  : `${target.task.lineName} · ${target.task.title}`}
              </span>
            </div>
            <div className="text-sm font-semibold text-ink break-words">
              {isTask ? target.task.title : target.subtask.title}
            </div>
          </div>

          {isTask && target.task.subtasks.length > 0 && (
            <p className="m-0 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs leading-relaxed text-[#B42318]">
              该任务包含 {target.task.subtasks.length} 个子任务（已完成 {target.task.doneCount} 个），删除主任务后将一并删除。
            </p>
          )}

          {activeAgentCount > 0 && (
            <p className="m-0 rounded-xl border border-[#FED7AA] bg-[#FFF7ED] px-3 py-2 text-xs leading-relaxed text-[#B45309]">
              当前有 {activeAgentCount} 个关联 Agent 仍在运行，删除仅会移除规划条目，不会中止 Orca 中的会话。
            </p>
          )}

          <p className="m-0 text-xs leading-relaxed text-muted">
            {isTask
              ? "删前版本会自动保存至本地 backups/ 滚动备份。"
              : "删除后会自动重新计算所属主任务的完成度与状态，删前版本会自动备份。"}
          </p>
        </div>

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={onCancel}
            className="min-h-9 rounded-lg border border-edge bg-white px-3.5 text-[13px] font-medium text-ink-2 transition-colors hover:bg-panel"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-[#DC2626] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#B91C1C]"
          >
            <TrashIcon size={14} />
            确认删除
          </button>
        </div>
      </div>
    </div>
  );
}
