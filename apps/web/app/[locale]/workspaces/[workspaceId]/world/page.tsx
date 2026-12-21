import { notFound } from "next/navigation";
import { getLocale } from "next-intl/server";
import { AppError, readWorldMap, worldEnabledForWorkspace } from "@corgtex/domain";
import { World } from "@/components/world/World";
import { requirePageActor } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function WorldPage({ params, searchParams }: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ action?: string }>;
}) {
  const { workspaceId } = await params;
  if (!worldEnabledForWorkspace(workspaceId)) notFound();
  const actor = await requirePageActor();
  const base = `/${await getLocale()}/workspaces/${encodeURIComponent(workspaceId)}`;
  try {
    const initial = await readWorldMap(actor, workspaceId);
    const { action } = await searchParams;
    return <World key={initial.viewer.id} initial={initial} base={base} mapOnly
      focusEnabled={process.env.CORGTEX_MEMBER_HOME === "1"} actionId={typeof action === "string" ? action : undefined}
      api={`/api/workspaces/${encodeURIComponent(workspaceId)}/world`} />;
  } catch (error) {
    if (error instanceof AppError && [400, 403, 404].includes(error.status)) notFound();
    return <p role="alert">World could not load. <a href="">Try again</a> or <a href={base + "/actions"}>open Actions</a>.</p>;
  }
}
