import { connection, type NextRequest } from "next/server";
import {
  CorruptedStoreError,
  createManualSnapshot,
  listBackups,
  readPlannerStore,
} from "@/lib/plannerStorage";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  await connection();
  const mode = request.nextUrl.searchParams.get("mode");
  try {
    if (mode === "list") {
      const backups = await listBackups();
      return Response.json({ backups }, { headers: NO_STORE });
    }
    const store = await readPlannerStore();
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    return new Response(`${JSON.stringify(store.envelope, null, 2)}\n`, {
      status: 200,
      headers: {
        ...NO_STORE,
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="todolist-backup-${stamp}.json"`,
      },
    });
  } catch (err) {
    if (err instanceof CorruptedStoreError) {
      return Response.json(
        { error: err.message, code: err.code, quarantinePath: err.quarantinePath },
        { status: 500, headers: NO_STORE },
      );
    }
    return Response.json(
      { error: err instanceof Error ? err.message : "导出备份失败" },
      { status: 500, headers: NO_STORE },
    );
  }
}

export async function POST(request: Request) {
  let label = "manual";
  try {
    const body = (await request.json()) as { label?: unknown };
    if (typeof body?.label === "string" && body.label.trim()) {
      label = body.label.trim();
    }
  } catch {
    // Empty body is fine; default label is "manual".
  }

  try {
    const result = await createManualSnapshot(label);
    return Response.json(result, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof CorruptedStoreError) {
      return Response.json(
        { error: err.message, code: err.code, quarantinePath: err.quarantinePath },
        { status: 409, headers: NO_STORE },
      );
    }
    return Response.json(
      { error: err instanceof Error ? err.message : "创建快照失败" },
      { status: 500, headers: NO_STORE },
    );
  }
}
