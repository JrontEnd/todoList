"use client";

import { Fragment, useState } from "react";
import { subtaskSummary, type TaskModel } from "@/lib/derive";
import { formatMD } from "@/lib/dates";
import { plannerActions } from "@/lib/store";
import { DEFAULT_SELECTED_ID } from "@/lib/seed";
import { ColorDot, SubtaskCheck, SubtaskText } from "./ui";

interface Props {
  tasks: TaskModel[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

const th = "border-b border-edge bg-panel px-3 py-2.5 text-left font-semibold text-muted";
const td = "border-b border-edge-soft px-3 py-2 align-middle";

export function ListView({ tasks, selectedId, onSelect }: Props) {
  const [open, setOpen] = useState<Record<string, boolean>>({
    [DEFAULT_SELECTED_ID]: true,
    t5: true,
  });

  return (
    <div className="overflow-x-auto rounded-xl border border-edge bg-white">
      <table className="w-full min-w-[760px] border-separate border-spacing-0 text-[13px]">
        <thead>
          <tr>
            <th scope="col" className={`${th} w-[44%]`}>任务 / 子任务</th>
            <th scope="col" className={`${th} w-[16%]`}>工作线</th>
            <th scope="col" className={`${th} w-[12%]`}>负责人</th>
            <th scope="col" className={`${th} w-[12%]`}>截止</th>
            <th scope="col" className={`${th} w-[16%]`}>进度</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => {
            const isOpen = !!open[t.id];
            const hasSubs = t.subtasks.length > 0;
            return (
              <Fragment key={t.id}>
                <tr className={t.id === selectedId ? "bg-[#F3F6FE]" : undefined}>
                  <td className={td}>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={!hasSubs}
                        aria-expanded={hasSubs ? isOpen : undefined}
                        aria-label={hasSubs ? `展开或收起「${t.title}」的子任务` : "没有子任务"}
                        onClick={() => setOpen((p) => ({ ...p, [t.id]: !p[t.id] }))}
                        className="size-7 flex-none rounded-md bg-edge-soft text-xs disabled:text-faint"
                      >
                        {hasSubs ? (isOpen ? "▾" : "▸") : "·"}
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelect(t.id)}
                        className="py-1.5 text-left text-sm font-semibold hover:text-accent"
                      >
                        {t.title}
                      </button>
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
                </tr>
                {isOpen &&
                  t.subtasks.map((s) => (
                    <tr key={s.id}>
                      <td className={td}>
                        <div className="flex items-center gap-2 pl-9">
                          <SubtaskCheck
                            done={s.done}
                            color={t.color}
                            title={s.title}
                            onToggle={() => plannerActions.toggleSubtask(t.id, s.id)}
                          />
                          <SubtaskText done={s.done}>{s.title}</SubtaskText>
                        </div>
                      </td>
                      <td className={td} />
                      <td className={td} />
                      <td className={td} />
                      <td className={`${td} text-xs text-muted`}>{s.done ? "完成" : "待办"}</td>
                    </tr>
                  ))}
              </Fragment>
            );
          })}
          {tasks.length === 0 && (
            <tr>
              <td colSpan={5} className="px-3 py-6 text-center text-muted">
                还没有任务。
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
