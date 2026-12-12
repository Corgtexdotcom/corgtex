import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { AppError, listCommitments, requireWorkspaceMembership } from "@corgtex/domain";
import { prisma } from "@corgtex/shared";
import { requirePageActor } from "@/lib/auth";
import { WorkspaceEmptyState, WorkspacePageHeader } from "@/lib/components/ControlPrimitives";
import { CommitmentForm } from "./CommitmentForm";

export const dynamic = "force-dynamic";

export default async function CommitmentsPage({ params, searchParams }: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  if (process.env.CORGTEX_COMMITMENTS !== "1") notFound();
  const { workspaceId } = await params;
  const actor = await requirePageActor();
  const membership = await requireWorkspaceMembership({ actor, workspaceId });
  if (actor.kind !== "user" || !membership || membership.id === "global-operator") notFound();
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true } });
  if (!workspace || workspace.slug === "jnj-demo") notFound();

  const t = await getTranslations("commitments");
  const actionsHref = `/workspaces/${encodeURIComponent(workspaceId)}/actions`;
  const header = (
    <WorkspacePageHeader
      title={t("title")}
      description={t("description")}
      actions={<a className="nr-link" href={`${actionsHref}?status=OPEN&scope=workspace`}>{t("back")}</a>}
    />
  );
  const page = Number((await searchParams).page || "1");
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(page * 50)) notFound();
  const loaded = await listCommitments(actor, workspaceId, page)
    .catch((error: unknown) => {
      if (error instanceof AppError && (error.status === 403 || error.status === 404)) notFound();
      return null;
    });
  if (!loaded) {
    return (
      <>
        {header}
        <div className="form-message form-message-error" role="alert">
          {t("loadFailed")} <a href={`${actionsHref}/commitments`}>{t("reload")}</a>
        </div>
      </>
    );
  }

  const { items, memberId, hasMore, members } = loaded;
  const locale = await getLocale();
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
  const counts = new Map<string, number>();
  for (const { user } of members) {
    const key = user.displayName?.trim().toLowerCase();
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const names = new Map(members.map(({ id, user }) => {
    const label = user.displayName?.trim();
    const duplicate = label && (counts.get(label.toLowerCase()) ?? 0) > 1;
    return [id, duplicate ? `${label} (${user.email})` : label || user.email];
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

  function thread(item: Item) {
    const target = { workspaceId, threadId: item.threadId, version: item.version };
    const owner = name(item.ownerMemberId);
    const participant = name(item.partnerMemberId);
    const canReply = ready(item) && item.actorMemberId !== memberId;
    return (
      <article className="item" key={`${item.threadId}-${item.version}`} style={{ overflowWrap: "anywhere" }}>
        <div className="nr-work-item-card">
          <div className="actions-inline">
            <span className="tag">{t(`status.${item.kind}`)}</span>
            <span className="nr-meta">
              {t("revision", { version: item.version, author: name(item.actorMemberId) })} ·{" "}
              <time dateTime={item.createdAt.toISOString()}>{date.format(item.createdAt)} UTC</time>
            </span>
          </div>
          <h3 className="nr-work-item-card-title font-semibold">{item.title}</h3>
          <div className="nr-item-meta">{t("parties", { owner, partner: participant })}</div>
          <p className="whitespace-pre-wrap">{item.terms}</p>
          {paused(item) && <p className="nr-item-meta">{t("pausedHint")}</p>}
          {item.actionId && (
            <>
              <p className="nr-item-meta">{t("snapshot")}</p>
              <a className="nr-link" href={`${actionsHref}/${encodeURIComponent(item.actionId)}`}>{t("openAction")}</a>
            </>
          )}
          {canReply && (
            <>
              <p className="nr-item-meta">{t("publish", { owner })}</p>
              <div className="actions-inline">
                <CommitmentForm {...target} kind="ACCEPT" requestId={randomUUID()} />
                <CommitmentForm {...target} kind="DECLINE" requestId={randomUUID()} />
              </div>
              <details>
                <summary className="nr-link cursor-pointer">{t("counter")}</summary>
                <CommitmentForm {...target} kind="COUNTER" requestId={randomUUID()}>
                  <label>
                    {t("newTerms")}
                    <span className="nr-item-meta">{t("when")}</span>
                    <textarea name="terms" required maxLength={2000} rows={4} defaultValue={item.terms} />
                  </label>
                  <p className="nr-item-meta">{t("counterHint")}</p>
                </CommitmentForm>
              </details>
            </>
          )}
          {ready(item) && !canReply && (
            <CommitmentForm {...target} kind="WITHDRAW" requestId={randomUUID()} />
          )}
        </div>
      </article>
    );
  }

  return (
    <>
      {header}
      <div className="ws-section grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(16rem,1fr)_minmax(0,1.6fr)]" style={{ display: "grid" }}>
        <section className="item min-w-0">
          <h2 className="ws-section-title">{t("offerTitle")}</h2>
          {!partners.length ? <p className="muted">{t("noPartners")}</p> : (
            <CommitmentForm workspaceId={workspaceId} requestId={randomUUID()} kind="OFFER">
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
    </>
  );
}
