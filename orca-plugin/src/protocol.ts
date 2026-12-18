// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type {
  AgentOption,
  BranchMode,
  BranchOption,
  DispatchPrefs,
  DispatchRecord,
  EffortLevel,
  LaunchSurface,
  ModelFamilyOption,
  PlannerOperation,
  PlannerStatePayload,
  ProjectOption,
  WorkspaceOption
} from './model'

export {}

declare module 'orca' {
  interface PluginRequests {
    /** Reads the latest validated planner state, backup counters, and tracked agent dispatches. */
    'planner.get': { output: PlannerStatePayload }
    /** Applies one operation atomically under a cross-process lock with rolling backup. */
    'planner.mutate': { input: { op: PlannerOperation }; output: PlannerStatePayload }
    /** Creates a permanent non-pruned snapshot in backups/snapshots/. */
    'planner.backup': {
      input: { label?: string }
      output: {
        snapshotName: string
        snapshotPath: string
        revision: number
        backupCount: number
        snapshotCount: number
      }
    }
    /** Lists Orca projects (with their branches), workspaces, installed agents, model catalog, and saved dispatch preferences. */
    'planner.workspaces': {
      output: {
        focusedWorkspaceId: string | null
        projects: ProjectOption[]
        workspaces: WorkspaceOption[]
        agents: AgentOption[]
        modelCatalog: Record<string, ModelFamilyOption[]>
        defaultAgent: string
        webAppUrl: string
        prefs: DispatchPrefs
      }
    }
    /** Probes Git branches for a custom local project directory. */
    'planner.branches': {
      input: { projectPath: string }
      output: { isGit: boolean; branches: BranchOption[] }
    }
    /** Launches an Orca coding agent in a project path / branch for a task or subtask. */
    'planner.dispatch': {
      input: {
        taskId: string
        subId?: string
        workspaceId?: string
        projectPath?: string
        branch?: string
        branchMode?: BranchMode
        newBranch?: string
        agent?: string
        effort?: '' | EffortLevel
        model?: string
        surface?: LaunchSurface
        extraPrompt?: string
        focus?: boolean
      }
      output: {
        terminalId: string
        dispatch: DispatchRecord
        state: PlannerStatePayload
      }
    }
    /** Focuses a live dispatched agent's terminal or workspace inside Orca. */
    'planner.focus': {
      input: {
        terminalId: string
        workspaceId?: string
        projectPath?: string
        surface?: LaunchSurface
      }
      output: {
        ok: true
        method: 'terminal' | 'worktree'
      }
    }
  }

  interface PluginPanelEvents {
    /** Broadcast to open panels whenever planner.json changes (from Orca or external web app). */
    'planner.changed': PlannerStatePayload
    /** Broadcast to open panels when a dispatched agent changes status. */
    'planner.dispatchUpdated': { dispatches: DispatchRecord[] }
  }
}
