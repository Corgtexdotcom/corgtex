import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { AppError } from "@corgtex/domain";
import { requirePageActor } from "@/lib/auth";
import { dayPages, readMemberDay, type DayView } from "@/lib/member-day";
import { DayPanel } from "./DayPanel";
import { TaskFocus } from "./TaskFocus";
import { ProfileName } from "./ProfileName";
import { StartWork } from "./StartWork";

export type DayProps = {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ page?: string; work?: string; start?: string; focus?: string }>;
};

export async function MemberDayPage({ params, searchParams }: DayProps, view: DayView) {
  if (process.env.CORGTEX_MEMBER_HOME !== "1") notFound();
  const { workspaceId } = await params;
  const actor = await requirePageActor();
  if (actor.kind === "user" && !actor.user.isSupportAccount && actor.user.displayName === null) {
    return <ProfileName workspaceId={workspaceId} />;
  }
  const search = await searchParams;
  const base = `/${await getLocale()}/workspaces/${encodeURIComponent(workspaceId)}`;
  try {
    const pages = dayPages(search.page, search.work);
    const day = await readMemberDay(actor, workspaceId, view, pages);
    if (view === "today" && day.starter && search.focus === "1") {
      return <TaskFocus key={day.starter.memberId} workspaceId={workspaceId} base={base} />;
    }
    if (view === "today" && day.starter && search.start === "1") {
      return <StartWork key={day.starter.memberId} workspaceId={workspaceId} base={base}
        {...day.starter} commitments={day.commitments} practices={day.practices} />;
    }
    return <DayPanel key={day.revision} workspaceId={workspaceId} base={base} day={day} />;
  } catch (e) {
    if (e instanceof AppError && [400, 403, 404].includes(e.status)) notFound();
    const t = await getTranslations("memberDay");
    return (
      <>
        <h1>{t(view)}</h1>
        <p role="alert" className="form-message form-message-error">
          {t("unavailable")} <a href="" className="nr-link">{t("reload")}</a>
        </p>
      </>
    );
  }
}
