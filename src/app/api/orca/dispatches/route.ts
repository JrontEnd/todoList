import { connection, type NextRequest } from "next/server";
import { getDispatchKeys } from "@/lib/agentDispatches";
import { dismissAgentDispatch } from "@/lib/dispatchStorage";
import { getLiveAgentDispatches } from "@/lib/orcaCli";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  await connection();
  const fresh = request.nextUrl.searchParams.get("fresh") === "1";
  try {
    const payload = await getLiveAgentDispatches(undefined, { fresh });
    return Response.json(payload, { headers: NO_STORE });
  } catch (err) {
    return Response.json(
      {
        dispatches: [],
        orcaReachable: false,
        updatedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : "读取关联 Agent 状态失败",
      },
      { status: 500, headers: NO_STORE },
    );
  }
}

export async function DELETE(request: Request) {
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
      { error: "无效的移除参数" },
      { status: 400, headers: NO_STORE },
    );
  }

  const r = body as Record<string, unknown>;
  const keys = getDispatchKeys({
    id: typeof r.id === "string" ? r.id : undefined,
    handle: typeof r.handle === "string" ? r.handle : undefined,
    orcaSessionId:
      typeof r.orcaSessionId === "string" ? r.orcaSessionId : undefined,
    paneKey: typeof r.paneKey === "string" ? r.paneKey : undefined,
  });

  if (keys.length === 0) {
    return Response.json(
      { error: "请提供要移除的 Agent 记录标识" },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    await dismissAgentDispatch(keys);
    const payload = await getLiveAgentDispatches(undefined, { fresh: true });
    return Response.json(payload, { headers: NO_STORE });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "移除关联记录失败" },
      { status: 500, headers: NO_STORE },
    );
  }
}
