"use client";

import { useRef, useState } from "react";
import {
  formatAgentLabel,
  getAgentStateLabel,
  isAgentActiveState,
  summarizeTaskDispatches,
  type AgentDispatchRecord,
} from "@/lib/agentDispatches";
import { agentDispatchActions, useAgentDispatches } from "@/lib/agentStore";
import { buildModel, type TaskModel } from "@/lib/derive";
import { addDays, formatMD, startOfWeek } from "@/lib/dates";
import { plannerActions, usePlanner, usePlannerSync } from "@/lib/store";
import type { Subtask } from "@/lib/types";
import { useToday } from "@/lib/useToday";
import {
  AgentStateDot,
  canFocusDispatch,
  JumpArrowIcon,
} from "./AgentStatusBadge";
import { BoardView } from "./BoardView";
import { ConfirmDeleteDialog, type DeleteTarget } from "./ConfirmDeleteDialog";
import { LineBackgroundDialog } from "./LineBackgroundDialog";
import { ListView } from "./ListView";
import { NewTaskDialog } from "./NewTaskDialog";
import { SubtaskDetailDialog } from "./SubtaskDetailDialog";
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
  const sync = usePlannerSync();
  const agentState = useAgentDispatches();
  const today = useToday();
  const [view, setView] = useState<ViewKey>("board");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [editingSubtaskRef, setEditingSubtaskRef] = useState<{
    taskId: string;
    subId: string;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [focusingAgentId, setFocusingAgentId] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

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
  const editingLine = editingLineId
    ? (lines.find((l) => l.id === editingLineId) ?? null)
    : null;
  const weekStart = startOfWeek(today);

  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const editingSubtaskTarget = (() => {
    if (!editingSubtaskRef) return null;
    const currentTask = taskById.get(editingSubtaskRef.taskId);
    if (!currentTask) return null;
    const currentSub = currentTask.subtasks.find(
      (s) => s.id === editingSubtaskRef.subId,
    );
    if (!currentSub) return null;
    return { task: currentTask, subtask: currentSub };
  })();
  const liveDispatches = agentState.dispatches.filter((rec) => {
    const task = taskById.get(rec.taskId);
    if (!task) return false;
    if (rec.subId && !task.subtasks.some((s) => s.id === rec.subId)) return false;
    return true;
  });

  const dispatchesByTask = new Map<string, AgentDispatchRecord[]>();
  const dispatchesBySubtask = new Map<string, AgentDispatchRecord[]>();
  for (const rec of liveDispatches) {
    const taskList = dispatchesByTask.get(rec.taskId) ?? [];
    taskList.push(rec);
    dispatchesByTask.set(rec.taskId, taskList);
    if (rec.subId) {
      const subKey = `${rec.taskId}:${rec.subId}`;
      const subList = dispatchesBySubtask.get(subKey) ?? [];
      subList.push(rec);
      dispatchesBySubtask.set(subKey, subList);
    }
  }
  const agentOverview = summarizeTaskDispatches(liveDispatches);
  const parsedSyncMs = agentState.lastSyncedAt
    ? Date.parse(agentState.lastSyncedAt)
    : Number.NaN;
  const nowMs = Number.isFinite(parsedSyncMs) ? parsedSyncMs : undefined;

  const activeDeleteTarget: DeleteTarget | null = (() => {
    if (!deleteTarget) return null;
    const currentTask = taskById.get(deleteTarget.task.id);
    if (!currentTask) return null;
    if (deleteTarget.kind === "task") {
      return { kind: "task", task: currentTask };
    }
    const currentSub = currentTask.subtasks.find(
      (s) => s.id === deleteTarget.subtask.id,
    );
    if (!currentSub) return null;
    return { kind: "subtask", task: currentTask, subtask: currentSub };
  })();

  const deleteTargetActiveAgents = activeDeleteTarget
    ? (activeDeleteTarget.kind === "task"
        ? (dispatchesByTask.get(activeDeleteTarget.task.id) ?? [])
        : (dispatchesBySubtask.get(
            `${activeDeleteTarget.task.id}:${activeDeleteTarget.subtask.id}`,
          ) ?? [])
      ).filter((d) => isAgentActiveState(d.state)).length
    : 0;

  const handleRequestDeleteTask = (task: TaskModel) => {
    setDeleteTarget({ kind: "task", task });
  };

  const handleRequestDeleteSubtask = (task: TaskModel, subtask: Subtask) => {
    setDeleteTarget({ kind: "subtask", task, subtask });
  };

  const handleConfirmDelete = () => {
    if (!activeDeleteTarget) {
      setDeleteTarget(null);
      return;
    }

    if (activeDeleteTarget.kind === "task") {
      const { task } = activeDeleteTarget;
      const hadDispatches = (dispatchesByTask.get(task.id)?.length ?? 0) > 0;
      if (selected?.id === task.id) {
        const idx = tasks.findIndex((t) => t.id === task.id);
        const remaining = tasks.filter((t) => t.id !== task.id);
        const fallback = remaining[idx] ?? remaining[idx - 1] ?? null;
        setSelectedId(fallback?.id ?? null);
      }
      plannerActions.removeTask(task.id);
      setNotice(`已删除主任务「${task.title}」（删前版本已自动备份）`);
      if (hadDispatches) {
        void agentDispatchActions.refresh(false);
      }
    } else {
      const { task, subtask } = activeDeleteTarget;
      const hadDispatches =
        (dispatchesBySubtask.get(`${task.id}:${subtask.id}`)?.length ?? 0) > 0;
      plannerActions.removeSubtask(task.id, subtask.id);
      setNotice(`已删除子任务「${subtask.title}」（删前版本已自动备份）`);
      if (hadDispatches) {
        void agentDispatchActions.refresh(false);
      }
    }
    setDeleteTarget(null);
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      const res = await plannerActions.importBackupData(parsed);
      if (res.ok) {
        setNotice("已按 ID 合并导入备份（保留已有任务，不覆盖）");
      } else {
        setNotice(`导入失败：${res.error ?? "文件格式无效"}`);
      }
    } catch {
      setNotice("导入失败：无法解析所选 JSON 文件");
    }
  };

  const handleFocusAgent = async (record: AgentDispatchRecord) => {
    if (focusingAgentId) return;
    setFocusingAgentId(record.id);
    const res = await agentDispatchActions.focus(record);
    setFocusingAgentId(null);
    if (!res.ok) {
      setNotice(res.error ?? "无法跳转到 Orca");
      return;
    }

    const host =
      typeof window !== "undefined" ? window.location.hostname : "localhost";
    const isLoopback =
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]";
    const targetDesc = record.branch
      ? `${record.workspaceName} (${record.branch})`
      : record.workspaceName;
    const kindLabel = res.method === "terminal" ? "终端" : "工作区";

    if (res.note) {
      setNotice(res.note);
    } else if (!isLoopback) {
      setNotice(`已在宿主机 Orca 切换到${kindLabel}：${targetDesc}`);
    } else if (res.windowRaised === false) {
      setNotice(
        `已在 Orca 切换到${kindLabel}：${targetDesc}（如窗口未自动置前，请手动切到 Orca）`,
      );
    } else {
      setNotice(`已跳转到 Orca ${kindLabel}：${targetDesc}`);
    }
  };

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
        {lines.length === 0 ? (
          <span className="text-faint">暂无工作线</span>
        ) : (
          lines.map((l) => (
            <button
              key={l.id}
              type="button"
              onClick={() => setEditingLineId(l.id)}
              title={
                l.background
                  ? `项目背景：${l.background}\n点击编辑`
                  : "点击编辑该工作线的项目背景"
              }
              className="inline-flex items-center gap-1.5 rounded-full border border-edge bg-white px-2.5 py-1.5 text-left transition-colors hover:border-[#C4C9D2] hover:bg-panel"
            >
              <ColorDot color={l.color} />
              <span>{l.name}</span>
              <span className="text-muted">{l.openCount} 项未完</span>
              {l.background && (
                <span className="rounded-full bg-[#EEF3FF] px-1.5 py-0.5 text-[11px] font-medium text-accent">
                  背景
                </span>
              )}
            </button>
          ))
        )}

        <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
          {(agentOverview.total > 0 || !agentState.orcaReachable) && (() => {
            const primary = agentOverview.primary;
            const canJumpOverview = Boolean(
              agentState.orcaReachable && canFocusDispatch(primary),
            );
            const isJumpingOverview = Boolean(
              primary && focusingAgentId === primary.id,
            );
            const overviewToneClass = !agentState.orcaReachable
              ? "border-[#FECACA] bg-[#FEF2F2] text-[#B42318]"
              : agentOverview.blockedCount > 0
                ? "border-[#FED7AA] bg-[#FFF7ED] text-[#B45309] hover:bg-[#FFEDD5]"
                : agentOverview.workingCount > 0
                  ? "border-[#CFE0FF] bg-[#EEF3FF] text-[#1F3FB0] hover:bg-[#DFE9FF]"
                  : "border-edge bg-panel text-muted hover:bg-white hover:text-ink";
            return (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  disabled={isJumpingOverview}
                  onClick={() => {
                    if (canJumpOverview && primary) {
                      void handleFocusAgent(primary);
                    } else {
                      void agentDispatchActions.refresh(true);
                    }
                  }}
                  title={
                    !agentState.orcaReachable
                      ? "暂未连接到本地 Orca 运行时，点击重试刷新"
                      : primary && canJumpOverview
                        ? [
                            `关联 Agent：${agentOverview.workingCount} 执行中 · ${agentOverview.blockedCount} 等待确认 · ${agentOverview.doneCount} 已完成`,
                            `点击一键跳转到 Orca：${formatAgentLabel(primary.agent)} · ${getAgentStateLabel(primary.state, primary.outcome)}（${primary.subtaskTitle || primary.taskTitle}）`,
                          ].join("\n")
                        : `关联 Agent：${agentOverview.workingCount} 执行中 · ${agentOverview.blockedCount} 等待确认 · ${agentOverview.doneCount} 已完成（点击刷新）`
                  }
                  className={`group/jump inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors disabled:cursor-wait disabled:opacity-70 ${overviewToneClass}`}
                >
                  {!agentState.orcaReachable ? (
                    <>
                      <span className="size-1.5 rounded-full bg-[#B42318]" />
                      <span>Orca 离线</span>
                    </>
                  ) : primary ? (
                    <>
                      <AgentStateDot
                        state={primary.state}
                        outcome={primary.outcome}
                        size="xs"
                      />
                      <span>
                        {isJumpingOverview
                          ? "跳转 Orca 中…"
                          : agentOverview.blockedCount > 0
                            ? `Agent 等待确认 ${agentOverview.blockedCount}`
                            : agentOverview.workingCount > 0
                              ? `Agent 执行中 ${agentOverview.workingCount}`
                              : `关联 Agent ${agentOverview.total}`}
                      </span>
                      {canJumpOverview && !isJumpingOverview && (
                        <JumpArrowIcon className="size-3" />
                      )}
                    </>
                  ) : null}
                </button>
                {canJumpOverview && (
                  <button
                    type="button"
                    onClick={() => void agentDispatchActions.refresh(true)}
                    title="立即刷新关联 Agent 状态"
                    aria-label="立即刷新关联 Agent 状态"
                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded-full border border-edge bg-white text-muted transition-colors hover:bg-panel hover:text-ink"
                  >
                    <svg viewBox="0 0 16 16" fill="none" className="size-3" aria-hidden="true">
                      <path
                        d="M13 8A5 5 0 1 1 11.4 4.35M13 3.5V6.5H10"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                )}
              </div>
            );
          })()}
          <span
            title={sync.filePath || "本地共享数据文件"}
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 ${
              sync.status === "error" || sync.status === "offline"
                ? "bg-[#FDECEC] text-[#B42318]"
                : "bg-panel text-muted"
            }`}
          >
            <span
              className={`size-1.5 rounded-full ${
                sync.status === "synced"
                  ? "bg-[#15803D]"
                  : sync.status === "saving" || sync.status === "loading"
                    ? "bg-accent"
                    : "bg-[#B42318]"
              }`}
            />
            {sync.status === "synced" &&
              `已与 Orca 共享存储 · rev ${sync.revision} · 备份 ${sync.backupCount + sync.snapshotCount}`}
            {sync.status === "saving" && "正在原子写入并备份…"}
            {sync.status === "loading" && "正在连接共享数据…"}
            {sync.status === "offline" && "离线缓存模式"}
            {sync.status === "error" && "同步异常"}
          </span>

          {(sync.status === "error" || sync.status === "offline") && (
            <button
              type="button"
              onClick={() => void plannerActions.retrySync()}
              className="rounded-md border border-edge bg-white px-2 py-1 text-ink-2 hover:bg-panel"
            >
              重试同步
            </button>
          )}

          <a
            href="/api/planner/backup"
            download
            className="rounded-md px-2 py-1 text-muted hover:bg-panel hover:text-ink"
          >
            导出备份
          </a>

          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="rounded-md px-2 py-1 text-muted hover:bg-panel hover:text-ink"
          >
            合并导入
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImportFile(file);
              e.target.value = "";
            }}
          />

          {(lines.length > 0 || tasks.length > 0) && (
            <button
              type="button"
              onClick={() => {
                if (
                  window.confirm(
                    "清空当前所有工作线和任务？清空前会自动在本地 backups/snapshots/ 保存一份永久快照。",
                  )
                ) {
                  plannerActions.clearAll();
                  setSelectedId(null);
                  setNotice("已清空，清空前的快照已自动归档至本地 backups/snapshots/");
                }
              }}
              className="rounded-md px-2 py-1 text-muted hover:bg-[#FDECEC] hover:text-[#B42318]"
            >
              清空数据
            </button>
          )}
        </div>
      </div>

      {(sync.error || sync.recoveredFromBackup || notice) && (
        <div className="flex flex-wrap items-center gap-3 border-b border-edge bg-[#FFFBEB] px-7 py-2 text-xs text-[#92400E]">
          {sync.error && <span>{sync.error}</span>}
          {sync.recoveredFromBackup && (
            <span>
              检测到主文件异常，已自动从备份 {sync.recoveredFromBackup} 恢复数据（原文件已隔离在 corrupted/ 目录）。
            </span>
          )}
          {notice && <span>{notice}</span>}
          {notice && (
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="ml-auto rounded px-1.5 py-0.5 text-[#92400E] hover:bg-[#FEF3C7]"
            >
              知道了
            </button>
          )}
        </div>
      )}

      <div className="flex flex-1 flex-wrap items-start gap-5 px-7 py-5">
        <main className="min-w-0 flex-[999_1_560px]">
          {view === "board" && (
            <BoardView
              lines={lines}
              tasks={tasks}
              selectedId={selected?.id ?? null}
              onSelect={setSelectedId}
              onDeleteTask={handleRequestDeleteTask}
              onEditLineBackground={setEditingLineId}
              dispatchesByTask={dispatchesByTask}
              nowMs={nowMs}
              onFocusAgent={(rec) => void handleFocusAgent(rec)}
              focusingAgentId={focusingAgentId}
            />
          )}
          {view === "list" && (
            <ListView
              tasks={tasks}
              selectedId={selected?.id ?? null}
              onSelect={setSelectedId}
              onDeleteTask={handleRequestDeleteTask}
              onDeleteSubtask={handleRequestDeleteSubtask}
              onEditSubtaskDetail={(task, subtask) =>
                setEditingSubtaskRef({ taskId: task.id, subId: subtask.id })
              }
              dispatchesByTask={dispatchesByTask}
              dispatchesBySubtask={dispatchesBySubtask}
              nowMs={nowMs}
              onFocusAgent={(rec) => void handleFocusAgent(rec)}
              focusingAgentId={focusingAgentId}
            />
          )}
          {view === "time" && (
            <TimelineView
              lines={lines}
              tasks={tasks}
              today={today}
              selectedId={selected?.id ?? null}
              onSelect={setSelectedId}
              onDeleteTask={handleRequestDeleteTask}
              onEditLineBackground={setEditingLineId}
              dispatchesByTask={dispatchesByTask}
              nowMs={nowMs}
              onFocusAgent={(rec) => void handleFocusAgent(rec)}
              focusingAgentId={focusingAgentId}
            />
          )}
        </main>
        <TaskDetail
          key={selected?.id ?? "none"}
          task={selected}
          dispatchesBySubtask={dispatchesBySubtask}
          nowMs={nowMs}
          onNotice={setNotice}
          onEditLineBackground={setEditingLineId}
          onEditSubtaskDetail={(task, subtask) =>
            setEditingSubtaskRef({ taskId: task.id, subId: subtask.id })
          }
          onDeleteTask={handleRequestDeleteTask}
          onDeleteSubtask={handleRequestDeleteSubtask}
          onFocusAgent={handleFocusAgent}
          focusingAgentId={focusingAgentId}
        />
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

      {editingLine && (
        <LineBackgroundDialog
          key={editingLine.id}
          line={editingLine}
          onClose={() => setEditingLineId(null)}
          onSaved={(message) => {
            setEditingLineId(null);
            setNotice(message);
          }}
        />
      )}

      {editingSubtaskTarget && (
        <SubtaskDetailDialog
          key={`${editingSubtaskTarget.task.id}:${editingSubtaskTarget.subtask.id}`}
          task={editingSubtaskTarget.task}
          subtask={editingSubtaskTarget.subtask}
          onClose={() => setEditingSubtaskRef(null)}
          onSaved={(message) => {
            setEditingSubtaskRef(null);
            setNotice(message);
          }}
        />
      )}

      {activeDeleteTarget && (
        <ConfirmDeleteDialog
          target={activeDeleteTarget}
          activeAgentCount={deleteTargetActiveAgents}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={handleConfirmDelete}
        />
      )}
    </div>
  );
}
