import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { AppError, listPractices, type PracticeBoard } from "@corgtex/domain";
import { requirePageActor } from "@/lib/auth";
import { WorkspacePageHeader } from "@/lib/components/ControlPrimitives";
import { PracticePanel } from "./PracticePanel";
import { ProfileName } from "../today/ProfileName";
import { pageQuery } from "./practice-snapshot";
import { methods } from "./practice-input";

export const dynamic = "force-dynamic";

export default async function PracticesPage({ params, searchParams }: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ page?: string; case?: string; through?: string; start?: string }>;
}) {
  if (process.env.CORGTEX_PRACTICES !== "1") notFound();
  const { workspaceId } = await params;
  const { case: caseId, page: requested, through, start } = await searchParams;
  const page = Number(requested ?? 1);
  if (!Number.isSafeInteger(page) || page < 1 || Array.isArray(requested)) notFound();
  if (caseId !== undefined && (typeof caseId !== "string" || !caseId)) notFound();
  if (through !== undefined && (caseId || typeof through !== "string" || !through)) notFound();

  const actor = await requirePageActor();
  if (actor.kind !== "user" || actor.user.isSupportAccount) notFound();
  if (actor.user.displayName === null) return <ProfileName workspaceId={workspaceId} />;
  const locale = await getLocale();
  const t = await getTranslations("practices");
  const day = await getTranslations("memberDay");
  const home = `/${locale}/workspaces/${encodeURIComponent(workspaceId)}/practices`;
  let board: PracticeBoard;
  try {
    board = await listPractices(actor, workspaceId, caseId ? { caseId } : { page, through });
  } catch (error) {
    if (error instanceof AppError && [400, 403, 404].includes(error.status)) notFound();
    return (
      <>
        <WorkspacePageHeader title={t("title")} />
        <p className="form-message form-message-error" role="alert">
          {t("loadError")} <a className="nr-link" href={caseId ? `${home}?case=${encodeURIComponent(caseId)}` : home + pageQuery(page, through)}>{t("reload")}</a>
        </p>
      </>
    );
  }
  if (caseId && board.items.length === 0) notFound();
  const preset = board.isAdmin && !caseId && !through && !requested && process.env.CORGTEX_MEMBER_HOME === "1"
    ? methods.find(method => method === start) : undefined;
  return (
    <>
      <WorkspacePageHeader
        title={t("title")}
        actions={process.env.CORGTEX_MEMBER_HOME === "1"
          ? <a className="nr-link" href={home + "/find"}>{day("find")}</a> : undefined}
        description={caseId ? undefined : t("description")}
        meta={caseId ? <a href={home} className="nr-link">{t("back")}</a> : undefined}
      />
      <PracticePanel
        key={JSON.stringify([workspaceId, board.memberId, board.isAdmin, caseId, page, through, preset])}
        preset={preset}
        workspaceId={workspaceId} board={board} focused={Boolean(caseId)}
      />
    </>
  );
}
