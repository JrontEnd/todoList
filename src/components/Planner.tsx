"use client";

import { useState } from "react";
import { buildModel } from "@/lib/derive";
import { addDays, formatMD, startOfWeek } from "@/lib/dates";
import { DEFAULT_SELECTED_ID } from "@/lib/seed";
import { plannerActions, usePlanner } from "@/lib/store";
import { useToday } from "@/lib/useToday";
import { BoardView } from "./BoardView";
import { ListView } from "./ListView";
import { NewTaskDialog } from "./NewTaskDialog";
import { TaskDetail } from "./TaskDetail";
import { TimelineView } from "./TimelineView";
import { ColorDot } from "./ui";

type ViewKey = "board" | "list" | "time";

const VIEWS: { key: ViewKey; label: string }[] = [
  { key: "board", label: "泳道" },
  { key: "list", label: "列表" },
  { key: "time", label: "时间线" },
];

export default function Planner() {
  const data = usePlanner();
  const today = useToday();
  const [view, setView] = useState<ViewKey>("board");
  const [selectedId, setSelectedId] = useState<string | null>(DEFAULT_SELECTED_ID);
  const [creating, setCreating] = useState(false);

  // 服务端渲染和首次水合时还没有「今天」和本地存储里的数据，先显示骨架
  if (!today) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted">
        正在载入规划…
      </div>
    );
  }

  const { lines, tasks } = buildModel(data);
  const selected = tasks.find((t) => t.id === selectedId) ?? tasks[0] ?? null;
  const weekStart = startOfWeek(today);

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center gap-4 border-b border-edge bg-white px-7 py-4">
        <div className="mr-auto flex flex-col gap-0.5">
          <h1 className="m-0 text-xl font-bold">工作规划</h1>
          <span className="text-[13px] text-muted">
            {lines.length} 条线 · {tasks.length} 个任务 · 本周 {formatMD(weekStart)} –{" "}
            {formatMD(addDays(weekStart, 6))}
          </span>
        </div>
        <div
          role="tablist"
          aria-label="切换视图"
          className="flex gap-1 rounded-[10px] bg-edge-soft p-1"
        >
          {VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              role="tab"
              aria-selected={view === v.key}
              onClick={() => setView(v.key)}
              className={`min-h-9 rounded-lg px-4 text-sm font-semibold ${
                view === v.key
                  ? "bg-white text-ink shadow-[0_1px_2px_rgba(20,24,32,.12)]"
                  : "text-muted hover:text-ink"
              }`}
            >
              {v.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="min-h-10 rounded-lg bg-accent px-4 font-semibold text-white hover:bg-accent-ink"
        >
          + 新建任务
        </button>
      </header>

      <div className="flex flex-wrap items-center gap-2 border-b border-edge bg-white px-7 py-3 text-[13px]">
        <span className="mr-1 text-muted">工作线</span>
        {lines.map((l) => (
          <span
            key={l.id}
            className="inline-flex items-center gap-1.5 rounded-full border border-edge bg-white px-2.5 py-1.5"
          >
            <ColorDot color={l.color} />
            {l.name}
            <span className="text-muted">{l.openCount} 项未完</span>
          </span>
        ))}
        <button
          type="button"
          onClick={() => {
            if (window.confirm("用示例数据覆盖当前所有工作线和任务？")) {
              plannerActions.resetToSample();
              setSelectedId(DEFAULT_SELECTED_ID);
            }
          }}
          className="ml-auto rounded-md px-2 py-1 text-xs text-muted hover:bg-panel hover:text-ink"
        >
          恢复示例数据
        </button>
      </div>

      <div className="flex flex-1 flex-wrap items-start gap-5 px-7 py-5">
        <main className="min-w-0 flex-[999_1_560px]">
          {view === "board" && (
            <BoardView
              lines={lines}
              tasks={tasks}
              selectedId={selected?.id ?? null}
              onSelect={setSelectedId}
            />
          )}
          {view === "list" && (
            <ListView tasks={tasks} selectedId={selected?.id ?? null} onSelect={setSelectedId} />
          )}
          {view === "time" && (
            <TimelineView
              lines={lines}
              tasks={tasks}
              today={today}
              selectedId={selected?.id ?? null}
              onSelect={setSelectedId}
            />
          )}
        </main>
        <TaskDetail key={selected?.id ?? "none"} task={selected} />
      </div>

      {creating && (
        <NewTaskDialog
          lines={data.lines}
          today={today}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setSelectedId(id);
            setCreating(false);
          }}
        />
      )}
    </div>
  );
}
