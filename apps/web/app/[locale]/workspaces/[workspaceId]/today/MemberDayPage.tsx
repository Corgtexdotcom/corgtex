import { focusDeliverySelection } from "@/lib/delivery-selection";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { AppError, canOpenWorld, requireFocusMember } from "@corgtex/domain";
import { requirePageActor } from "@/lib/auth";
import { dayPages, readMemberDay, type DayView } from "@/lib/member-day";
import { pageQuery } from "./day-snapshot";
import { DayPanel } from "./DayPanel";
import { DeliveryFocus } from "./DeliveryFocus";
import { QuestionFocus } from "./QuestionFocus";
import { TaskFocus } from "./TaskFocus";
import { ProfileName } from "./ProfileName";
import { StartWork } from "./StartWork";

export type DayProps = {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{
    page?: string; work?: string; trips?: string; requests?: string; stops?: string; stock?: string; votes?: string; consents?: string;
    confirmed?: string; untracked?: string; followup?: string; reviews?: string;
    start?: string; focus?: string; action?: string | string[]; pick?: string | string[];
    batchId?: string | string[]; flowPage?: string | string[]; holdPage?: string | string[];
    question?: string | string[];
  }>;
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
  const world = await canOpenWorld(actor, workspaceId);
  const action = view === "today" && world ? search.action : undefined;
  const pick = view === "today" ? search.pick : undefined;
  const validId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]{1,191}$/.test(id);
  const question = search.question;
  if (question !== undefined && (!validId(question) || view !== "today" || !world || search.focus !== "1"
    || search.action !== undefined || search.pick !== undefined || search.batchId !== undefined)) notFound();
  if (action !== undefined && !validId(action)) notFound();
  if (pick !== undefined && (!validId(pick) || search.focus !== "1" || search.action !== undefined || search.batchId !== undefined)) notFound();
  const shipment = view === "today" && world && search.batchId !== undefined ? focusDeliverySelection.safeParse(search) : undefined;
  if (shipment && (search.focus !== "1" || !shipment.success)) notFound();
  try {
    if (action) {
      // The first page of Today is a sample. Focus validates the exact ID
      // against its own full assigned queue before requesting any detail.
      const member = await requireFocusMember(actor, workspaceId);
      return <TaskFocus key={member.id + "/" + action} workspaceId={workspaceId} base={base} initialAction={action} />;
    }
    const pages = dayPages(search.page, search.work, view === "today" ? search : undefined);
    // Focus reads its own assigned queue. Operators keep their ordinary Today view.
    if (view === "today" && search.focus === "1" && actor.kind === "user"
      && !actor.user.isSupportAccount && actor.user.globalRole !== "OPERATOR") {
      const member = await requireFocusMember(actor, workspaceId);
      if (question) {
        return <QuestionFocus key={[workspaceId, member.id, question].join("/")} memberId={member.id}
          workspaceId={workspaceId} base={base} stepId={question}
          history={pages.reviews ? pageQuery(pages) : undefined} />;
      }
      if (shipment?.success) {
        const { batchId, flowPage, holdPage } = shipment.data;
        return <DeliveryFocus key={[workspaceId, member.id, batchId, flowPage, holdPage].join("/")} memberId={member.id}
          workspaceId={workspaceId} base={base} batchId={batchId} flowPage={flowPage} holdPage={holdPage} />;
      }
      return <TaskFocus key={pick ? member.id + "/pick/" + pick : member.id} workspaceId={workspaceId} base={base} initialPick={pick} />;
    }
    const day = await readMemberDay(actor, workspaceId, view, pages);
    // A first visit should lead to existing offers, assignments and role work.
    // The explicit Start work link always opens the creation form.
    const emptyWelcome = search.start === "welcome" && !day.incomingHandoff && !day.handoffDecisions && !day.deliveries && !day.untracked && !day.confirmed && !day.requests
      && !day.followup && !day.questions && !day.stock && !day.shiftStops && !day.consents && !day.votes && day.workTotal === 0 && day.total === 0;
    if (view === "today" && day.starter && (search.start === "1" || emptyWelcome)) {
      return <StartWork key={day.starter.memberId} workspaceId={workspaceId} base={base}
        {...day.starter} commitments={day.commitments} practices={day.practices} />;
    }
    return <DayPanel key={day.revision} workspaceId={workspaceId} base={base} day={day} world={world} />;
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
