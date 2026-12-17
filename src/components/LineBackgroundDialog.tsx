"use client";

import { useState } from "react";
import type { LineModel } from "@/lib/derive";
import { plannerActions } from "@/lib/store";
import { ColorDot } from "./ui";

interface Props {
  line: LineModel;
  onClose: () => void;
  onSaved?: (message: string) => void;
}

export function LineBackgroundDialog({ line, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState(line.background ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedDraft = draft.trim();
  const trimmedInitial = (line.background ?? "").trim();
  const dirty = trimmedDraft !== trimmedInitial;

  const handleSave = async () => {
    if (saving) return;
    if (!dirty) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    const res = await plannerActions.setLineBackground(line.id, draft);
    setSaving(false);
    if (!res.ok) {
      setError(res.error ?? "保存项目背景失败");
      return;
    }
    onSaved?.(
      trimmedDraft
        ? `已保存「${line.name}」的项目背景，派发 Agent 时将自动传入`
        : `已清空「${line.name}」的项目背景`,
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
        aria-labelledby="line-background-title"
        className="w-full max-w-lg rounded-2xl border border-[#E5E7EB] bg-white p-5 shadow-[0_24px_64px_rgba(15,23,42,.2)]"
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="line-background-title"
              className="m-0 flex items-center gap-2 text-[17px] font-bold tracking-[-0.01em] text-ink"
            >
              <ColorDot color={line.color} size={10} square />
              <span className="truncate">项目背景 · {line.name}</span>
            </h2>
            <p className="mt-1 mb-0 text-xs leading-relaxed text-muted">
              派发该工作线下的任务或子任务给 Agent 时，此处的项目背景会自动附带在 Prompt 中。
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
            <span>背景说明（支持多行）</span>
            <textarea
              autoFocus
              rows={7}
              disabled={saving}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={`例如：\n- 项目定位与业务目标\n- 技术栈、仓库结构或关键模块\n- 代码规范、兼容要求或派发注意事项`}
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
