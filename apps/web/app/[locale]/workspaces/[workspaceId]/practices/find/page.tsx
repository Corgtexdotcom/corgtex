import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { AppError, searchPractices } from "@corgtex/domain";
import { requirePageActor } from "@/lib/auth";
import { WorkspacePageHeader } from "@/lib/components/ControlPrimitives";
import { PracticeFinder } from "./PracticeFinder";
import { ProfileName } from "../../today/ProfileName";

export const dynamic = "force-dynamic";

export default async function FindPracticePage({ params }: { params: Promise<{ workspaceId: string }> }) {
  if (process.env.CORGTEX_MEMBER_HOME !== "1" || process.env.CORGTEX_PRACTICES !== "1") notFound();
  const { workspaceId } = await params;
  const actor = await requirePageActor();
  if (actor.kind === "user" && !actor.user.isSupportAccount && actor.user.displayName === null) {
    return <ProfileName workspaceId={workspaceId} />;
  }
  const t = await getTranslations("practiceFinder");
  const base = `/${await getLocale()}/workspaces/${encodeURIComponent(workspaceId)}`;
  const initial = await searchPractices(actor, workspaceId, { query: "", page: 1 }).catch((e: unknown) => {
    if (e instanceof AppError && [403, 404].includes(e.status)) notFound();
    return null;
  });
  return (
    <>
      <WorkspacePageHeader title={t("title")} description={t("subtitle")}
        actions={<a className="nr-link" href={base + "/practices"}>{t("back")}</a>} />
      <PracticeFinder key={workspaceId + initial?.now} workspaceId={workspaceId} base={base} initial={initial} />
    </>
  );
}
