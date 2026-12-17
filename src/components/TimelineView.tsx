"use client";

import { byStart, type LineModel, type TaskModel } from "@/lib/derive";
import { addDays, diffDays, formatMD, maxISO, minISO, startOfWeek } from "@/lib/dates";

interface Props {
  lines: LineModel[];
  tasks: TaskModel[];
  today: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/** 至少显示 8 周；任务跨度更长时自动加宽。 */
const MIN_WEEKS = 8;

export function TimelineView({ lines, tasks, today, selectedId, onSelect }: Props) {
  const rangeStart = startOfWeek(minISO([today, ...tasks.map((t) => t.start)]));
  const rangeEnd = maxISO([today, ...tasks.map((t) => t.end)]);
  const weeks = Math.max(MIN_WEEKS, Math.ceil((diffDays(rangeStart, rangeEnd) + 1) / 7));
  const totalDays = weeks * 7;
  const pos = (iso: string) => (diffDays(rangeStart, iso) / totalDays) * 100;
  const todayLeft = ((diffDays(rangeStart, today) + 0.5) / totalDays) * 100;
  const weekStarts = Array.from({ length: weeks }, (_, i) => addDays(rangeStart, i * 7));
  const grid = `repeating-linear-gradient(90deg, var(--color-edge-soft) 0 1px, transparent 1px ${100 / weeks}%)`;
  const minWidth = Math.max(900, 220 + weeks * 85);

  return (
    <div className="overflow-x-auto rounded-xl border border-edge bg-white">
      <div style={{ minWidth }}>
        <div className="flex border-b border-edge bg-panel">
          <div className="w-[220px] flex-none px-3.5 py-2.5 text-xs text-muted">任务</div>
          <div
            className="grid flex-1"
            style={{ gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` }}
          >
            {weekStarts.map((w) => (
              <div key={w} className="border-l border-edge-soft px-2 py-2.5 text-xs text-muted">
                {formatMD(w)}
              </div>
            ))}
          </div>
        </div>

        {lines.map((line) => {
          const own = tasks.filter((t) => t.lineId === line.id).sort(byStart);
          return (
            <div key={line.id}>
              <div className="flex items-center gap-2 border-b border-edge-soft bg-[#F7F8FA] px-3.5 py-2 text-[13px] font-semibold">
                <span
                  aria-hidden="true"
                  className="size-2.5 rounded-[3px]"
                  style={{ background: line.color }}
                />
                {line.name}
              </div>
              {own.length === 0 && (
                <div className="border-b border-edge-soft px-3.5 py-2.5 text-xs text-muted">
                  这条线还没有任务
                </div>
              )}
              {own.map((t) => {
                const selected = t.id === selectedId;
                const left = pos(t.start);
                const width = ((diffDays(t.start, t.end) + 1) / totalDays) * 100;
                return (
                  <div key={t.id} className="flex border-b border-edge-soft">
                    <button
                      type="button"
                      onClick={() => onSelect(t.id)}
                      className={`w-[220px] flex-none truncate px-3.5 py-2.5 text-left text-[13px] hover:text-accent ${selected ? "font-semibold" : ""}`}
                    >
                      {t.title}
                    </button>
                    <div className="relative min-h-11 flex-1" style={{ backgroundImage: grid }}>
                      <div
                        aria-hidden="true"
                        className="absolute inset-y-0 w-0.5 bg-today"
                        style={{ left: `${todayLeft}%` }}
                      />
                      <button
                        type="button"
                        aria-label={`${t.title}：${formatMD(t.start)} 到 ${formatMD(t.end)}，完成 ${t.pct}%`}
                        onClick={() => onSelect(t.id)}
                        className="absolute top-[9px] h-[26px] overflow-hidden rounded-md px-2 text-left text-xs font-semibold whitespace-nowrap text-white"
                        style={{
                          left: `${left}%`,
                          width: `${width}%`,
                          background: t.status === "done" ? `${t.color}99` : t.color,
                          outline: selected ? "2px solid #1A1D23" : undefined,
                          outlineOffset: 1,
                        }}
                      >
                        {t.pct}%
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
