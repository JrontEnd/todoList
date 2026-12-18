"use client";

import { useState } from "react";
import {
  formatAgentLabel,
  formatRelativeTime,
  getAgentStateLabel,
  isAgentActiveState,
  summarizeTaskDispatches,
  type AgentDispatchRecord,
  type AgentLiveState,
} from "@/lib/agentDispatches";
import { agentDispatchActions } from "@/lib/agentStore";

function stateToneClasses(state: AgentLiveState, outcome?: string): {
  pill: string;
  dot: string;
  ping?: string;
} {
  if (state === "working") {
    return {
      pill: "border-[#CFE0FF] bg-[#EEF3FF] text-[#1F3FB0]",
      dot: "bg-accent",
      ping: "bg-accent/55",
    };
  }
  if (state === "blocked") {
    return {
      pill: "border-[#FED7AA] bg-[#FFF7ED] text-[#B45309]",
      dot: "bg-[#D97706]",
      ping: "bg-[#F59E0B]/55",
    };
  }
  if (state === "waiting") {
    return {
      pill: "border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]",
      dot: "bg-[#64748B]",
    };
  }
  if (state === "done") {
    if (outcome === "failure") {
      return {
        pill: "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]",
        dot: "bg-[#DC2626]",
      };
    }
    if (outcome === "interruption" || outcome === "cancellation") {
      return {
        pill: "border-[#E5E7EB] bg-[#F3F4F6] text-[#4B5563]",
        dot: "bg-[#6B7280]",
      };
    }
    return {
      pill: "border-[#BBF7D0] bg-[#ECFDF3] text-[#15803D]",
      dot: "bg-[#16A34A]",
    };
  }
  return {
    pill: "border-[#E5E7EB] bg-[#F8F9FA] text-[#6B7280]",
    dot: "bg-[#9CA3AF]",
  };
}

export function AgentStateDot({
  state,
  outcome,
  size = "sm",
}: {
  state: AgentLiveState;
  outcome?: string;
  size?: "xs" | "sm";
}) {
  const tone = stateToneClasses(state, outcome);
  const dim = size === "xs" ? "size-1.5" : "size-2";
  return (
    <span className={`relative inline-flex flex-none ${dim}`} aria-hidden="true">
      {tone.ping && (
        <span
          className={`absolute inline-flex h-full w-full animate-ping rounded-full motion-reduce:animate-none ${tone.ping}`}
        />
      )}
      <span className={`relative inline-flex rounded-full ${dim} ${tone.dot}`} />
    </span>
  );
}

function buildDispatchTooltip(record: AgentDispatchRecord, nowMs?: number): string {
  const parts: string[] = [
    `${formatAgentLabel(record.agent)} · ${getAgentStateLabel(record.state, record.outcome)}`,
  ];
  if (record.subtaskTitle) {
    parts.push(`子任务：${record.subtaskTitle}`);
  }
  if (record.branch) {
    parts.push(`分支：${record.branch}`);
  } else if (record.workspaceName) {
    parts.push(`工作区：${record.workspaceName}`);
  }
  if (record.model) {
    parts.push(
      `模型：${record.model}${record.effort ? ` (${record.effort})` : ""}`,
    );
  }
  if (record.state === "working" && record.toolName) {
    parts.push(`当前工具：${record.toolName}`);
  }
  if (record.statusMessage) {
    parts.push(`动态：${record.statusMessage}`);
  }
  const rel = formatRelativeTime(record.updatedAt, nowMs);
  if (rel) {
    parts.push(`更新：${rel}`);
  }
  return parts.join("\n");
}

export function AgentStatusPill({
  record,
  compact = false,
  showAgent = true,
  nowMs,
}: {
  record: AgentDispatchRecord;
  compact?: boolean;
  showAgent?: boolean;
  nowMs?: number;
}) {
  const tone = stateToneClasses(record.state, record.outcome);
  const stateLabel = getAgentStateLabel(record.state, record.outcome);
  const agentLabel = formatAgentLabel(record.agent);
  const text = showAgent ? `${agentLabel} ${stateLabel}` : stateLabel;

  return (
    <span
      title={buildDispatchTooltip(record, nowMs)}
      className={`inline-flex max-w-full items-center gap-1.5 rounded-full border font-medium whitespace-nowrap ${tone.pill} ${
        compact ? "px-1.5 py-0.5 text-[10px] leading-tight" : "px-2 py-0.5 text-[11px] leading-tight"
      }`}
    >
      <AgentStateDot state={record.state} outcome={record.outcome} size="xs" />
      <span className="truncate">{text}</span>
    </span>
  );
}

export function TaskAgentBadge({
  dispatches,
  variant = "inline",
  nowMs,
}: {
  dispatches: AgentDispatchRecord[];
  variant?: "card" | "inline" | "compact";
  nowMs?: number;
}) {
  const summary = summarizeTaskDispatches(dispatches);
  if (!summary.primary) return null;
  const primary = summary.primary;
  const tone = stateToneClasses(primary.state, primary.outcome);
  const stateLabel = getAgentStateLabel(primary.state, primary.outcome);
  const agentLabel = formatAgentLabel(primary.agent);

  const tooltip =
    dispatches.length === 1
      ? buildDispatchTooltip(primary, nowMs)
      : [
          `关联 ${dispatches.length} 个 Agent 任务（${summary.workingCount} 执行中 / ${summary.blockedCount} 等待确认 / ${summary.doneCount} 已完成）`,
          ...dispatches.slice(0, 4).map((d) => {
            const scope = d.subtaskTitle ? `[${d.subtaskTitle}] ` : "";
            return `• ${scope}${formatAgentLabel(d.agent)} · ${getAgentStateLabel(d.state, d.outcome)}`;
          }),
        ].join("\n");

  if (variant === "compact") {
    const label =
      summary.blockedCount > 0
        ? summary.blockedCount > 1
          ? `确认×${summary.blockedCount}`
          : "待确认"
        : summary.workingCount > 0
          ? summary.workingCount > 1
            ? `运行×${summary.workingCount}`
            : "运行中"
          : summary.total > 1
            ? `${stateLabel}·${summary.total}`
            : stateLabel;
    return (
      <span
        title={tooltip}
        className={`inline-flex flex-none items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] leading-none font-medium whitespace-nowrap ${tone.pill}`}
      >
        <AgentStateDot state={primary.state} outcome={primary.outcome} size="xs" />
        <span>{label}</span>
      </span>
    );
  }

  if (variant === "inline") {
    const label =
      summary.blockedCount > 0
        ? summary.blockedCount > 1
          ? `Agent 等待确认 (${summary.blockedCount})`
          : `${agentLabel} 等待确认`
        : summary.workingCount > 0
          ? summary.workingCount > 1
            ? `Agent 执行中 (${summary.workingCount})`
            : `${agentLabel} 执行中`
          : summary.total > 1
            ? `${agentLabel} ${stateLabel} · ${summary.total}`
            : `${agentLabel} ${stateLabel}`;
    return (
      <span
        title={tooltip}
        className={`inline-flex max-w-full flex-none items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-tight font-medium whitespace-nowrap ${tone.pill}`}
      >
        <AgentStateDot state={primary.state} outcome={primary.outcome} size="xs" />
        <span className="truncate">{label}</span>
      </span>
    );
  }

  // variant === "card" (BoardView TaskCard)
  const metaRight =
    summary.total > 1
      ? summary.activeCount > 1
        ? `${summary.activeCount}/${summary.total} 活跃`
        : `${summary.total} 个 Agent`
      : primary.branch || primary.workspaceName;

  const liveLine =
    isAgentActiveState(primary.state)
      ? [
          primary.subtaskTitle ? `子任务：${primary.subtaskTitle}` : "",
          primary.toolName ? `正在 ${primary.toolName}` : "",
          primary.statusMessage ?? "",
        ]
          .filter(Boolean)
          .join(" · ")
      : primary.subtaskTitle
        ? `子任务：${primary.subtaskTitle}`
        : "";

  return (
    <span
      title={tooltip}
      className={`mt-2 flex flex-col gap-1 rounded-lg border px-2 py-1.5 text-[11px] ${tone.pill}`}
    >
      <span className="flex items-center gap-1.5">
        <AgentStateDot state={primary.state} outcome={primary.outcome} size="xs" />
        <span className="truncate font-semibold">
          {agentLabel} · {stateLabel}
        </span>
        {metaRight && (
          <span className="ml-auto flex-none truncate max-w-[110px] text-[10px] opacity-80">
            {metaRight}
          </span>
        )}
      </span>
      {liveLine && (
        <span className="truncate text-[10px] opacity-85">{liveLine}</span>
      )}
    </span>
  );
}

export function TaskAgentSection({
  dispatches,
  orcaReachable,
  nowMs,
  onNotice,
}: {
  dispatches: AgentDispatchRecord[];
  orcaReachable: boolean;
  nowMs?: number;
  onNotice?: (message: string) => void;
}) {
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [focusingId, setFocusingId] = useState<string | null>(null);
  const [dismissingId, setDismissingId] = useState<string | null>(null);

  if (dispatches.length === 0) return null;

  const summary = summarizeTaskDispatches(dispatches);
  const activeRecords = dispatches.filter(
    (d) => d.state === "blocked" || d.state === "working" || d.state === "waiting",
  );
  const finishedRecords = dispatches.filter(
    (d) => d.state === "done" || d.state === "closed",
  );
  const historyCap = activeRecords.length > 0 ? 1 : 2;
  const visibleFinished = showAllHistory
    ? finishedRecords
    : finishedRecords.slice(0, historyCap);
  const hiddenCount = Math.max(0, finishedRecords.length - visibleFinished.length);
  const visibleRecords = [...activeRecords, ...visibleFinished];

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    await agentDispatchActions.refresh(true);
    setRefreshing(false);
  };

  const handleFocus = async (record: AgentDispatchRecord) => {
    if (focusingId) return;
    setFocusingId(record.id);
    const res = await agentDispatchActions.focus(record);
    setFocusingId(null);
    if (!res.ok) {
      onNotice?.(res.error ?? "无法跳转到 Orca 会话");
    }
  };

  const handleDismiss = async (record: AgentDispatchRecord) => {
    if (dismissingId) return;
    setDismissingId(record.id);
    const res = await agentDispatchActions.dismiss(record);
    setDismissingId(null);
    if (!res.ok) {
      onNotice?.(res.error ?? "移除关联记录失败");
    }
  };

  return (
    <section
      aria-label="关联 Agent 任务状态"
      className="flex flex-col gap-2 rounded-xl border border-edge bg-panel p-3"
    >
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-ink">关联 Agent</span>
        {summary.blockedCount > 0 ? (
          <span className="rounded-full bg-[#FFF7ED] px-2 py-0.5 text-[11px] font-medium text-[#B45309]">
            {summary.blockedCount} 等待确认
          </span>
        ) : summary.workingCount > 0 ? (
          <span className="rounded-full bg-[#EEF3FF] px-2 py-0.5 text-[11px] font-medium text-accent">
            {summary.workingCount} 执行中
          </span>
        ) : (
          <span className="text-[11px] text-muted">{dispatches.length} 条记录</span>
        )}
        {!orcaReachable && (
          <span
            title="当前无法连接本地 Orca 运行时，暂显示最近同步的状态"
            className="rounded-full bg-[#FDECEC] px-1.5 py-0.5 text-[10px] font-medium text-[#B42318]"
          >
            Orca 离线
          </span>
        )}
        <button
          type="button"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
          title="立即刷新关联 Agent 状态"
          className="ml-auto rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted transition-colors hover:bg-white hover:text-ink disabled:opacity-50"
        >
          {refreshing ? "刷新中…" : "刷新"}
        </button>
      </div>

      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {visibleRecords.map((rec) => {
          const relTime = formatRelativeTime(rec.updatedAt, nowMs);
          const surfaceText = rec.surface === "chat" ? "对话" : "终端";
          const locationText = rec.branch
            ? `${rec.workspaceName} · ${rec.branch}`
            : rec.workspaceName;
          return (
            <li
              key={rec.id}
              className="flex flex-col gap-1.5 rounded-lg border border-edge-soft bg-white p-2.5"
            >
              <div className="flex items-center gap-1.5">
                <AgentStatusPill record={rec} compact nowMs={nowMs} />
                {rec.model && (
                  <span className="min-w-0 truncate text-[11px] text-muted">
                    {rec.model}
                    {rec.effort ? ` · ${rec.effort}` : ""}
                  </span>
                )}
                {relTime && (
                  <span className="ml-auto flex-none text-[10px] text-faint">
                    {relTime}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-2">
                <span className="rounded bg-edge-soft px-1.5 py-0.5 text-[10px] font-medium text-ink-2">
                  {rec.subtaskTitle ? `子任务：${rec.subtaskTitle}` : "整个任务"}
                </span>
                <span
                  title={rec.projectPath || locationText}
                  className="min-w-0 truncate text-[11px] text-muted"
                >
                  {locationText}
                </span>
                <span className="ml-auto flex-none text-[10px] text-faint">
                  {surfaceText}
                </span>
              </div>

              {(rec.toolName || rec.statusMessage) && (
                <p
                  title={rec.statusMessage || rec.toolName}
                  className="m-0 line-clamp-2 rounded-md bg-[#F8F9FB] px-2 py-1 text-[11px] leading-[1.45] text-ink-2"
                >
                  {rec.state === "working" && rec.toolName && (
                    <span className="mr-1.5 inline-block rounded bg-[#EEF3FF] px-1 py-0.2 font-mono text-[10px] text-accent">
                      {rec.toolName}
                    </span>
                  )}
                  {rec.statusMessage ?? (rec.toolName ? `正在执行 ${rec.toolName}` : "")}
                </p>
              )}

              <div className="flex items-center justify-end gap-1.5 pt-0.5">
                {rec.isLive && (
                  <button
                    type="button"
                    disabled={focusingId === rec.id}
                    onClick={() => void handleFocus(rec)}
                    className="rounded-md border border-edge bg-white px-2 py-0.5 text-[11px] font-medium text-ink-2 transition-colors hover:border-[#C4C9D2] hover:bg-panel hover:text-accent disabled:opacity-50"
                  >
                    {focusingId === rec.id ? "跳转中…" : "在 Orca 查看"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={dismissingId === rec.id}
                  onClick={() => void handleDismiss(rec)}
                  title="从此任务中移除该关联状态记录"
                  className="rounded-md px-1.5 py-0.5 text-[11px] text-faint transition-colors hover:bg-[#FDECEC] hover:text-[#B42318] disabled:opacity-50"
                >
                  移除
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setShowAllHistory(true)}
          className="self-center rounded-md px-2 py-0.5 text-[11px] font-medium text-muted hover:bg-white hover:text-ink"
        >
          展开其余 {hiddenCount} 条历史记录
        </button>
      )}
      {showAllHistory && finishedRecords.length > historyCap && (
        <button
          type="button"
          onClick={() => setShowAllHistory(false)}
          className="self-center rounded-md px-2 py-0.5 text-[11px] font-medium text-muted hover:bg-white hover:text-ink"
        >
          收起历史记录
        </button>
      )}
    </section>
  );
}
