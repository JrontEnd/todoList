import {
  dispatchTaskToOrca,
  type BranchMode,
  type EffortLevel,
} from "@/lib/orcaCli";

const NO_STORE = { "Cache-Control": "no-store" };
const VALID_EFFORTS = new Set(["", "low", "medium", "high", "xhigh", "max"]);
const VALID_BRANCH_MODES = new Set(["new", "existing"]);

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "请求体不是合法 JSON" },
      { status: 400, headers: NO_STORE },
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json(
      { error: "无效的派发参数" },
      { status: 400, headers: NO_STORE },
    );
  }

  const r = body as Record<string, unknown>;
  if (
    typeof r.taskId !== "string" ||
    !r.taskId.trim() ||
    typeof r.projectPath !== "string" ||
    !r.projectPath.trim() ||
    typeof r.agent !== "string" ||
    !r.agent.trim()
  ) {
    return Response.json(
      { error: "请提供任务 ID、项目地址和 Agent" },
      { status: 400, headers: NO_STORE },
    );
  }

  const effort = typeof r.effort === "string" ? r.effort.trim() : "";
  if (!VALID_EFFORTS.has(effort)) {
    return Response.json(
      { error: `不支持的 Effort 值：${effort}` },
      { status: 400, headers: NO_STORE },
    );
  }

  let branchMode: BranchMode | undefined;
  if (r.branchMode !== undefined && r.branchMode !== null && r.branchMode !== "") {
    if (typeof r.branchMode !== "string" || !VALID_BRANCH_MODES.has(r.branchMode)) {
      return Response.json(
        { error: `不支持的分支模式：${String(r.branchMode)}` },
        { status: 400, headers: NO_STORE },
      );
    }
    branchMode = r.branchMode as BranchMode;
  }

  try {
    const surface =
      r.surface === "chat" || r.surface === "terminal" ? r.surface : undefined;
    const res = await dispatchTaskToOrca({
      taskId: r.taskId.trim(),
      subId: typeof r.subId === "string" && r.subId.trim() ? r.subId.trim() : undefined,
      projectPath: r.projectPath.trim(),
      branch:
        typeof r.branch === "string" && r.branch.trim()
          ? r.branch.trim()
          : undefined,
      branchMode,
      newBranch:
        typeof r.newBranch === "string" && r.newBranch.trim()
          ? r.newBranch.trim()
          : undefined,
      agent: r.agent.trim(),
      effort: effort as "" | EffortLevel,
      model: typeof r.model === "string" ? r.model.trim() : undefined,
      surface,
      extraPrompt: typeof r.extraPrompt === "string" ? r.extraPrompt.trim() : undefined,
      focus: typeof r.focus === "boolean" ? r.focus : true,
    });
    return Response.json(res, { headers: NO_STORE });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "派发 Agent 失败" },
      { status: 500, headers: NO_STORE },
    );
  }
}
