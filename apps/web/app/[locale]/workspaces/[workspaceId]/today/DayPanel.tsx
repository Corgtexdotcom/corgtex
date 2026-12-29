"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useLocale, useTranslations } from "next-intl";
import { ArrowRight, CalendarClock, CheckCheck, ChevronRight, ClipboardList, HandHeart, LockKeyhole, MessagesSquare, Plus, Printer, RefreshCw, Vote } from "lucide-react";
import type { MemberBriefRow } from "@corgtex/domain";
import type { DayPages, MemberDay } from "@/lib/member-day";
import { AgentReviewPair } from "@/components/AgentReviewPair";
import { nextDeadline, pageQuery, verifyDay } from "./day-snapshot";
import { printVerifiedHandoff } from "@/lib/verified-print";
import { LotLookup } from "@/components/world/LotLookup";
import { LotReference } from "@/components/world/LotReference";
import { holdQuestion } from "@/components/world/hold";
import styles from "./day.module.css";

const icons = { ADVICE: MessagesSquare, BALLOT: Vote, SHIFT: CalendarClock, CONSENT: CheckCheck };
const urgent = ["REVIEW", "REVISE", "BLOCKED", "PAUSED"];

function Paging({ day, section }: { day: MemberDay; section: keyof DayPages }) {
  const t = useTranslations("memberDay");
  const page = day.pages[section] ?? 1;
  const more = { page: day.more, trips: day.deliveries?.more, confirmed: day.confirmed?.more, requests: day.requests?.more,
    reviews: day.questions?.moreRevisions, followup: day.followup?.more, stock: day.stock?.more, stops: day.shiftStops?.more, votes: day.votes?.more,
    consents: day.consents?.more, untracked: day.untracked?.more, work: day.workMore }[section];
  const label = { page: "records", trips: "inTransit", requests: "clientRequests", stock: "stockAtStage",
    stops: "shiftChanges", votes: "myVotes", consents: "myConsents", confirmed: "confirmedDeliveries",
    reviews: "feedbackHistory", untracked: "untrackedDispatches", followup: "clientFollowup", work: "work" } as const;
  const dest = (n: number) => pageQuery({ ...day.pages, [section]: n }) + "#" + section;
  if (page === 1 && !more) return null;
  return (
    <nav aria-label={t(label[section])} className={styles.paging}>
      {page > 1 && <a href={dest(page - 1)}>{t(section === "reviews" ? "newerFeedback" : "previous")}</a>}
      <span>{t("page", { page })}</span>
      {more && <a href={dest(page + 1)}>{t(section === "reviews" ? "olderFeedback" : "next")}</a>}
    </nav>
  );
}

function Summary({ row, base }: { row: MemberBriefRow; base: string }) {
  const t = useTranslations("memberDay");
  const practice = useTranslations("practices");
  const locale = useLocale();
  const format = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" });
  const Icon = row.kind === "practice" ? icons[row.method] : LockKeyhole;
  const link = row.kind === "practice" ? `${base}/practices?case=${encodeURIComponent(row.id)}`
    : `${base}/actions/commitments?thread=${encodeURIComponent(row.id)}`;
  const label = row.kind === "practice" ? practice(`method.${row.method}`) : t(row.offer);
  const active = row.kind === "practice" && row.phase === "ACTIVE";
  const datedLabel = row.kind === "practice" && (row.method === "SHIFT" || row.method === "BALLOT" || row.method === "CONSENT")
    ? t("openDatedRecord", { title: row.title, date: format.format(new Date(row.endsAt)) + " UTC" }) : undefined;
  return (
    <article className={styles.entry} data-signal={row.signal} data-item={row.id}>
      <div className={styles.entryHead}>
        <span className={styles.category}><Icon size={16} aria-hidden="true" />{label}</span>
        <span className={`tag ${urgent.includes(row.signal) ? "warning" : active ? "success" : ""}`}>{t(`signals.${row.signal}`)}</span>
      </div>
      <h3><a href={link} aria-label={datedLabel}>{row.title}</a></h3>
      {row.kind === "commitment" ? (
        <>
          {row.peer && <p className={styles.sub}>{t("between", { peer: row.peer })}</p>}
          <p className={styles.terms}>{row.terms}</p>
          <p className={styles.boundary}>{row.signal === "PAUSED" ? t("onHold")
            : t(row.isOwner ? "wouldOwn" : "peerWouldOwn", { peer: row.peer ?? t("unknown") })}</p>
        </>
      ) : (
        <>
          <p className={styles.terms}><b>{practice(active ? "now" : row.phase === "REVIEW" ? "previousTerms" : "proposed")}</b> {row.terms}</p>
          {row.consentRevision && (
            <p className={styles.sub}>{practice("revision", { number: row.consentRevision })}
              {row.consentRevision > 1 && row.signal === "RESPOND" && <> · {practice("respondAgain")}</>}
            </p>
          )}
          {row.method === "ADVICE" && row.ceilingCents !== undefined && (
            <p><b>{row.quoteRevision ? practice("numberedLimit", { number: row.quoteRevision }) : practice("quoteLimit")}</b> {row.amountCents === undefined ? practice("noQuote") : money.format(row.amountCents / 100)} / {money.format(row.ceilingCents / 100)}</p>
          )}
          {row.method === "SHIFT" && (
            <p><b>{practice("holder")}</b> {row.owner ?? practice("noOwner")}</p>
          )}
          <p className={styles.boundary}><b>{practice(active ? "after" : "fallbackNow")}</b> {row.fallback}</p>
          <p className={styles.sub}>{practice("lead")} · {row.lead ?? t("unknown")} · {practice("ends")} <time dateTime={row.endsAt}>{format.format(new Date(row.endsAt))} UTC</time></p>
          <p className={styles.proof}>{practice("source")} · {row.source}</p>
        </>
      )}
      <a className={styles.go} data-open={row.id} href={link} aria-label={datedLabel}>
        {row.kind === "commitment" ? t("openOffer") : t("openRecord")} <ArrowRight size={16} aria-hidden="true" />
      </a>
    </article>
  );
}

type SectionProps = { day: MemberDay; base: string; checked: string };

function ShiftChanges({ day, base }: Pick<SectionProps, "day" | "base">) {
  const t = useTranslations("memberDay");
  const practice = useTranslations("practices");
  const locale = useLocale();
  if (day.view !== "today" || !day.shiftStops) return null;
  const format = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });
  const date = (value: string) => format.format(new Date(value)) + " UTC";
  return (
    <section id="stops" className={styles.trips} data-shift-changes aria-labelledby="shift-changes-heading">
      <h2 id="shift-changes-heading">{t("shiftChanges")}</h2>
      <div className={styles.loads}>
        {!day.shiftStops.items.length && <p>{t("outOfRange")}</p>}
        {day.shiftStops.items.map(item => (
          <article key={item.id} data-shift-stop={item.id} className={styles.record}>
            <p className={styles.category}><CalendarClock size={17} aria-hidden />{t("shiftEnded")}</p>
            <h3 dir="auto">{item.title}</h3>
            <p className={styles.sub}>{practice("endedAt")} <time dateTime={item.endedAt}>{date(item.endedAt)}</time></p>
            <p className={styles.boundary}><b>{practice("fallbackNow")}</b> <bdi dir="auto">{item.fallback}</bdi></p>
            <p dir="auto">{item.reason}</p>
            <p className={styles.original}><b>{t("wasScheduled")}</b> <bdi dir="auto">{item.terms}</bdi></p>
            <p className={styles.sub}>{practice("scheduledEnd")} <time dateTime={item.endsAt}>{date(item.endsAt)}</time></p>
            <a className={styles.go} href={`${base}/practices?case=${encodeURIComponent(item.id)}`}
              aria-label={t("openDatedRecord", { title: item.title, date: date(item.endsAt) })}>
              {t("openRecord")} <ArrowRight size={16} aria-hidden />
            </a>
          </article>
        ))}
      </div>
      <Paging day={day} section="stops" />
    </section>
  );
}

function MyResponses({ day, base, section }: Pick<SectionProps, "day" | "base"> & { section: "votes" | "consents" }) {
  const t = useTranslations("memberDay");
  const practice = useTranslations("practices");
  const locale = useLocale();
  const responses = day[section];
  if (day.view !== "today" || !responses) return null;
  const consent = section === "consents";
  const Icon = consent ? CheckCheck : Vote;
  const heading = "my-" + section + "-heading";
  const format = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });
  return (
    <section id={section} className={styles.trips} data-my-votes={!consent || undefined}
      data-my-consents={consent || undefined} aria-labelledby={heading}>
      <h2 id={heading}>{t(consent ? "myConsents" : "myVotes")}</h2>
      <div className={styles.loads}>
        {!responses.items.length && <p>{t("outOfRange")}</p>}
        {responses.items.map(item => {
          const active = item.phase === "ACTIVE";
          const date = format.format(new Date(item.endsAt)) + " UTC";
          return (
            <article key={item.id} data-ballot={consent ? undefined : item.id} data-consent={consent ? item.id : undefined} className={styles.record}>
              <p className={styles.category}><Icon size={17} aria-hidden />{practice(`phase.${item.phase}`)}</p>
              <h3 dir="auto">{item.title}</h3>
              <p>{item.consentRevision && <>{practice("revision", { number: item.consentRevision })} · </>}
                {item.choice ? <>{practice(consent ? "recordedResponse" : "recordedVote")} · <b>{practice(`choice.${item.choice}`)}</b></>
                  : practice("noResponse")}
              </p>
              <p className={styles.boundary}>
                <b>{practice(active ? "now" : "fallbackNow")}</b>
                <bdi dir="auto">{active ? item.terms : item.fallback}</bdi>
              </p>
              {active && consent && <p className={styles.terms}><b>{practice("after")}</b> <bdi dir="auto">{item.fallback}</bdi></p>}
              {!active && <p className={styles.terms}><b>{practice(item.phase === "OPEN" ? "proposed" : "previousTerms")}</b>
                <bdi dir="auto">{item.terms}</bdi>
              </p>}
              <p className={styles.sub}>{practice("scheduledEnd")} <time dateTime={item.endsAt}>{date}</time></p>
              <a className={styles.go} href={`${base}/practices?case=${encodeURIComponent(item.id)}`}
                aria-label={t("openDatedRecord", { title: item.title, date })}>
                {t("openRecord")} <ArrowRight size={16} aria-hidden />
              </a>
            </article>
          );
        })}
      </div>
      <Paging day={day} section={section} />
    </section>
  );
}

function ClientRequests({ day, base }: Pick<SectionProps, "day" | "base">) {
  const t = useTranslations("memberDay");
  const locale = useLocale();
  if (day.view !== "today" || !day.requests) return null;
  return (
    <section id="requests" className={styles.trips} data-service-work aria-labelledby="requests-heading">
      <h2 id="requests-heading">{t("clientRequests")}</h2>
      <div className={styles.loads}>
        {!day.requests.items.length && <p>{t("outOfRange")}</p>}
        {day.requests.items.map(item => {
          const context = item.update?.kind === "returned" ? "changesRequested" : "handoffNoteLabel";
          return (
            <a key={item.id} data-request={item.id} className={styles.load}
              href={`${base}/world?batchId=${encodeURIComponent(item.id)}&flowPage=${item.flowPage}`}>
              <span className={styles.sub}>{item.flow} · {item.stage}</span>
              <strong dir="auto">{item.label}</strong>
              <span>{item.requester}{item.units > 1 && " · " + item.units.toLocaleString(locale) + " " + item.unit}</span>
              {item.question && <>
                <b className={styles.requestState}>{t("decisionNeeded")}</b>
                <span dir="auto" className={styles.requestNote}>{holdQuestion(locale, item)}</span>
              </>}
              {item.requestedChange && <>
                <b className={styles.requestState}>{t("reviewChange")}</b>
                <span dir="auto" className={styles.requestNote}>{item.requestedChange}</span>
              </>}
              {(item.update || item.requestedChange) && <>
                <b className={styles.requestState}>{t(context)}</b>
                <span dir="auto" className={styles.requestNote}>{item.update?.note ?? t("missingHandoff")}</span>
              </>}
              {!item.question && !item.update && !item.requestedChange && <b className={styles.requestState}>{t("readyForYou")}</b>}
              <span className={styles.category}>{t("reviewTrip")} <ArrowRight size={16} aria-hidden="true" /></span>
            </a>
          );
        })}
      </div>
      <Paging day={day} section="requests" />
    </section>
  );
}

function ClientFollowup({ day, base }: Pick<SectionProps, "day" | "base">) {
  const t = useTranslations("memberDay");
  const locale = useLocale();
  if (day.view !== "today" || !day.followup) return null;
  const time = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });
  return (
    <section id="followup" className={styles.trips} data-service-followup aria-labelledby="followup-heading">
      <h2 id="followup-heading">{t("clientFollowup")}</h2>
      <div className={styles.loads}>
        {!day.followup.items.length && <p>{t("outOfRange")}</p>}
        {day.followup.items.map(item => {
          const target = item.completedAt && day.starter ? "/today?focus=1&" : "/world?";
          return (
            <a key={item.id} data-followup={item.id} className={styles.load}
              href={`${base}${target}batchId=${encodeURIComponent(item.id)}&flowPage=${item.flowPage}`}>
              <strong dir="auto">{item.requester}</strong>
              <span dir="auto">{item.label}</span>
              <span className={styles.sub}>{item.flow} · {item.stage}</span>
              {item.completedAt ? <>
                <b className={styles.requestState}>{t("completedInternally")}</b>
                {item.received > 1 && <span>{t("completedUnits", { done: item.units, total: item.received, unit: item.unit })}</span>}
                <time dateTime={item.completedAt}>{time.format(new Date(item.completedAt))} UTC</time>
                {item.clientUpdate && <span>{t("clientUpdate")}</span>}
                {item.clientUpdate && !item.clientDecision && <span>{t("noClientDecision")}</span>}
                {item.clientDecision && <b className={styles.requestState}>
                  {item.clientUpdate && `${t("lastClientDecision")} · `}
                  {t(item.clientDecision === "accepted" ? "clientAccepted" : "clientChanges")}
                </b>}
              </> : <>
                <b className={styles.requestState}>{t("changesRequested")}</b>
                <span dir="auto" className={styles.requestNote}>{item.change}</span>
              </>}
              <span className={styles.category}>{t(item.completedAt ? "viewResult" : "findResponsible")}
                <ArrowRight size={16} aria-hidden="true" /></span>
            </a>
          );
        })}
      </div>
      <Paging day={day} section="followup" />
    </section>
  );
}

function HandoffDecisions({ day, base }: Pick<SectionProps, "day" | "base">) {
  const t = useTranslations("memberDay");
  const locale = useLocale();
  if (day.view !== "today" || !day.handoffDecisions?.length) return null;
  const date = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "medium" });
  return (
    <section className={styles.trips} id="handoffs" data-handoff-decisions aria-labelledby="handoff-decisions-title">
      <h2 id="handoff-decisions-title">{t("handoffs")}</h2>
      <div className={styles.loads}>
        {day.handoffDecisions.map((item, index) => {
          const accepted = item.kind === "ACCEPT";
          const reply = item.answeredByMe ? (accepted ? "youAccepted" : "youDeclined") : (accepted ? "theyAccepted" : "theyDeclined");
          const done = item.status === "COMPLETED";
          const focus = item.assignedToMe && !!day.starter && !done;
          const id = encodeURIComponent(item.actionId);
          const target = focus ? "/today?action=" + id : "/actions/" + id + (done ? "#completion" : "");
          const label = t(done ? "viewResult" : focus ? "openFocus" : "openAction");
          const prefix = "handoff-" + index;
          return (
            <article className={styles.record} key={prefix} data-handoff-action={item.actionId} data-decision={item.kind}>
              <strong className={styles.category} id={prefix}>
                {accepted ? <CheckCheck size={16} aria-hidden /> : <ArrowRight size={16} aria-hidden />}
                {t(reply, { peer: item.peer })}
              </strong>
              <time className={styles.sub} dateTime={item.at}>{date.format(new Date(item.at))} UTC</time>
              <h3 dir="auto">{item.title}</h3>
              <p className={styles.boundary}>{done ? t("taskCompleted") : <>
                <b>{item.assignedToMe ? t("assignedToYou") : item.owner ? t("assignedTo", { owner: item.owner }) : t("checkOwner")}</b>
                {t(item.status === "OPEN" ? "open" : "progress")}
                {item.due && <> · <time dateTime={item.due}>{t("due", { date: date.format(new Date(item.due)) + " UTC" })}</time></>}
              </>}</p>
              <div className={styles.entryHead}>
                <a className={styles.go} href={base + target} aria-label={t("handoffLink", { label, number: index + 1, title: item.title })}
                  aria-describedby={prefix}>{label} <ArrowRight size={15} aria-hidden /></a>
                {!done && <a className={styles.go} href={base + "/world?action=" + id}
                  aria-label={t("handoffLink", { label: t("world"), number: index + 1, title: item.title })}
                  aria-describedby={prefix}>{t("world")}</a>}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function AgentQuestions({ day, base }: Pick<SectionProps, "day" | "base">) {
  const t = useTranslations("agentReview");
  const locale = useLocale();
  if (day.view !== "today" || !day.questions) return null;
  const date = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "medium" });
  const { items, revisions: history, earlier, moreRevisions } = day.questions;
  const cards = items.map((item, i) => {
    const original = history.find(r => r.nextStepId === item.stepId)?.stepId;
    return <AgentReviewPair key={item.stepId} base={base} stepId={item.stepId} original={original}
      number={i + 1} className={styles.reviewPair}>
      <a data-question={item.stepId} className={styles.load}
        href={`${base}/today?focus=1&question=${encodeURIComponent(item.stepId)}`}>
        <span className={styles.sub}>{item.name} · <time dateTime={item.askedAt}>{date.format(new Date(item.askedAt))} UTC</time></span>
        <strong dir="auto">{item.title}</strong>
        {!item.canReply && <span>{t("paused")}</span>}
        <span className={styles.category}>{t(original ? "openRevised" : "open", { number: i + 1 })} <ArrowRight size={16} aria-hidden="true" /></span>
      </a>
    </AgentReviewPair>;
  });
  const page = earlier ? pageQuery(day.pages) + "&" : "?";
  const revisions = (earlier ?? history.filter(item => !item.nextStepId)).map((item, i) => (
    <a key={item.stepId} data-revision={item.stepId} data-revision-status={item.status} className={styles.load}
      href={`${base}/today${page}focus=1&question=${encodeURIComponent(item.stepId)}`}>
      <span className={styles.sub}>{item.name} · {t("submission", { number: i + 1 })} · <time dateTime={item.submittedAt}>{date.format(new Date(item.submittedAt))} UTC</time></span>
      <strong dir="auto">{item.title}</strong>
      <span className={styles.category}>{t(`revision.${item.status}`)} <ArrowRight size={16} aria-hidden="true" /></span>
    </a>
  ));
  return <>
    {cards.length > 0 && <section className={styles.trips} data-agent-questions aria-labelledby="agent-questions">
      <h2 id="agent-questions">{t("title")}</h2>
      <div className={styles.loads}>{cards.slice(0, 3)}</div>
      {cards.length > 3 && <details className={styles.questions}>
        <summary>{t("more", { count: cards.length - 3 })}</summary>
        <div className={styles.loads}>{cards.slice(3)}</div>
      </details>}
      {day.questions.more && <p className={styles.sub}>{t("limited")}</p>}
    </section>}
    {(revisions.length > 0 || moreRevisions || earlier) && <section id="reviews" className={styles.trips} data-agent-revisions aria-labelledby="agent-revisions">
      <h2 id="agent-revisions">{t(earlier || moreRevisions ? "archive" : "history")}</h2>
      {earlier && !earlier.length && <p className={styles.sub}>{t("emptyPage")}</p>}
      <div className={styles.loads}>{revisions.slice(0, 3)}</div>
      {revisions.length > 3 && <details className={styles.questions}>
        <summary>{t("more", { count: revisions.length - 3 })}</summary>
        <div className={styles.loads}>{revisions.slice(3)}</div>
      </details>}
      <Paging day={day} section="reviews" />
    </section>}
  </>;
}

function Stock({ day, base }: Pick<SectionProps, "day" | "base">) {
  const t = useTranslations("memberDay");
  const locale = useLocale();
  if (day.view !== "today" || !day.stock) return null;
  return (
    <section id="stock" className={styles.trips} data-stock-work aria-labelledby="stock-heading">
      <h2 id="stock-heading">{t("stockAtStage")}</h2>
      <div className={styles.loads}>
        {!day.stock.items.length && <p>{t("outOfRange")}</p>}
        {day.stock.items.map(lot => {
          const focus = lot.question && day.starter;
          const target = focus ? "/today?focus=1&" : "/world?";
          return (
            <a key={lot.id} data-stock={lot.id} className={styles.load}
              href={`${base}${target}batchId=${encodeURIComponent(lot.id)}&flowPage=${lot.flowPage}`}>
              <span className={styles.sub}>{lot.flow} · {lot.stage}{lot.shared && " · " + t("sharedStage")}</span>
              <strong dir="auto">{lot.label}</strong>
              <LotReference batchId={lot.id} />
              <span>{lot.units.toLocaleString(locale)} {lot.unit} · {lot.supplier}</span>
              <b className={styles.requestState}>{t(lot.question ? "stockHeld" : "stockReady")}</b>
              {lot.question && <span dir="auto" className={styles.requestNote}>{holdQuestion(locale, lot)}</span>}
              <span className={styles.category}>{t(focus ? "reviewFocus" : "reviewTrip")} <ArrowRight size={16} aria-hidden="true" /></span>
            </a>
          );
        })}
      </div>
      <Paging day={day} section="stock" />
    </section>
  );
}

function Deliveries({ day, base, checked }: SectionProps) {
  const t = useTranslations("memberDay");
  const locale = useLocale();
  if (day.view !== "today" || !day.deliveries) return null;
  const eta = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });
  return (
    <section id="trips" className={styles.trips} data-role-deliveries aria-labelledby="transit-heading">
      <h2 id="transit-heading">{t("inTransit")}</h2>
      <p className={styles.sub}>{t("roleDeliveries")}</p>
      <div className={styles.loads}>
        {!day.deliveries.items.length && <p>{t("outOfRange")}</p>}
        {day.deliveries.items.map(trip => {
          const late = trip.eta <= checked;
          return (
            <a key={trip.id} data-trip={trip.id} className={styles.load}
              href={`${base}/world?batchId=${encodeURIComponent(trip.id)}&flowPage=${trip.flowPage}`}>
              <time className={late ? styles.late : styles.sub} dateTime={trip.eta}>
                {t(late ? "etaPassed" : "eta", { date: eta.format(new Date(trip.eta)) })} UTC
              </time>
              <strong dir="auto">{t(trip.direction, { party: trip.party })}</strong>
              <span>{trip.units.toLocaleString(locale)} {trip.unit}{trip.carrier && " · " + trip.carrier}</span>
              <span dir="auto">{trip.label}</span>
              <LotReference batchId={trip.id} />
              {trip.direction === "outbound" && <span dir="auto">{t("inbound", { party: trip.supplier })}</span>}
              <span className={styles.sub}>{trip.flow} · {trip.stage}</span>
              <span className={styles.category}>{t("reviewTrip")} <ArrowRight size={16} aria-hidden="true" /></span>
            </a>
          );
        })}
      </div>
      <Paging day={day} section="trips" />
    </section>
  );
}

function DispatchHistory({ day, base, section }: Pick<SectionProps, "day" | "base"> & { section: "confirmed" | "untracked" }) {
  const t = useTranslations("memberDay");
  const locale = useLocale();
  const history = day[section];
  if (day.view !== "today" || !history) return null;
  const untracked = section === "untracked";
  const heading = section + "-heading";
  const date = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });
  const target = day.starter ? "/today?focus=1&" : "/world?";
  return (
    <section id={section} className={styles.trips} aria-labelledby={heading}
      data-confirmed-deliveries={!untracked || undefined} data-untracked-dispatches={untracked || undefined}>
      <h2 id={heading}>{t(untracked ? "untrackedDispatches" : "confirmedDeliveries")}</h2>
      <p className={styles.sub}>{t(untracked ? "noReceipt" : "oneShipment")}</p>
      <div className={styles.loads}>
        {!history.items.length && <p>{t("outOfRange")}</p>}
        {history.items.map(item => {
          const stamp = "dispatchedAt" in item ? item.dispatchedAt
            : "proofRecordedAt" in item ? item.proofRecordedAt : item.arrivedAt;
          return <a key={item.id} data-confirmed={untracked ? undefined : item.id} data-untracked={untracked ? item.id : undefined}
            className={styles.load}
            href={`${base}${target}batchId=${encodeURIComponent(item.id)}&flowPage=${item.flowPage}`}>
            <time className={styles.sub} dateTime={stamp}>{untracked && t("dispatched") + " · "}
              {"proofRecordedAt" in item && t("dispatchProof") + " · "}{date.format(new Date(stamp))} UTC
            </time>
            <strong dir="auto">{"destination" in item ? t("outbound", { party: item.destination }) : item.label}</strong>
            <span>{item.units.toLocaleString(locale)} {item.unit}{"carrier" in item && item.carrier && " · " + item.carrier}</span>
            {item.scrap > 0 && <span>{t("productionLoss", { amount: item.scrap.toLocaleString(locale) + " " + item.unit })}</span>}
            {"destination" in item && <span dir="auto">{item.label}</span>}
            <LotReference batchId={item.id} />
            <span dir="auto">{t("inbound", { party: item.supplier })}</span>
            <span className={styles.sub}>{item.flow} · {item.stage}</span>
            {"shortageOpen" in item && item.shortageOpen && <b className={styles.requestState}>{t("shortageOpen")}</b>}
            <span className={styles.category}>{t(untracked ? "viewDispatch" : "viewConfirmation")} <ArrowRight size={16} aria-hidden="true" /></span>
          </a>;
        })}
      </div>
      <Paging day={day} section={section} />
    </section>
  );
}

function Work({ day, base, checked }: SectionProps) {
  const t = useTranslations("memberDay");
  const locale = useLocale();
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const team = day.view === "team";
  return (
    <section id="work" data-work-list className={styles.column}>
      <h2>{t(team ? "sharedTasks" : "myTasks")} <span>{day.workTotal}</span></h2>
      <div className={styles.sheet}>
        {day.tasks.length === 0 && <p>{t(day.pages.work > 1 ? "outOfRange" : team ? "noWork" : "myNoWork")}</p>}
        {day.tasks.map(task => {
          const overdue = task.due && task.due.slice(0, 10) < checked.slice(0, 10);
          return (
            <a key={task.id} data-work={task.id} href={`${base}/actions/${encodeURIComponent(task.id)}`} className={styles.task}>
              <div>
                <strong>{task.title}</strong>
                {task.circleName && <p className={styles.circle}>{task.circleName}</p>}
                <p className={styles.sub}>{team && <>{task.owner ?? t("unknown")} · </>}{t(task.status === "OPEN" ? "open" : "progress")}</p>
                {task.due && <time className={overdue ? styles.late : styles.sub} dateTime={task.due}>
                  {t(overdue ? "late" : "due", { date: date.format(new Date(task.due)) })}
                </time>}
              </div>
              <ChevronRight size={16} aria-hidden="true" />
            </a>
          );
        })}
        <Paging day={day} section="work" />
        <a className={styles.go} href={`${base}/actions?status=OPEN&status=IN_PROGRESS&scope=${team ? "workspace" : "assigned"}&sort=due_asc`}>
          {t("openWork")} <ArrowRight size={16} aria-hidden="true" />
        </a>
      </div>
      {(team || day.commitments) && <p className={styles.helper}>{t(team ? "teamNote" : "personalNote")}</p>}
    </section>
  );
}

type Props = { day: MemberDay; workspaceId: string; base: string; world?: boolean };
export function DayPanel({ day, workspaceId, base, world }: Props) {
  const t = useTranslations("memberDay");
  const locale = useLocale();
  const team = day.view === "team";
  const [checked, setChecked] = useState<string | null | undefined>(day.now);
  const [printing, setPrinting] = useState(false);
  const [ready, setReady] = useState(false);
  const busy = useRef<AbortController | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const verify = useCallback(async (print: boolean) => {
    if (busy.current && !print) return;
    busy.current?.abort();
    const controller = new AbortController();
    busy.current = controller;
    if (print) setPrinting(true);
    // Retire a slow snapshot at the usual deadline. A large feedback
    // history can still finish verification without forcing a full reload.
    const hasHistory = Boolean(day.questions?.moreRevisions || day.questions?.earlier);
    const retire = hasHistory && setTimeout(() => {
      if (busy.current === controller) setChecked(undefined);
    }, 12_000);
    const timeout = setTimeout(() => controller.abort(), hasHistory ? 30_000 : 12_000);
    const value = await verifyDay(day, workspaceId, controller.signal);
    if (retire) clearTimeout(retire);
    clearTimeout(timeout);
    if (busy.current !== controller) return;
    busy.current = null;
    flushSync(() => setChecked(value));
    try {
      if (value && print && team && container.current) await printVerifiedHandoff(container.current);
    } finally {
      setPrinting(false);
    }
  }, [day, workspaceId, team]);

  useEffect(() => {
    setReady(true);
    const focus = () => { if (!document.hidden) void verify(false); };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) focus(); };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    window.addEventListener("pageshow", restore);
    const deadline = Date.now() + (nextDeadline(day) - Date.parse(day.now));
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const delay = deadline - Date.now();
      if (delay > 0) timer = setTimeout(tick, Math.min(delay, 2_147_000_000));
      else {
        busy.current?.abort();
        busy.current = null;
        setChecked(null);
      }
    };
    if (Number.isFinite(deadline)) tick();
    return () => {
      clearTimeout(timer);
      busy.current?.abort();
      busy.current = null;
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
      window.removeEventListener("pageshow", restore);
    };
  }, [day, verify]);

  const current = `${base}/${day.view}`;
  const workFirst = !team && !day.total && day.workTotal > 0;
  const pending = day.total > 0 || day.workTotal > 0;
  const hasWork = day.workTotal || day.incomingHandoff || day.handoffDecisions || day.questions || day.deliveries || day.requests || day.stock || day.shiftStops;
  if (checked === undefined) return <p role="status">{t("checking")}</p>;
  if (!checked) return <p className="form-message form-message-error" role="alert">
    {t("stale")} <a href={current + pageQuery(day.pages)} className="nr-link">{t("reload")}</a>
  </p>;
  // Use the same compact UTC style as the records. The long Spanish
  // date/time separator differs across the server and browser ICU releases.
  const date = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });
  return (
    <div ref={container} data-member-day={day.view} data-ready={ready} className={styles.root}>
      {team && <p className={styles.printInstructions} data-print-instructions>{t("printInstructions")}</p>}
      {!team && <p className={styles.printOnly}>{t("privatePrint")}</p>}
      <div className={team ? styles.shared : styles.personal}>
        <header className={styles.header}>
          <div>
            <h1>{t(day.view)}</h1>
            <p className={styles.sub}>{t("checked")} <time dateTime={checked}>{date.format(new Date(checked))} UTC</time></p>
          </div>
          <div className={styles.commands}>
            {team ? (
              <button type="button" onClick={() => void verify(true)} disabled={!ready || printing} data-print-team>
                <Printer size={16} aria-hidden="true" />{t(printing ? "checking" : "print")}
              </button>
            ) : (
              <>
                {day.starter && day.workTotal > 0 && <a className={styles.primary} data-focus-link href={base + "/today?focus=1"}>{t("focusTasks")}</a>}
                {day.starter && <a className={hasWork ? styles.secondary : styles.primary} data-start-work href={base + "/today?start=1"}>{t("start")}</a>}
                <a className={styles.secondary} href={base + "/add?kind=action"}><Plus size={16} aria-hidden="true" />{t("newAction")}</a>
                {day.commitments && <a className={day.starter ? styles.secondary : styles.primary} href={base + "/actions/commitments"}><HandHeart size={16} aria-hidden="true" />{t("offer")}</a>}
              </>
            )}
          </div>
        </header>
        <nav className={styles.tabs} aria-label={t("views")}>
          <a aria-current={!team ? "page" : undefined} href={base + "/today"}>{t("today")}</a>
          <a aria-current={team ? "page" : undefined} href={base + "/team"}>{t("team")}</a>
          {world && <a href={base + "/world"}>{t("world")}</a>}
          {day.practices && <a href={base + "/practices"}>{t("practices")}</a>}
          {day.practices && <a href={base + "/practices/find"}>{t("find")}</a>}
          {!team && day.handoffDecisions && pending && <a href="#handoffs">{t("handoffs")}</a>}
          {!team && day.consents && pending && <a href="#consents">{t("myConsents")}</a>}
          {!team && day.votes && pending && <a href="#votes">{t("myVotes")}</a>}
          {!team && day.untracked && pending && <a href="#untracked">{t("untrackedDispatches")}</a>}
          {!team && day.confirmed && pending && <a href="#confirmed">{t("confirmedDeliveries")}</a>}
          {!team && day.followup && pending && <a href="#followup">{t("clientFollowup")}</a>}
          <a aria-label={t("reload")} title={t("reload")} href={current + pageQuery(day.pages)}><RefreshCw size={16} aria-hidden="true" /></a>
        </nav>
        <ShiftChanges day={day} base={base} />
        {!team && day.incomingHandoff && (
          <section className={styles.handoff} data-handoff-notice>
            <div>
              <h2>{t("handoffTitle")}</h2>
              <p>{t("handoffNote")}</p>
            </div>
            <a className={styles.primary} data-review-handoffs href={base + "/world"}>
              {t("reviewHandoffs")} <ArrowRight size={16} aria-hidden="true" />
            </a>
          </section>
        )}
        <AgentQuestions day={day} base={base} />
        <ClientRequests day={day} base={base} />
        <Stock day={day} base={base} />
        {!team && world && day.starter && (day.stock || day.confirmed || day.untracked || day.deliveries) &&
          <LotLookup workspaceId={workspaceId} memberId={day.starter.memberId} base={base} />}
        <Deliveries day={day} base={base} checked={checked} />
        {!pending && <HandoffDecisions day={day} base={base} />}
        {!pending && <MyResponses section="consents" day={day} base={base} />}
        {!pending && <MyResponses section="votes" day={day} base={base} />}
        {!pending && <ClientFollowup day={day} base={base} />}
        {!pending && <DispatchHistory section="untracked" day={day} base={base} />}
        {!pending && <DispatchHistory section="confirmed" day={day} base={base} />}
        <p className={styles.printOnly}>{t("paper", { records: day.rows.length, total: day.total, work: day.tasks.length, workTotal: day.workTotal })}</p>
        <div className={styles.columns}>
          {workFirst && <Work day={day} base={base} checked={checked} />}
          <section id="page" className={styles.column}>
            <h2>{t(team ? "coverage" : "personal")} <span>{day.total}</span></h2>
            {day.rows.length ? day.rows.map(row => <Summary row={row} key={row.kind + row.id} base={base} />) : (
              <div className={styles.empty}>
                <ClipboardList size={24} aria-hidden="true" />
                <p>{t(day.pages.page > 1 ? "outOfRange" : day.incomingHandoff || day.shiftStops ? "nothingElse"
                  : !day.practices && (team || !day.commitments) ? "notEnabled" : team ? "noRecords" : "nothing")}</p>
                {day.practices && <a className={styles.go} href={base + "/practices"}>{t("past")} <ArrowRight size={15} aria-hidden="true" /></a>}
              </div>
            )}
            <Paging day={day} section="page" />
          </section>
          {!workFirst && <Work day={day} base={base} checked={checked} />}
        </div>
        {pending && <HandoffDecisions day={day} base={base} />}
        {pending && <MyResponses section="consents" day={day} base={base} />}
        {pending && <MyResponses section="votes" day={day} base={base} />}
        {pending && <ClientFollowup day={day} base={base} />}
        {pending && <DispatchHistory section="untracked" day={day} base={base} />}
        {pending && <DispatchHistory section="confirmed" day={day} base={base} />}
      </div>
    </div>
  );
}
