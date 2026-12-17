"use client";

import { useState } from "react";
import { addDays } from "@/lib/dates";
import { plannerActions } from "@/lib/store";
import type { Line } from "@/lib/types";

interface Props {
  lines: Line[];
  today: string;
  onClose: () => void;
  onCreated: (id: string) => void;
}

const field = "min-h-10 rounded-lg border border-[#D5D9E0] px-3 text-[13px] text-ink";
const label = "flex flex-col gap-1 text-xs text-muted";

export function NewTaskDialog({ lines, today, onClose, onCreated }: Props) {
  const [title, setTitle] = useState("");
  const [lineId, setLineId] = useState(lines[0]?.id ?? "");
  const [owner, setOwner] = useState("我");
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(addDays(today, 7));
  const [error, setError] = useState("");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(20,24,32,.35)] p-4"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-task-title"
        className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl"
      >
        <h2 id="new-task-title" className="m-0 mb-4 text-lg font-bold">
          新建任务
        </h2>
        {lines.length === 0 ? (
          <div className="flex flex-col gap-4 text-sm text-muted">
            先在泳道视图底部添加一条工作线，再新建任务。
            <button
              type="button"
              onClick={onClose}
              className="min-h-10 self-end rounded-lg bg-ink px-4 text-[13px] font-semibold text-white"
            >
              好的
            </button>
          </div>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              const t = title.trim();
              if (!t) return setError("请填写任务标题");
              if (end < start) return setError("截止日期不能早于开始日期");
              const id = plannerActions.addTask({
                title: t,
                lineId,
                owner: owner.trim() || "我",
                start,
                end,
              });
              onCreated(id);
            }}
          >
            <label className={label}>
              任务标题
              <input
                autoFocus
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="比如：首页改版评审"
                className={field}
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className={label}>
                工作线
                <select value={lineId} onChange={(e) => setLineId(e.target.value)} className={field}>
                  {lines.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                负责人
                <input value={owner} onChange={(e) => setOwner(e.target.value)} className={field} />
              </label>
              <label className={label}>
                开始
                <input
                  type="date"
                  required
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                  className={field}
                />
              </label>
              <label className={label}>
                截止
                <input
                  type="date"
                  required
                  value={end}
                  min={start}
                  onChange={(e) => setEnd(e.target.value)}
                  className={field}
                />
              </label>
            </div>
            {error && (
              <p role="alert" className="m-0 text-xs text-[#B42318]">
                {error}
              </p>
            )}
            <div className="mt-1 flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="min-h-10 rounded-lg px-4 text-[13px] text-muted hover:bg-panel"
              >
                取消
              </button>
              <button
                type="submit"
                className="min-h-10 rounded-lg bg-accent px-4 text-[13px] font-semibold text-white hover:bg-accent-ink"
              >
                创建
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
