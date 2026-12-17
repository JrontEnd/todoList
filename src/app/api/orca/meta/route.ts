import { connection } from "next/server";
import {
  listInstalledAgents,
  listModelCatalog,
  listOrcaProjects,
} from "@/lib/orcaCli";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  await connection();
  const [projects, agents, modelCatalog] = await Promise.all([
    listOrcaProjects(),
    listInstalledAgents(),
    listModelCatalog(),
  ]);
  return Response.json(
    { projects, agents, modelCatalog },
    { headers: NO_STORE },
  );
}
