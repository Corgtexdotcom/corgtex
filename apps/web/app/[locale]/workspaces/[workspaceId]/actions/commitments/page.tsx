import { randomUUID } from "node:crypto";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { AppError, getCommitmentThread, listCommitments } from "@corgtex/domain";
import { requirePageActor } from "@/lib/auth";
import { WorkspaceEmptyState, WorkspacePageHeader } from "@/lib/components/ControlPrimitives";
import { CommitmentFeedback, CommitmentForm } from "./CommitmentForm";
import { ProfileName } from "../../today/ProfileName";
import styles from "./thread.module.css";

export const dynamic = "force-dynamic";

export default async function CommitmentsPage({ params, searchParams }: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ page?: string; thread?: string }>;
}) {
  if (process.env.CORGTEX_COMMITMENTS !== "1") notFound();
  const { workspaceId } = await params;
  const actor = await requirePageActor();
  if (actor.kind !== "user" || actor.user.isSupportAccount) notFound();
  if (actor.user.displayName === null) return <ProfileName workspaceId={workspaceId} />;
  const { thread: threadId, page: requestedPage } = await searchParams;
  if (threadId !== undefined && (!threadId || typeof threadId !== "string" || requestedPage !== undefined)) notFound();
  const page = Number(requestedPage ?? 1);
  if (Array.isArray(requestedPage) || !Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(page * 50)) notFound();

  const t = await getTranslations("commitments");
  const locale = await getLocale();
  const actionsHref = `/${locale}/workspaces/${encodeURIComponent(workspaceId)}/actions`;
  const home = `${actionsHref}/commitments`;
  const focused = Boolean(threadId);
  const header = (
    <WorkspacePageHeader
      title={focused ? t("offerDetails") : t("title")}
      description={focused ? t("privateHistory") : t("description")}
      actions={focused
        ? <a className="nr-link" href={home}>{t("allOffers")}</a>
        : <a className="nr-link" href={`${actionsHref}?status=OPEN&scope=workspace`}>{t("back")}</a>}
    />
  );
  const loaded = await (threadId
    ? getCommitmentThread(actor, workspaceId, threadId).then(data => ({ ...data, view: "thread" as const, items: [data.current], hasMore: false }))
    : listCommitments(actor, workspaceId, page).then(data => ({ ...data, view: "list" as const })))
    .catch((error: unknown) => {
      if (error instanceof AppError && (error.status === 403 || error.status === 404)) notFound();
      return null;
    });
  if (!loaded) {
    return (
      <>
        {header}
        <div className="form-message form-message-error" role="alert">
          {t("loadFailed")} <a href={threadId ? `?thread=${encodeURIComponent(threadId)}` : `?page=${page}`}>{focused ? t("reloadOffer") : t("reload")}</a>
        </div>
      </>
    );
  }

  const { items, memberId, hasMore, members, work: workByAction } = loaded;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
  const counts = new Map<string, number>();
  for (const { user } of members) {
    const key = user.displayName?.trim().toLowerCase();
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const names = new Map(members.map(({ id, user }) => {
    const label = user.displayName?.trim();
    const duplicate = label && (counts.get(label.toLowerCase()) ?? 0) > 1;
    return [id, duplicate && user.email ? `${label} (${user.email})` : label || user.email];
  }));
  const name = (id: string) => id === memberId ? t("you") : names.get(id) ?? t("inactive");
  const partners = members.filter(({ id }) => id !== memberId);
  type Item = typeof items[number];
  const open = (item: Item) => item.kind === "OFFER" || item.kind === "COUNTER";
  const paused = (item: Item) => open(item) && (!names.has(item.ownerMemberId) || !names.has(item.partnerMemberId));
  const ready = (item: Item) => open(item) && !paused(item);
  const groups = [
    { title: t("yourTurn"), rows: items.filter(item => ready(item) && item.actorMemberId !== memberId) },
    { title: t("waiting"), rows: items.filter(item => ready(item) && item.actorMemberId === memberId) },
    { title: t("paused"), rows: items.filter(paused) },
    { title: t("closed"), rows: items.filter(item => !open(item)) },
  ];

  function label(item: Item) {
    return item.kind === "ACCEPT" ? t("acceptedTerms") : open(item) ? t("currentTerms") : t("closedTerms");
  }

  function nextStep(item: Item) {
    if (paused(item)) return t("pausedHint");
    if (!open(item)) return t("noNewWork");
    return t("awaitReply", { name: name(item.ownerMemberId === memberId ? item.partnerMemberId : item.ownerMemberId) });
  }

  function thread(item: Item) {
    const target = { workspaceId, memberId, threadId: item.threadId, version: item.version };
    const owner = name(item.ownerMemberId);
    const participant = name(item.partnerMemberId);
    const work = item.actionId ? workByAction.get(item.actionId) : undefined;
    const canReply = ready(item) && item.actorMemberId !== memberId;
    return (
      <article className="item" key={`${item.threadId}-${item.version}`} style={{ overflowWrap: "anywhere" }}
        data-commitment-thread={item.threadId} data-version={item.version} data-kind={item.kind}>
        <div className="nr-work-item-card">
          <div className="actions-inline">
            <span className="tag">{t(`status.${item.kind}`)}</span>
            <span className="nr-meta">
              {(!canReply || focused) && <>{t("revision", { version: item.version, author: name(item.actorMemberId) })} ·{" "}</>}
              <time dateTime={item.createdAt.toISOString()}>{date.format(item.createdAt)} UTC</time>
            </span>
          </div>
          {focused ? <h2 className="ws-section-title">{item.title}</h2>
            : <h3 className="nr-work-item-card-title font-semibold">{item.title}</h3>}
          <div className="nr-item-meta">{t(open(item) ? "parties" : "originalParties", { owner, partner: participant })}</div>
          {focused && <strong className={styles.label}>{label(item)}</strong>}
          <p data-commitment-terms="" className="whitespace-pre-wrap">{item.terms}</p>
          {focused && !canReply && item.kind !== "ACCEPT" ? <p data-commitment-step="" className={styles.step}>{nextStep(item)}</p>
            : paused(item) && <p className="nr-item-meta">{t("pausedHint")}</p>}
          {item.actionId && (
            <>
              <p className="nr-item-meta">{t("snapshot")}</p>
              <div className={styles.work} data-commitment-step="">
                {work ? <>
                  <strong>{t(`workStatus.${work.status}`)}</strong>
                  <span>{work.assignee ? t("assignedTo", { name: work.assignee }) : t("noAssignee")}</span>
                </> : <span>{t("checkAction")}</span>}
                <a className="nr-link" href={`${actionsHref}/${encodeURIComponent(item.actionId)}${work?.hasResult ? "#completion" : ""}`}>
                  {work?.hasResult ? t("viewResult") : t("openAction")}
                </a>
              </div>
            </>
          )}
          {canReply && <CommitmentForm {...target} kind="REPLY" owner={owner} requestId={randomUUID()} />}
          {open(item) && !canReply && (
            <CommitmentForm {...target} kind={item.actorMemberId === memberId ? "WITHDRAW" : "DECLINE"} requestId={randomUUID()} />
          )}
          {!focused && <a data-commitment-history="" className="nr-link" href={`?thread=${encodeURIComponent(item.threadId)}`}>{t("viewHistory")}</a>}
        </div>
      </article>
    );
  }

  const withFeedback = (content: ReactNode) => (
    <>
      {header}
      <CommitmentFeedback key={`${workspaceId}-${memberId}-${threadId ?? page}`} actionsHref={actionsHref} focused={focused}>
        {content}
      </CommitmentFeedback>
    </>
  );

  if (loaded.view === "thread") {
    const { current, history } = loaded;
    const lastProposal = open(current) ? current.version : current.version - 1;
    return withFeedback(
        <div className={styles.thread}>
          {thread(current)}
          <section className="item">
            <h2 id="offer-history" tabIndex={-1} className="ws-section-title">{t("historyTitle")}</h2>
            <ol className={styles.history} data-commitment-history="">
              {history.map(turn => (
                <li key={turn.version} data-version={turn.version} aria-current={turn.version === current.version ? "step" : undefined}>
                  <div className={styles.meta}>
                    <strong>{t("revision", { version: turn.version, author: name(turn.actorMemberId) })}</strong>
                    <time dateTime={turn.createdAt.toISOString()}>{date.format(turn.createdAt)} UTC</time>
                  </div>
                  {open(turn) ? (
                    <>
                      <p className="nr-item-meta">{t(`status.${turn.kind}`)} · {turn.version === lastProposal ? label(current) : t("earlierTerms")}</p>
                      <p className="whitespace-pre-wrap">{turn.terms}</p>
                    </>
                  ) : <p>{t(turn.kind === "ACCEPT" ? "acceptedVersion" : turn.kind === "DECLINE" ? "declinedVersion" : "withdrawnVersion",
                    { version: turn.version - 1 })}</p>}
                </li>
              ))}
            </ol>
          </section>
        </div>
    );
  }

  return withFeedback(
      <div className="ws-section grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(16rem,1fr)_minmax(0,1.6fr)]" style={{ display: "grid" }}>
        <section className="item min-w-0">
          <h2 className="ws-section-title">{t("offerTitle")}</h2>
          {!partners.length ? <p className="muted">{t("noPartners")}</p> : (
            <CommitmentForm workspaceId={workspaceId} memberId={memberId} requestId={randomUUID()} kind="OFFER">
              <label className="min-w-0">
                {t("partner")}
                <select name="partnerMemberId" required defaultValue="">
                  <option value="" disabled>{t("select")}</option>
                  {partners.map(({ id, user }) => (
                    <option value={id} key={id}>{user.displayName ? `${user.displayName} (${user.email})` : user.email}</option>
                  ))}
                </select>
              </label>
              <label>
                {t("work")}
                <input name="title" required maxLength={160} />
              </label>
              <label>
                {t("terms")}
                <span className="nr-item-meta">{t("when")}</span>
                <textarea name="terms" required maxLength={2000} rows={4} placeholder={t("example")} />
              </label>
              <p className="nr-item-meta">{t("ownerHint")}</p>
            </CommitmentForm>
          )}
        </section>
        <div className={groups[0].rows.length ? "stack min-w-0 order-first lg:order-last" : "stack min-w-0"}>
          {!items.length && page === 1 && <WorkspaceEmptyState title={t("empty")} description={t("emptyHint")} />}
          {!items.length && page > 1 && <p className="muted">{t("end")}</p>}
          {groups.map(({ title, rows }) => rows.length > 0 && (
            <section key={title} className="min-w-0">
              <h2 className="ws-section-title">{title} ({rows.length})</h2>
              <div className="stack">{rows.map(thread)}</div>
            </section>
          ))}
          {(hasMore || page > 1) && (
            <nav className="actions-inline" aria-label={t("pages")}>
              {page > 1 && <a className="nr-link" href={`?page=${page - 1}`}>{t("previous")}</a>}
              {hasMore && <a className="nr-link" href={`?page=${page + 1}`}>{t("next")}</a>}
            </nav>
          )}
        </div>
      </div>
  );
}
