import { focusOrcaAgent, type LaunchSurface } from "@/lib/orcaCli";

const NO_STORE = { "Cache-Control": "no-store" };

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
      { error: "无效的聚焦参数" },
      { status: 400, headers: NO_STORE },
    );
  }

  const r = body as Record<string, unknown>;
  const handle = typeof r.handle === "string" ? r.handle.trim() : "";
  const orcaSessionId =
    typeof r.orcaSessionId === "string" ? r.orcaSessionId.trim() : "";
  const paneKey = typeof r.paneKey === "string" ? r.paneKey.trim() : "";
  const worktreeId = typeof r.worktreeId === "string" ? r.worktreeId.trim() : "";
  const projectPath =
    typeof r.projectPath === "string" ? r.projectPath.trim() : "";
  const surface: LaunchSurface | undefined =
    r.surface === "chat" || r.surface === "terminal" ? r.surface : undefined;
  const raiseWindow = typeof r.raiseWindow === "boolean" ? r.raiseWindow : true;

  if (!handle && !orcaSessionId && !paneKey && !worktreeId && !projectPath) {
    return Response.json(
      { error: "缺少可跳转的 Orca 终端或工作区标识" },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const result = await focusOrcaAgent({
      ...(handle ? { handle } : {}),
      ...(orcaSessionId ? { orcaSessionId } : {}),
      ...(paneKey ? { paneKey } : {}),
      ...(worktreeId ? { worktreeId } : {}),
      ...(projectPath ? { projectPath } : {}),
      ...(surface ? { surface } : {}),
      raiseWindow,
    });
    return Response.json(result, { headers: NO_STORE });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "跳转到 Orca 失败" },
      { status: 500, headers: NO_STORE },
    );
  }
}
