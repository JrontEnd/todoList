import { connection, type NextRequest } from "next/server";
import { listBranchesForPath } from "@/lib/orcaCli";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  await connection();
  const rawPath = request.nextUrl.searchParams.get("path")?.trim() ?? "";
  if (!rawPath) {
    return Response.json({ isGit: false, branches: [] }, { headers: NO_STORE });
  }
  const info = await listBranchesForPath(rawPath);
  return Response.json(info, { headers: NO_STORE });
}
