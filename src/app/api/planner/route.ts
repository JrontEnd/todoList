import { connection } from "next/server";
import { isValidPlannerOperation } from "@/lib/plannerOps";
import {
  CorruptedStoreError,
  mutatePlannerStore,
  readPlannerStore,
} from "@/lib/plannerStorage";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  await connection();
  try {
    const result = await readPlannerStore();
    return Response.json(result, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof CorruptedStoreError) {
      return Response.json(
        {
          error: err.message,
          code: err.code,
          quarantinePath: err.quarantinePath,
        },
        { status: 500, headers: NO_STORE },
      );
    }
    return Response.json(
      { error: err instanceof Error ? err.message : "读取数据失败" },
      { status: 500, headers: NO_STORE },
    );
  }
}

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

  if (!isValidPlannerOperation(body)) {
    return Response.json(
      { error: "无效的规划数据操作" },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const result = await mutatePlannerStore(body);
    return Response.json(result, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof CorruptedStoreError) {
      return Response.json(
        {
          error: err.message,
          code: err.code,
          quarantinePath: err.quarantinePath,
        },
        { status: 409, headers: NO_STORE },
      );
    }
    return Response.json(
      { error: err instanceof Error ? err.message : "保存数据失败" },
      { status: 500, headers: NO_STORE },
    );
  }
}
