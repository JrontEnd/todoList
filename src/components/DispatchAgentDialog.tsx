"use client";

import { useEffect, useState } from "react";
import type { AgentDispatchRecord } from "@/lib/agentDispatches";
import type { TaskModel } from "@/lib/derive";
import { plannerActions } from "@/lib/store";
import type { Subtask } from "@/lib/types";

type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";
type LaunchSurface = "chat" | "terminal";
type BranchMode = "new" | "existing";

interface ModelFamilyOption {
  id: string;
  label: string;
  efforts: EffortLevel[];
  defaultEffort?: EffortLevel;
  effortModelIds?: Partial<Record<EffortLevel, string>>;
}

interface BranchOption {
  branch: string;
  worktreeId?: string;
  worktreeName?: string;
  worktreePath?: string;
  isCurrentHead?: boolean;
  isActive?: boolean;
  hasWorktree: boolean;
}

interface ProjectOption {
  id: string;
  name: string;
  path: string;
  kind: "git" | "folder";
  isGit: boolean;
  isActive: boolean;
  branches: BranchOption[];
}

interface AgentOption {
  id: string;
  name: string;
  installed: boolean;
  isDefault: boolean;
  supportsModelSelection: boolean;
}

interface StoredPrefEntry {
  projectPath?: string;
  branch?: string;
  branchMode?: BranchMode;
  agent?: string;
  effort?: "" | EffortLevel;
  model?: string;
}

interface StoredPrefs extends StoredPrefEntry {
  byLine?: Record<string, StoredPrefEntry>;
}

interface Props {
  task: TaskModel;
  subtask?: Subtask;
  onClose: () => void;
  onDispatched: (summary: string, dispatch?: AgentDispatchRecord) => void;
}

const PREFS_KEY = "todolist.dispatchPrefs.v1";

const EFFORT_LABEL: Record<EffortLevel, string> = {
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最大",
};

const FALLBACK_AGENTS: AgentOption[] = [
  { id: "codex", name: "Codex", installed: true, isDefault: true, supportsModelSelection: true },
  { id: "claude", name: "Claude", installed: true, isDefault: false, supportsModelSelection: true },
  {
    id: "claude-agent-teams",
    name: "Claude Teams",
    installed: true,
    isDefault: false,
    supportsModelSelection: true,
  },
  {
    id: "antigravity",
    name: "Antigravity",
    installed: true,
    isDefault: false,
    supportsModelSelection: true,
  },
];

const FALLBACK_CATALOG: Record<string, ModelFamilyOption[]> = {
  codex: [
    { id: "gpt-6.1-sol", label: "GPT-6.1-Sol", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
    { id: "gpt-5.4", label: "GPT-5.4", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
  ],
  claude: [
    { id: "sonnet", label: "Claude Sonnet", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
    { id: "opus", label: "Claude Opus", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
  ],
  "claude-agent-teams": [
    { id: "sonnet", label: "Claude Sonnet", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
    { id: "opus", label: "Claude Opus", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
  ],
  antigravity: [
    {
      id: "gemini-4-neon",
      label: "Gemini 4 Neon",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "high",
      effortModelIds: {
        low: "gemini-4-neon-low",
        medium: "gemini-4-neon-medium",
        high: "gemini-4-neon-high",
        xhigh: "gemini-4-neon-xhigh",
      },
    },
    {
      id: "gemini-4-carbon",
      label: "Gemini 4 Carbon",
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
      effortModelIds: {
        low: "gemini-4-carbon-low",
        medium: "gemini-4-carbon-medium",
        high: "gemini-4-carbon-high",
      },
    },
  ],
};

function shortenDisplayPath(raw: string): string {
  return raw.replace(/^\/home\/[^/]+/, "~");
}

function readStoredPrefs(): StoredPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as StoredPrefs;
  } catch {
    return {};
  }
}

function saveStoredPrefs(lineId: string, entry: StoredPrefEntry) {
  try {
    const prev = readStoredPrefs();
    const next: StoredPrefs = {
      ...prev,
      ...entry,
      byLine: { ...(prev.byLine ?? {}), [lineId]: entry },
    };
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // Ignore localStorage quota errors.
  }
}

function pickDefaultBranch(
  branches: BranchOption[],
  preferred?: string,
  mode: BranchMode = "existing",
): string {
  if (branches.length === 0) return "";
  if (preferred && branches.some((b) => b.branch === preferred)) return preferred;
  if (mode === "new") {
    const mainLike = branches.find((b) => b.branch === "main" || b.branch === "master");
    if (mainLike) return mainLike.branch;
    const current = branches.find((b) => b.isCurrentHead);
    if (current) return current.branch;
    const active = branches.find((b) => b.isActive);
    if (active) return active.branch;
    return branches[0].branch;
  }
  const active = branches.find((b) => b.isActive);
  if (active) return active.branch;
  const current = branches.find((b) => b.isCurrentHead);
  if (current) return current.branch;
  return branches[0].branch;
}

function resolveFamilySelection(
  families: ModelFamilyOption[],
  rawModel?: string,
  rawEffort?: "" | EffortLevel,
): { modelId: string; effort: "" | EffortLevel } {
  if (families.length === 0) return { modelId: rawModel?.trim() || "", effort: "" };

  const matched =
    families.find(
      (f) =>
        f.id === rawModel ||
        Object.values(f.effortModelIds ?? {}).includes(rawModel ?? ""),
    ) ?? families[0];

  if (matched.efforts.length === 0) {
    return { modelId: matched.id, effort: "" };
  }

  // If rawModel was an Antigravity variant like gemini-4-neon-xhigh, infer effort from it.
  let inferredEffort: EffortLevel | undefined;
  if (rawModel && matched.effortModelIds) {
    for (const [eff, variantId] of Object.entries(matched.effortModelIds)) {
      if (variantId === rawModel) {
        inferredEffort = eff as EffortLevel;
        break;
      }
    }
  }

  const candidate = rawEffort || inferredEffort || matched.defaultEffort || matched.efforts[0];
  const validEffort = matched.efforts.includes(candidate as EffortLevel)
    ? (candidate as EffortLevel)
    : matched.defaultEffort && matched.efforts.includes(matched.defaultEffort)
      ? matched.defaultEffort
      : matched.efforts[matched.efforts.length - 1];

  return { modelId: matched.id, effort: validEffort };
}

function AgentIcon({ id }: { id: string }) {
  if (id === "antigravity") {
    return (
      <svg viewBox="0 0 20 20" className="size-4 flex-none" fill="none">
        <defs>
          <linearGradient id="agy-g" x1="2" y1="17" x2="18" y2="4" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#2563EB" />
            <stop offset="48%" stopColor="#16A34A" />
            <stop offset="78%" stopColor="#EAB308" />
            <stop offset="100%" stopColor="#EF4444" />
          </linearGradient>
        </defs>
        <path
          d="M4.2 16.5C6.2 10.6 8.3 3.5 10 3.5C11.7 3.5 13.8 10.6 15.8 16.5C13.7 14.3 12.1 13.1 10 13.1C7.9 13.1 6.3 14.3 4.2 16.5Z"
          stroke="url(#agy-g)"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (id === "claude" || id === "claude-agent-teams") {
    return (
      <svg viewBox="0 0 20 20" className="size-4 flex-none text-[#D97757]" fill="none">
        <path
          d="M10 2.6V17.4M2.6 10H17.4M4.8 4.8L15.2 15.2M15.2 4.8L4.8 15.2"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        {id === "claude-agent-teams" && (
          <circle cx="15.5" cy="15.5" r="2.2" fill="currentColor" />
        )}
      </svg>
    );
  }
  if (id === "codex") {
    return (
      <svg viewBox="0 0 20 20" className="size-4 flex-none text-[#111318]" fill="none">
        <circle cx="10" cy="10" r="6.5" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M7.3 7.5L12.7 12.5M12.7 7.5L7.3 12.5M10 3.8V16.2"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 20 20" className="size-4 flex-none text-[#3B82F6]" fill="currentColor">
      <path d="M10 2.2L12.1 7.9L17.8 10L12.1 12.1L10 17.8L7.9 12.1L2.2 10L7.9 7.9L10 2.2Z" />
    </svg>
  );
}

function shortAgentTabLabel(a: AgentOption): string {
  if (a.id === "claude-agent-teams") return "Teams";
  return a.name;
}

export function DispatchAgentDialog({ task, subtask, onClose, onDispatched }: Props) {
  const [initialPrefs] = useState<StoredPrefs>(() => readStoredPrefs());
  const linePref = initialPrefs.byLine?.[task.lineId];

  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [agents, setAgents] = useState<AgentOption[]>(FALLBACK_AGENTS);
  const [modelCatalog, setModelCatalog] =
    useState<Record<string, ModelFamilyOption[]>>(FALLBACK_CATALOG);

  const [projectPath, setProjectPath] = useState<string>(
    linePref?.projectPath ?? initialPrefs.projectPath ?? "",
  );
  const initialBranchMode: BranchMode =
    linePref?.branchMode ?? initialPrefs.branchMode ?? "new";
  const [branchMode, setBranchMode] = useState<BranchMode>(initialBranchMode);
  const [branch, setBranch] = useState<string>(
    linePref?.branch ?? initialPrefs.branch ?? "",
  );
  const [newBranch, setNewBranch] = useState<string>("");
  const [customBranches, setCustomBranches] = useState<{
    path: string;
    isGit: boolean;
    branches: BranchOption[];
  } | null>(null);
  const [loadingBranchesFor, setLoadingBranchesFor] = useState<string | null>(null);

  const initAgent = linePref?.agent ?? initialPrefs.agent ?? "antigravity";
  const initResolved = resolveFamilySelection(
    FALLBACK_CATALOG[initAgent] ?? [],
    linePref?.model ?? initialPrefs.model,
    linePref?.effort ?? initialPrefs.effort,
  );
  const [agent, setAgent] = useState<string>(initAgent);
  const [modelId, setModelId] = useState<string>(initResolved.modelId);
  const [effort, setEffort] = useState<"" | EffortLevel>(initResolved.effort);
  const [extraPrompt, setExtraPrompt] = useState("");
  const [editingBg, setEditingBg] = useState(false);
  const [bgDraft, setBgDraft] = useState(task.lineBackground);
  const [savingBg, setSavingBg] = useState(false);
  const [editingSubDetail, setEditingSubDetail] = useState(false);
  const [subDetailDraft, setSubDetailDraft] = useState(subtask?.detail ?? "");
  const [savingSubDetail, setSavingSubDetail] = useState(false);

  // Popover toggles
  const [openMenu, setOpenMenu] = useState<"none" | "project" | "branch">("none");
  const [customPathOpen, setCustomPathOpen] = useState(false);
  const [agentPickerOpen, setAgentPickerOpen] = useState(true);
  const [modelSearch, setModelSearch] = useState("");

  const [submittingSurface, setSubmittingSurface] = useState<LaunchSurface | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetch("/api/orca/meta", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          meta: {
            projects?: ProjectOption[];
            agents?: AgentOption[];
            modelCatalog?: Record<string, ModelFamilyOption[]>;
          } | null,
        ) => {
          if (!alive || !meta) return;
          const projList = meta.projects ?? [];
          const agList =
            meta.agents && meta.agents.length > 0 ? meta.agents : FALLBACK_AGENTS;
          const catalog = meta.modelCatalog ?? FALLBACK_CATALOG;

          setProjects(projList);
          setAgents(agList);
          setModelCatalog(catalog);

          setProjectPath((prevPath) => {
            const trimmed = prevPath.trim();
            if (trimmed) {
              const matched = projList.find((p) => p.path === trimmed);
              if (matched) {
                const mode: BranchMode =
                  matched.kind === "git" ? initialBranchMode : "existing";
                setBranch((prevB) => pickDefaultBranch(matched.branches, prevB, mode));
              }
              return prevPath;
            }
            const activeProj = projList.find((p) => p.isActive) ?? projList[0];
            if (activeProj) {
              const mode: BranchMode =
                activeProj.kind === "git" ? initialBranchMode : "existing";
              setBranch((prevB) => pickDefaultBranch(activeProj.branches, prevB, mode));
              return activeProj.path;
            }
            return prevPath;
          });

          const chosenAgent =
            linePref?.agent ??
            initialPrefs.agent ??
            agList.find((a) => a.installed && a.isDefault)?.id ??
            agList[0]?.id ??
            "antigravity";
          setAgent(chosenAgent);
          const resolved = resolveFamilySelection(
            catalog[chosenAgent] ?? [],
            linePref?.model ?? initialPrefs.model,
            linePref?.effort ?? initialPrefs.effort,
          );
          setModelId(resolved.modelId);
          setEffort(resolved.effort);
        },
      )
      .catch(() => {});

    return () => {
      alive = false;
    };
  }, [
    initialBranchMode,
    initialPrefs.agent,
    initialPrefs.effort,
    initialPrefs.model,
    linePref?.agent,
    linePref?.effort,
    linePref?.model,
  ]);

  const trimmedPath = projectPath.trim();
  const matchedProject = projects.find((p) => p.path === trimmedPath) ?? null;

  useEffect(() => {
    if (!trimmedPath || matchedProject) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      setLoadingBranchesFor(trimmedPath);
      void fetch(`/api/orca/branches?path=${encodeURIComponent(trimmedPath)}`, {
        cache: "no-store",
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { isGit?: boolean; branches?: BranchOption[] } | null) => {
          if (!alive || !data) return;
          const list = data.branches ?? [];
          setCustomBranches({
            path: trimmedPath,
            isGit: data.isGit === true,
            branches: list,
          });
          setBranch((prev) =>
            pickDefaultBranch(list, prev, data.isGit === true ? branchMode : "existing"),
          );
        })
        .catch(() => {})
        .finally(() => {
          if (alive) setLoadingBranchesFor(null);
        });
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [trimmedPath, matchedProject, branchMode]);

  const loadingBranches = !matchedProject && loadingBranchesFor === trimmedPath;
  const activeIsGit = matchedProject
    ? matchedProject.isGit
    : customBranches?.path === trimmedPath
      ? customBranches.isGit
      : false;
  const activeBranches: BranchOption[] = matchedProject
    ? matchedProject.branches
    : customBranches?.path === trimmedPath
      ? customBranches.branches
      : [];
  const canCreateNewBranch = matchedProject
    ? matchedProject.kind === "git"
    : activeIsGit;
  const effectiveBranchMode: BranchMode = canCreateNewBranch ? branchMode : "existing";

  const activeAgentObj =
    agents.find((a) => a.id === agent) ?? {
      id: agent,
      name: agent,
      installed: false,
      isDefault: false,
      supportsModelSelection: agent !== "gemini",
    };

  const families = modelCatalog[agent] ?? [];
  const activeFamily = families.find((f) => f.id === modelId) ?? null;
  const searchLower = modelSearch.trim().toLowerCase();
  const filteredFamilies = searchLower
    ? families.filter(
        (f) =>
          f.label.toLowerCase().includes(searchLower) ||
          f.id.toLowerCase().includes(searchLower),
      )
    : families;

  const canUseCustomModelFromSearch =
    activeAgentObj.supportsModelSelection &&
    agent !== "antigravity" &&
    modelSearch.trim().length > 0 &&
    !families.some(
      (f) =>
        f.id.toLowerCase() === searchLower || f.label.toLowerCase() === searchLower,
    );

  // Valid effort buttons for the currently selected model (zero `max` on Gemini/Antigravity/Codex).
  const availableEfforts: EffortLevel[] = activeFamily
    ? activeFamily.efforts
    : activeAgentObj.supportsModelSelection && modelId
      ? agent.startsWith("claude")
        ? ["low", "medium", "high", "xhigh", "max"]
        : ["low", "medium", "high", "xhigh"]
      : [];

  const handleSelectAgent = (nextAgentId: string) => {
    setAgent(nextAgentId);
    setModelSearch("");
    const resolved = resolveFamilySelection(modelCatalog[nextAgentId] ?? []);
    setModelId(resolved.modelId);
    setEffort(resolved.effort);
  };

  const handleSelectFamily = (fam: ModelFamilyOption) => {
    setModelId(fam.id);
    if (fam.efforts.length === 0) {
      setEffort("");
    } else if (!effort || !fam.efforts.includes(effort)) {
      setEffort(fam.defaultEffort ?? fam.efforts[fam.efforts.length - 1]);
    }
  };

  const handleSaveBackground = async (): Promise<boolean> => {
    if (savingBg) return false;
    const trimmedNext = bgDraft.trim();
    const trimmedCurrent = task.lineBackground.trim();
    if (trimmedNext === trimmedCurrent) {
      setEditingBg(false);
      return true;
    }
    setSavingBg(true);
    setError(null);
    const res = await plannerActions.setLineBackground(task.lineId, bgDraft);
    setSavingBg(false);
    if (!res.ok) {
      setError(res.error ?? "保存项目背景失败");
      return false;
    }
    setEditingBg(false);
    return true;
  };

  const handleSaveSubDetail = async (): Promise<boolean> => {
    if (!subtask || savingSubDetail) return false;
    const trimmedNext = subDetailDraft.trim();
    const trimmedCurrent = (subtask.detail ?? "").trim();
    if (trimmedNext === trimmedCurrent) {
      setEditingSubDetail(false);
      return true;
    }
    setSavingSubDetail(true);
    setError(null);
    const res = await plannerActions.setSubtaskDetail(
      task.id,
      subtask.id,
      subDetailDraft,
    );
    setSavingSubDetail(false);
    if (!res.ok) {
      setError(res.error ?? "保存子任务详情失败");
      return false;
    }
    setEditingSubDetail(false);
    return true;
  };

  const handleDispatch = async (surface: LaunchSurface) => {
    if (submittingSurface || savingBg || savingSubDetail) return;
    if (!trimmedPath) {
      setError("请选择项目或输入项目地址");
      return;
    }

    setSubmittingSurface(surface);
    setError(null);
    try {
      if (editingBg && bgDraft.trim() !== task.lineBackground.trim()) {
        const bgRes = await plannerActions.setLineBackground(task.lineId, bgDraft);
        if (!bgRes.ok) {
          throw new Error(bgRes.error ?? "保存项目背景失败，已取消派发");
        }
        setEditingBg(false);
      }
      if (
        subtask &&
        editingSubDetail &&
        subDetailDraft.trim() !== (subtask.detail ?? "").trim()
      ) {
        const detailRes = await plannerActions.setSubtaskDetail(
          task.id,
          subtask.id,
          subDetailDraft,
        );
        if (!detailRes.ok) {
          throw new Error(detailRes.error ?? "保存子任务详情失败，已取消派发");
        }
        setEditingSubDetail(false);
      }
      const resolvedBranch = activeBranches.some((b) => b.branch === branch.trim())
        ? branch.trim()
        : (activeBranches[0]?.branch ?? branch.trim());
      const chosenBranch = activeIsGit ? resolvedBranch : "";
      const trimmedNewBranch =
        effectiveBranchMode === "new" ? newBranch.trim() : "";
      const effectiveEffort =
        availableEfforts.length > 0 && effort && availableEfforts.includes(effort)
          ? effort
          : "";

      const res = await fetch("/api/orca/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskId: task.id,
          ...(subtask ? { subId: subtask.id } : {}),
          projectPath: trimmedPath,
          ...(chosenBranch ? { branch: chosenBranch } : {}),
          ...(canCreateNewBranch ? { branchMode: effectiveBranchMode } : {}),
          ...(trimmedNewBranch ? { newBranch: trimmedNewBranch } : {}),
          agent,
          ...(activeAgentObj.supportsModelSelection && modelId.trim()
            ? { model: modelId.trim() }
            : {}),
          ...(effectiveEffort ? { effort: effectiveEffort } : {}),
          surface,
          ...(extraPrompt.trim() ? { extraPrompt: extraPrompt.trim() } : {}),
          focus: true,
        }),
      });
      const payload = (await res.json().catch(() => null)) as
        | {
            projectPath?: string;
            branch?: string | null;
            createdBranch?: boolean;
            agent?: string;
            effort?: EffortLevel | null;
            model?: string | null;
            note?: string | null;
            dispatch?: AgentDispatchRecord;
            error?: string;
          }
        | null;
      if (!res.ok) {
        throw new Error(payload?.error || `派发失败 (${res.status})`);
      }

      saveStoredPrefs(task.lineId, {
        projectPath: trimmedPath,
        branch: chosenBranch || undefined,
        ...(canCreateNewBranch ? { branchMode: effectiveBranchMode } : {}),
        agent,
        effort: effectiveEffort,
        model: activeAgentObj.supportsModelSelection ? modelId.trim() : "",
      });

      const subject = subtask
        ? `子任务「${subtask.title}」`
        : `任务「${task.title}」`;
      const modelTag = payload?.model ? ` · ${payload.model}` : "";
      const effortTag = payload?.effort ? ` · ${EFFORT_LABEL[payload.effort]}` : "";
      const branchTag = payload?.branch
        ? payload.createdBranch
          ? ` [新建分支 ${payload.branch}]`
          : ` [${payload.branch}]`
        : "";
      const noteTag = payload?.note ? ` ${payload.note}` : "";
      onDispatched(
        `已派发${subject} → ${activeAgentObj.name}${modelTag}${effortTag}（${shortenDisplayPath(payload?.projectPath ?? trimmedPath)}${branchTag}）${noteTag}`,
        payload?.dispatch,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "派发 Agent 失败");
    } finally {
      setSubmittingSurface(null);
    }
  };

  const projectDisplayLabel = matchedProject
    ? matchedProject.name
    : trimmedPath
      ? trimmedPath.split("/").filter(Boolean).pop() || trimmedPath
      : "选择项目…";

  const summaryModelLabel = activeFamily?.label || (modelId ? modelId : "");
  const summaryEffortLabel =
    availableEfforts.length > 0 && effort && availableEfforts.includes(effort)
      ? EFFORT_LABEL[effort]
      : "";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(15,23,42,.32)] p-4 backdrop-blur-[1px]"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !submittingSurface && !savingBg && !savingSubDetail) {
          if (openMenu !== "none") {
            setOpenMenu("none");
          } else if (editingSubDetail) {
            setSubDetailDraft(subtask?.detail ?? "");
            setEditingSubDetail(false);
          } else if (editingBg) {
            setBgDraft(task.lineBackground);
            setEditingBg(false);
          } else {
            onClose();
          }
        } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          void handleDispatch("terminal");
        }
      }}
      onClick={(e) => {
        if (
          e.target === e.currentTarget &&
          !submittingSurface &&
          !savingBg &&
          !savingSubDetail
        ) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dispatch-agent-title"
        className="max-h-[92vh] w-full max-w-[496px] overflow-y-auto rounded-2xl border border-[#E5E7EB] bg-white p-5 shadow-[0_24px_64px_rgba(15,23,42,.2)]"
        onClick={() => {
          if (openMenu !== "none") setOpenMenu("none");
        }}
      >
        {/* Header */}
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="dispatch-agent-title"
              className="m-0 text-[17px] font-bold tracking-[-0.01em] text-[#111318]"
            >
              派发 Agent
            </h2>
            <p className="mt-0.5 mb-0 truncate text-xs text-[#6B7280]">
              {subtask
                ? `子任务 · ${subtask.title}（${task.title}）`
                : `${task.lineName} · ${task.title}`}
            </p>
          </div>
          <button
            type="button"
            disabled={!!submittingSurface || savingBg || savingSubDetail}
            onClick={onClose}
            aria-label="关闭"
            className="flex size-7 flex-none items-center justify-center rounded-lg text-base text-[#6B7280] transition-colors hover:bg-[#F3F4F6] hover:text-[#111318]"
          >
            ×
          </button>
        </div>

        <div className="flex flex-col gap-3.5">
          {/* Row 1: Project & Branch */}
          <div className="grid grid-cols-2 gap-3">
            {/* Project Picker */}
            <div className="relative flex flex-col gap-1.5">
              <div className="flex h-5 items-center justify-between">
                <span className="text-xs font-medium text-[#6B7280]">项目</span>
                <button
                  type="button"
                  title={customPathOpen ? "收起手动路径输入" : "手动输入项目路径"}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenMenu("none");
                    setCustomPathOpen((v) => !v);
                  }}
                  className={`flex size-5 items-center justify-center rounded text-[#6B7280] transition-colors hover:bg-[#F3F4F6] hover:text-[#111318] ${
                    customPathOpen ? "bg-[#F3F4F6] text-[#111318]" : ""
                  }`}
                >
                  <svg viewBox="0 0 16 16" className="size-3.5" fill="none">
                    <path
                      d="M2 4.2C2 3.54 2.54 3 3.2 3H6.2L7.5 4.4H12.8C13.46 4.4 14 4.94 14 5.6V11.8C14 12.46 13.46 13 12.8 13H3.2C2.54 13 2 12.46 2 11.8V4.2Z"
                      stroke="currentColor"
                      strokeWidth="1.3"
                    />
                    <path d="M8 7V10.5M6.25 8.75H9.75" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
              <button
                type="button"
                disabled={!!submittingSurface}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenMenu((m) => (m === "project" ? "none" : "project"));
                }}
                className="flex h-10 w-full items-center gap-2 rounded-xl border border-[#E5E7EB] bg-white px-3 text-left text-[13px] font-medium text-[#111318] transition-colors hover:border-[#D1D5DB]"
              >
                <span className="size-2 flex-none rounded-[2px] bg-[#6B7280]" />
                <span className="min-w-0 flex-1 truncate">{projectDisplayLabel}</span>
                <svg viewBox="0 0 16 16" className="size-3.5 flex-none text-[#6B7280]" fill="none">
                  <path d="M4.5 6.5L8 10L11.5 6.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>

              {openMenu === "project" && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute top-full left-0 z-30 mt-1.5 w-[270px] overflow-hidden rounded-xl border border-[#E5E7EB] bg-white p-1 shadow-[0_12px_32px_rgba(15,23,42,.14)]"
                >
                  <div className="max-h-56 overflow-y-auto">
                    {projects.map((p) => {
                      const active = trimmedPath === p.path;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setProjectPath(p.path);
                            setBranch(
                              pickDefaultBranch(
                                p.branches,
                                undefined,
                                p.kind === "git" ? branchMode : "existing",
                              ),
                            );
                            setNewBranch("");
                            setCustomPathOpen(false);
                            setOpenMenu("none");
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                            active ? "bg-[#EFEFF1]" : "hover:bg-[#F7F8FA]"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-medium text-[#111318]">
                              {p.name}
                            </div>
                            <div className="truncate text-[11px] text-[#6B7280]">
                              {shortenDisplayPath(p.path)}
                            </div>
                          </div>
                          {active && (
                            <span className="flex-none text-xs text-[#111318]">✓</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-1 border-t border-[#EFEFF2] pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setCustomPathOpen(true);
                        setOpenMenu("none");
                      }}
                      className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#4B5563] hover:bg-[#F7F8FA] hover:text-[#111318]"
                    >
                      <span>+</span> 手动输入自定义项目路径…
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Branch Picker */}
            <div className="relative flex flex-col gap-1.5">
              <div className="flex h-5 items-center justify-between gap-1.5">
                <span className="text-xs font-medium text-[#6B7280]">
                  {effectiveBranchMode === "new" ? "基于分支" : "分支"}
                </span>
                {canCreateNewBranch && (
                  <div
                    role="group"
                    aria-label="分支模式"
                    className="inline-flex items-center rounded-md bg-[#F3F4F6] p-0.5 text-[11px]"
                  >
                    <button
                      type="button"
                      disabled={!!submittingSurface}
                      onClick={(e) => {
                        e.stopPropagation();
                        setBranchMode("new");
                      }}
                      className={`rounded px-1.5 py-0.5 leading-none transition-colors ${
                        branchMode === "new"
                          ? "bg-white font-medium text-[#111318] shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                          : "text-[#6B7280] hover:text-[#111318]"
                      }`}
                    >
                      新建分支
                    </button>
                    <button
                      type="button"
                      disabled={!!submittingSurface}
                      onClick={(e) => {
                        e.stopPropagation();
                        setBranchMode("existing");
                      }}
                      className={`rounded px-1.5 py-0.5 leading-none transition-colors ${
                        branchMode === "existing"
                          ? "bg-white font-medium text-[#111318] shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                          : "text-[#6B7280] hover:text-[#111318]"
                      }`}
                    >
                      已有工作区
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                disabled={!!submittingSurface || !activeIsGit || activeBranches.length === 0}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenMenu((m) => (m === "branch" ? "none" : "branch"));
                }}
                className="flex h-10 w-full items-center gap-2 rounded-xl border border-[#E5E7EB] bg-white px-3 text-left text-[13px] font-medium text-[#111318] transition-colors hover:border-[#D1D5DB] disabled:bg-[#FAFAFB] disabled:text-[#9CA3AF]"
              >
                <svg viewBox="0 0 16 16" className="size-3.5 flex-none text-[#6B7280]" fill="none">
                  <circle cx="4.5" cy="3.8" r="1.5" stroke="currentColor" strokeWidth="1.3" />
                  <circle cx="4.5" cy="12.2" r="1.5" stroke="currentColor" strokeWidth="1.3" />
                  <circle cx="11.5" cy="6.2" r="1.5" stroke="currentColor" strokeWidth="1.3" />
                  <path d="M4.5 5.3V10.7M11.5 7.7C11.5 9.6 9.6 10.5 6 10.7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                </svg>
                <span className="min-w-0 flex-1 truncate">
                  {loadingBranches
                    ? "读取分支…"
                    : activeIsGit && activeBranches.length > 0
                      ? branch || activeBranches[0].branch
                      : "非 Git 仓库"}
                </span>
                {activeIsGit && activeBranches.length > 0 && (
                  <svg viewBox="0 0 16 16" className="size-3.5 flex-none text-[#6B7280]" fill="none">
                    <path d="M4.5 6.5L8 10L11.5 6.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </button>

              {openMenu === "branch" && activeIsGit && activeBranches.length > 0 && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute top-full right-0 z-30 mt-1.5 w-[260px] overflow-hidden rounded-xl border border-[#E5E7EB] bg-white p-1 shadow-[0_12px_32px_rgba(15,23,42,.14)]"
                >
                  <div className="max-h-56 overflow-y-auto">
                    {activeBranches.map((b) => {
                      const selected = b.branch === branch;
                      return (
                        <button
                          key={b.branch}
                          type="button"
                          onClick={() => {
                            setBranch(b.branch);
                            setOpenMenu("none");
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                            selected ? "bg-[#EFEFF1]" : "hover:bg-[#F7F8FA]"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-medium text-[#111318]">
                              {b.branch}
                            </div>
                          </div>
                          <div className="flex flex-none items-center gap-1.5">
                            {effectiveBranchMode === "new" ? (
                              b.isCurrentHead ? (
                                <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[10px] text-[#6B7280]">
                                  默认
                                </span>
                              ) : b.hasWorktree ? (
                                <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[10px] text-[#6B7280]">
                                  工作区
                                </span>
                              ) : null
                            ) : b.hasWorktree ? (
                              <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[10px] text-[#6B7280]">
                                工作区
                              </span>
                            ) : (
                              canCreateNewBranch && (
                                <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[10px] text-[#6B7280]">
                                  新建
                                </span>
                              )
                            )}
                            {selected && (
                              <span className="text-xs text-[#111318]">✓</span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  {canCreateNewBranch && effectiveBranchMode === "existing" && (
                    <div className="mt-1 border-t border-[#EFEFF2] pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setBranchMode("new");
                          setOpenMenu("none");
                        }}
                        className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#4B5563] hover:bg-[#F7F8FA] hover:text-[#111318]"
                      >
                        <span>+</span> 基于所选分支创建新分支…
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* New Branch Name Input (when creating a new isolated branch/worktree) */}
          {canCreateNewBranch && effectiveBranchMode === "new" && (
            <div className="flex flex-col gap-1">
              <div className="flex h-9 items-center gap-2 rounded-xl border border-[#E5E7EB] bg-[#FAFAFB] px-3 focus-within:border-[#9CA3AF] focus-within:bg-white">
                <span className="flex-none text-[11px] font-medium text-[#6B7280]">
                  新分支名
                </span>
                <input
                  disabled={!!submittingSurface}
                  value={newBranch}
                  onChange={(e) => setNewBranch(e.target.value)}
                  placeholder="留空自动生成（如 JrontEnd/task-xxxx），或填 feat/xxx"
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-[#111318] placeholder:text-[#9CA3AF] focus:outline-none"
                />
                {newBranch && (
                  <button
                    type="button"
                    aria-label="清空新分支名"
                    onClick={() => setNewBranch("")}
                    className="text-xs text-[#9CA3AF] hover:text-[#111318]"
                  >
                    ×
                  </button>
                )}
              </div>
              <p className="m-0 px-1 text-[11px] text-[#6B7280]">
                将基于「{branch || activeBranches[0]?.branch || "默认分支"}」创建隔离 worktree 与新分支
                {newBranch.trim() ? `（${newBranch.trim()}）` : "（由 Orca 自动命名）"}
              </p>
            </div>
          )}

          {activeIsGit && !canCreateNewBranch && (
            <p className="m-0 px-1 text-[11px] text-[#6B7280]">
              该项目在 Orca 中以普通文件夹（folder）方式导入，派发将直接在当前目录启动；如需创建 Git 新分支请以 Git 仓库导入。
            </p>
          )}

          {/* Optional Custom Path Input (revealed when clicking folder+ or custom path) */}
          {(customPathOpen || (!matchedProject && trimmedPath.length > 0)) && (
            <div className="flex items-center gap-2 rounded-xl border border-[#E5E7EB] bg-[#FAFAFB] px-3 py-1.5">
              <input
                autoFocus={customPathOpen}
                disabled={!!submittingSurface}
                value={projectPath}
                onChange={(e) => {
                  const next = e.target.value;
                  setProjectPath(next);
                  const found = projects.find((p) => p.path === next.trim());
                  if (found) {
                    setBranch(
                      pickDefaultBranch(
                        found.branches,
                        undefined,
                        found.kind === "git" ? branchMode : "existing",
                      ),
                    );
                  }
                }}
                placeholder="/home/xiangyu/Code/your-project（支持 ~/，未收录目录自动加入 Orca）"
                className="h-7 min-w-0 flex-1 bg-transparent text-[13px] text-[#111318] placeholder:text-[#9CA3AF] focus:outline-none"
              />
              {customPathOpen && (
                <button
                  type="button"
                  onClick={() => setCustomPathOpen(false)}
                  className="text-xs text-[#6B7280] hover:text-[#111318]"
                >
                  完成
                </button>
              )}
            </div>
          )}

          {/* Row 2: Workline Project Background (auto-attached to prompt) */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-xs font-medium text-[#6B7280]">
                  项目背景（{task.lineName}）
                </span>
                {task.lineBackground && !editingBg && (
                  <span className="flex-none rounded bg-[#EEF3FF] px-1.5 py-0.5 text-[10px] font-medium text-accent">
                    自动传入
                  </span>
                )}
              </div>
              {!editingBg && (
                <button
                  type="button"
                  disabled={!!submittingSurface}
                  onClick={() => {
                    setBgDraft(task.lineBackground);
                    setEditingBg(true);
                  }}
                  className="flex-none rounded px-1.5 py-0.5 text-[11px] font-medium text-[#4B5563] transition-colors hover:bg-[#F3F4F6] hover:text-[#111318]"
                >
                  {task.lineBackground ? "编辑" : "+ 添加"}
                </button>
              )}
            </div>
            {editingBg ? (
              <div className="flex flex-col gap-2 rounded-xl border border-[#D1D5DB] bg-[#FAFAFB] p-2.5">
                <textarea
                  autoFocus
                  rows={3}
                  disabled={!!submittingSurface || savingBg}
                  value={bgDraft}
                  onChange={(e) => setBgDraft(e.target.value)}
                  placeholder="填写该工作线的项目背景、技术栈或约束，保存后将在派发 Agent 时自动传入…"
                  className="w-full resize-y rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1.5 text-xs leading-relaxed text-[#111318] placeholder:text-[#9CA3AF] focus:border-[#9CA3AF] focus:outline-none"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    disabled={savingBg}
                    onClick={() => {
                      setBgDraft(task.lineBackground);
                      setEditingBg(false);
                    }}
                    className="rounded-md px-2 py-1 text-xs text-[#6B7280] hover:bg-[#EFEFF2] hover:text-[#111318]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={savingBg || !!submittingSurface}
                    onClick={() => void handleSaveBackground()}
                    className="rounded-md bg-[#111318] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#232730] disabled:opacity-50"
                  >
                    {savingBg ? "保存中…" : "保存背景"}
                  </button>
                </div>
              </div>
            ) : task.lineBackground ? (
              <div
                title={task.lineBackground}
                className="rounded-xl border border-[#E5E7EB] bg-[#FAFAFB] px-3 py-2 text-xs leading-relaxed text-[#374151]"
              >
                <p className="m-0 line-clamp-2 whitespace-pre-line">{task.lineBackground}</p>
              </div>
            ) : (
              <p className="m-0 rounded-xl border border-dashed border-[#E5E7EB] bg-[#FAFAFB] px-3 py-2 text-xs text-[#9CA3AF]">
                尚未设置工作线项目背景，点击右上角「+ 添加」即可在派发时自动附带给 Agent。
              </p>
            )}
          </div>

          {/* Row 2.5: Subtask Detail (auto-attached to prompt when dispatching a subtask) */}
          {subtask && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-xs font-medium text-[#6B7280]">
                    任务详情（当前子任务）
                  </span>
                  {subtask.detail && !editingSubDetail && (
                    <span className="flex-none rounded bg-[#EEF3FF] px-1.5 py-0.5 text-[10px] font-medium text-accent">
                      自动传入
                    </span>
                  )}
                </div>
                {!editingSubDetail && (
                  <button
                    type="button"
                    disabled={!!submittingSurface}
                    onClick={() => {
                      setSubDetailDraft(subtask.detail ?? "");
                      setEditingSubDetail(true);
                    }}
                    className="flex-none rounded px-1.5 py-0.5 text-[11px] font-medium text-[#4B5563] transition-colors hover:bg-[#F3F4F6] hover:text-[#111318]"
                  >
                    {subtask.detail ? "编辑" : "+ 添加"}
                  </button>
                )}
              </div>
              {editingSubDetail ? (
                <div className="flex flex-col gap-2 rounded-xl border border-[#D1D5DB] bg-[#FAFAFB] p-2.5">
                  <textarea
                    autoFocus
                    rows={4}
                    disabled={!!submittingSurface || savingSubDetail}
                    value={subDetailDraft}
                    onChange={(e) => setSubDetailDraft(e.target.value)}
                    placeholder="填写该子任务的需求说明、实现要点或验收标准，保存后将在派发 Agent 时自动传入…"
                    className="w-full resize-y rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1.5 text-xs leading-relaxed text-[#111318] placeholder:text-[#9CA3AF] focus:border-[#9CA3AF] focus:outline-none"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={savingSubDetail}
                      onClick={() => {
                        setSubDetailDraft(subtask.detail ?? "");
                        setEditingSubDetail(false);
                      }}
                      className="rounded-md px-2 py-1 text-xs text-[#6B7280] hover:bg-[#EFEFF2] hover:text-[#111318]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={savingSubDetail || !!submittingSurface}
                      onClick={() => void handleSaveSubDetail()}
                      className="rounded-md bg-[#111318] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#232730] disabled:opacity-50"
                    >
                      {savingSubDetail ? "保存中…" : "保存详情"}
                    </button>
                  </div>
                </div>
              ) : subtask.detail ? (
                <div
                  title={subtask.detail}
                  className="rounded-xl border border-[#E5E7EB] bg-[#FAFAFB] px-3 py-2 text-xs leading-relaxed text-[#374151]"
                >
                  <p className="m-0 line-clamp-3 whitespace-pre-line">{subtask.detail}</p>
                </div>
              ) : (
                <p className="m-0 rounded-xl border border-dashed border-[#E5E7EB] bg-[#FAFAFB] px-3 py-2 text-xs text-[#9CA3AF]">
                  尚未编写子任务详情，点击右上角「+ 添加」可保存并在派发时自动传入 Agent。
                </p>
              )}
            </div>
          )}

          {/* Row 3: Optional Extra Note */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-[#6B7280]">补充说明 [可选]</span>
            <div className="flex h-10 items-center gap-2 rounded-xl border border-[#E5E7EB] bg-white px-3 focus-within:border-[#9CA3AF]">
              <span className="select-none text-xs font-medium text-[#9CA3AF]">Aa</span>
              <input
                disabled={!!submittingSurface}
                value={extraPrompt}
                onChange={(e) => setExtraPrompt(e.target.value)}
                placeholder="补充给 Agent 的额外上下文或限制…"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-[#111318] placeholder:text-[#9CA3AF] focus:outline-none"
              />
            </div>
          </div>

          {/* Row 3: Unified Agent + Model + Effort Picker (Orca native aesthetic) */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-[#6B7280]">代理</span>

            {/* Summary Trigger Bar */}
            <button
              type="button"
              disabled={!!submittingSurface}
              onClick={() => setAgentPickerOpen((v) => !v)}
              className="flex h-10 w-full items-center gap-2 rounded-xl border border-[#E5E7EB] bg-white px-3 text-left text-[13px] transition-colors hover:border-[#D1D5DB]"
            >
              <AgentIcon id={agent} />
              <span className="font-semibold text-[#111318]">
                {activeAgentObj.name}
              </span>
              {summaryModelLabel && (
                <span className="truncate text-[#6B7280]">· {summaryModelLabel}</span>
              )}
              {summaryEffortLabel && (
                <span className="flex-none text-[#6B7280]">· {summaryEffortLabel}</span>
              )}
              <svg
                viewBox="0 0 16 16"
                className={`ml-auto size-3.5 flex-none text-[#6B7280] transition-transform ${
                  agentPickerOpen ? "rotate-180" : ""
                }`}
                fill="none"
              >
                <path
                  d="M4.5 6.5L8 10L11.5 6.5"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>

            {/* Unified Picker Card */}
            {agentPickerOpen && (
              <div className="overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-[0_8px_24px_rgba(15,23,42,.07)]">
                {/* Agent Icon Tabs */}
                <div className="flex items-center gap-0.5 overflow-x-auto border-b border-[#EFEFF2] px-2 pt-1">
                  {agents.map((a) => {
                    const active = a.id === agent;
                    return (
                      <button
                        key={a.id}
                        type="button"
                        title={a.name}
                        onClick={() => handleSelectAgent(a.id)}
                        className={`flex flex-none items-center gap-1.5 border-b-2 px-2.5 py-2 text-xs transition-colors ${
                          active
                            ? "border-[#111318] font-semibold text-[#111318]"
                            : "border-transparent text-[#6B7280] hover:text-[#111318]"
                        }`}
                      >
                        <AgentIcon id={a.id} />
                        <span>{shortAgentTabLabel(a)}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Model Search + List */}
                {activeAgentObj.supportsModelSelection ? (
                  <>
                    <div className="flex items-center gap-2 border-b border-[#EFEFF2] px-3 py-2">
                      <svg viewBox="0 0 16 16" className="size-3.5 flex-none text-[#9CA3AF]" fill="none">
                        <circle cx="7.2" cy="7.2" r="4.6" stroke="currentColor" strokeWidth="1.4" />
                        <path d="M10.7 10.7L13.8 13.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                      </svg>
                      <input
                        value={modelSearch}
                        onChange={(e) => setModelSearch(e.target.value)}
                        placeholder={`搜索 ${activeAgentObj.name} 模型...`}
                        className="min-w-0 flex-1 bg-transparent text-[13px] text-[#111318] placeholder:text-[#9CA3AF] focus:outline-none"
                      />
                      {modelSearch && (
                        <button
                          type="button"
                          onClick={() => setModelSearch("")}
                          className="text-xs text-[#9CA3AF] hover:text-[#111318]"
                        >
                          ×
                        </button>
                      )}
                    </div>

                    <div className="max-h-[188px] overflow-y-auto py-1">
                      {filteredFamilies.map((fam) => {
                        const selected = fam.id === modelId;
                        return (
                          <button
                            key={fam.id}
                            type="button"
                            onClick={() => handleSelectFamily(fam)}
                            className={`flex w-full items-center justify-between px-3 py-2 text-left text-[13px] transition-colors ${
                              selected
                                ? "bg-[#EFEFF1] font-medium text-[#111318]"
                                : "text-[#1F2937] hover:bg-[#F7F8FA]"
                            }`}
                          >
                            <span className="truncate">{fam.label}</span>
                            {selected && (
                              <span className="ml-2 flex-none text-xs text-[#4B5563]">
                                ✓
                              </span>
                            )}
                          </button>
                        );
                      })}
                      {canUseCustomModelFromSearch && (
                        <button
                          type="button"
                          onClick={() => {
                            setModelId(modelSearch.trim());
                            if (!effort) setEffort("high");
                            setModelSearch("");
                          }}
                          className="flex w-full items-center justify-between px-3 py-2 text-left text-[13px] text-[#4B5563] hover:bg-[#F7F8FA]"
                        >
                          <span>使用自定义模型「{modelSearch.trim()}」</span>
                        </button>
                      )}
                      {filteredFamilies.length === 0 && !canUseCustomModelFromSearch && (
                        <div className="px-3 py-4 text-center text-xs text-[#9CA3AF]">
                          没有匹配的模型
                        </div>
                      )}
                    </div>

                    {/* Per-model Effort Strip (omits `max` whenever model does not support it) */}
                    {availableEfforts.length > 0 && (
                      <div className="flex items-center gap-1 border-t border-[#EFEFF2] px-2.5 py-2">
                        {availableEfforts.map((level) => {
                          const active = effort === level;
                          return (
                            <button
                              key={level}
                              type="button"
                              onClick={() => setEffort(level)}
                              className={`rounded-md px-2.5 py-1 text-xs transition-colors ${
                                active
                                  ? "bg-[#E6E7EC] font-medium text-[#111318]"
                                  : "text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#111318]"
                              }`}
                            >
                              {EFFORT_LABEL[level]}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="px-3 py-4 text-center text-xs text-[#6B7280]">
                    {activeAgentObj.name} 将沿用本机自身配置的默认模型运行
                  </div>
                )}
              </div>
            )}
          </div>

          {error && (
            <p
              role="alert"
              className="m-0 rounded-xl bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]"
            >
              {error}
            </p>
          )}

          {/* Row 4: Dual Launch Actions (matching Orca's native footer) */}
          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={!!submittingSurface || savingBg || savingSubDetail || !trimmedPath}
              onClick={() => void handleDispatch("terminal")}
              className="flex h-10 items-center justify-center gap-2 rounded-xl border border-[#E2E4E9] bg-white px-3 text-[13px] font-medium text-[#111318] transition-colors hover:bg-[#F7F8FA] disabled:opacity-50"
            >
              <svg viewBox="0 0 16 16" className="size-4 flex-none text-[#374151]" fill="none">
                <rect x="2" y="2.8" width="12" height="10.4" rx="2" stroke="currentColor" strokeWidth="1.3" />
                <path d="M5 6.4L7.2 8.2L5 10M8.4 10H11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>{submittingSurface === "terminal" ? "启动中…" : "Open as terminal"}</span>
              <span className="hidden text-[11px] text-[#9CA3AF] sm:inline">Ctrl+↵</span>
            </button>

            <button
              type="button"
              disabled={!!submittingSurface || savingBg || savingSubDetail || !trimmedPath}
              onClick={() => void handleDispatch("chat")}
              className="flex h-10 items-center justify-center gap-2 rounded-xl bg-[#111318] px-3 text-[13px] font-medium text-white transition-colors hover:bg-[#232730] disabled:opacity-50"
            >
              <svg viewBox="0 0 16 16" className="size-4 flex-none" fill="none">
                <path
                  d="M3 4.2C3 3.54 3.54 3 4.2 3H11.8C12.46 3 13 3.54 13 4.2V9.8C13 10.46 12.46 11 11.8 11H6.6L3.8 13.2V11H4.2C3.54 11 3 10.46 3 9.8V4.2Z"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinejoin="round"
                />
              </svg>
              <span>{submittingSurface === "chat" ? "启动中…" : "Open as chat"}</span>
              <span className="hidden text-[11px] text-white/60 sm:inline">↵</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
