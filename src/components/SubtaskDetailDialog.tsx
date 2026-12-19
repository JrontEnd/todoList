"use client";

import { useState } from "react";
import type { TaskModel } from "@/lib/derive";
import { plannerActions } from "@/lib/store";
import type { Subtask } from "@/lib/types";
import { ColorDot } from "./ui";

interface Props {
  task: TaskModel;
  subtask: Subtask;
  onClose: () => void;
  onSaved?: (message: string) => void;
}

export function SubtaskDetailDialog({ task, subtask, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState(subtask.detail ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedDraft = draft.trim();
  const trimmedInitial = (subtask.detail ?? "").trim();
  const dirty = trimmedDraft !== trimmedInitial;

  const handleSave = async () => {
    if (saving) return;
    if (!dirty) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    const res = await plannerActions.setSubtaskDetail(task.id, subtask.id, draft);
    setSaving(false);
    if (!res.ok) {
      setError(res.error ?? "保存子任务详情失败");
      return;
    }
    onSaved?.(
      trimmedDraft
        ? `已保存子任务「${subtask.title}」的任务详情，派发 Agent 时将自动传入`
        : `已清空子任务「${subtask.title}」的任务详情`,
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(15,23,42,.32)] p-4 backdrop-blur-[1px]"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !saving) {
          onClose();
        } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          void handleSave();
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="subtask-detail-title"
        className="w-full max-w-lg rounded-2xl border border-[#E5E7EB] bg-white p-5 shadow-[0_24px_64px_rgba(15,23,42,.2)]"
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="mb-1 flex items-center gap-1.5 text-xs text-muted">
              <ColorDot color={task.color} size={8} />
              <span className="truncate">
                {task.lineName} · {task.title}
              </span>
            </div>
            <h2
              id="subtask-detail-title"
              className="m-0 break-words text-[17px] font-bold tracking-[-0.01em] text-ink"
            >
              任务详情 · {subtask.title}
            </h2>
            <p className="mt-1 mb-0 text-xs leading-relaxed text-muted">
              可提前编写该子任务的需求说明、实现要点或验收标准；派发 Agent 时将自动传入 Prompt。
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="关闭"
            className="flex size-7 flex-none items-center justify-center rounded-lg text-base text-muted transition-colors hover:bg-panel hover:text-ink"
          >
            ×
          </button>
        </div>

        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave();
          }}
        >
          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted">
            <span>详情内容（支持多行）</span>
            <textarea
              autoFocus
              rows={8}
              disabled={saving}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={`例如：\n- 具体目标与需求背景\n- 涉及的页面、接口或文件路径\n- 约束条件与验收标准`}
              className="w-full resize-y rounded-xl border border-[#D5D9E0] bg-white px-3 py-2.5 text-[13px] leading-relaxed text-ink placeholder:text-[#9CA3AF] focus:border-accent focus:outline-none disabled:bg-panel"
            />
          </label>

          {error && (
            <p
              role="alert"
              className="m-0 rounded-xl bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]"
            >
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-3 text-xs text-muted">
              <span>{trimmedDraft.length} 字 · Ctrl+↵ 保存</span>
              {trimmedDraft.length > 0 && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setDraft("")}
                  className="rounded px-1.5 py-0.5 text-muted hover:bg-[#FDECEC] hover:text-[#B42318]"
                >
                  清空
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="min-h-9 rounded-lg px-3.5 text-[13px] text-muted hover:bg-panel"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-9 rounded-lg bg-accent px-4 text-[13px] font-semibold text-white hover:bg-accent-ink disabled:opacity-50"
              >
                {saving ? "保存中…" : "保存"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
