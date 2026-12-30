import type { WorldTask } from "@corgtex/domain";
import { ArrowUpRight, Bot, MapPin, Vote } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { hasNewerReply, requestPath } from "./world/client-reply";
import { ClientReplyNotice } from "./world/ClientReplyNotice";
import { LotReference } from "./world/LotReference";
import { holdQuestion } from "./world/hold";
import styles from "./TaskSources.module.css";

type Link = NonNullable<WorldTask["batches"]>[number];
type Stock = NonNullable<Link["stock"]>;
type Service = NonNullable<Link["service"]>;

type Sources = Partial<Pick<WorldTask, "batches" | "batchRevision" | "proposal" | "practiceRevision">>;
export type ResultSources = { expectedBatchRevision?: string; expectedProposalRevision?: string; expectedPracticeRevision?: string };

// Save the same visible revisions on first input and on deliberate review.
// Never replace them with the latest values at submission time.
export function resultSources(task?: Sources): ResultSources {
  return {
    expectedBatchRevision: task?.batchRevision, expectedProposalRevision: task?.proposal?.revision,
    expectedPracticeRevision: task?.practiceRevision,
  };
}

export function sourceChangeMessage(saved?: ResultSources, task?: Sources) {
  const proposal = saved?.expectedProposalRevision !== task?.proposal?.revision;
  if (saved?.expectedPracticeRevision !== task?.practiceRevision) return "resultPracticeChanged";
  if (saved?.expectedBatchRevision !== task?.batchRevision) {
    if (proposal) return "resultSourcesChanged";
    return task?.batches?.some(link => link.service) ? "resultRequestChanged" : "resultBatchChanged";
  }
  return proposal ? "resultProposalChanged" : undefined;
}

function ServiceProgress({ service, newer }: { service: Service; newer: boolean }) {
  const world = useTranslations("world");
  const day = useTranslations("memberDay");
  const locale = useLocale();
  const { status, stage, serviceUpdate, requestedChange } = service;
  const returned = serviceUpdate?.kind === "returned";
  const label = status === "held" ? world("paused") :
    status === "rejected" ? world("rejected") :
    status === "shipped" ? day("completedInternally") :
    returned ? day("changesRequested") : world("inProgress");
  return <span className={styles.progress} data-held={status === "held" || returned || undefined} data-newer-reply={newer || undefined}>
    <strong>{label}</strong>
    <bdi>{stage}</bdi>
    {service.question && <span dir="auto">{holdQuestion(locale, service)}</span>}
    {requestedChange && <span><strong>{day("reviewChange")}</strong><bdi>{requestedChange}</bdi></span>}
    {returned && <span dir="auto">
      {status === "held" && <strong>{day("changesRequested")}</strong>}
      {serviceUpdate.note}
    </span>}
    {!returned && (serviceUpdate || requestedChange) && <span>
      <strong>{day("handoffNoteLabel")}</strong>
      <bdi>{serviceUpdate?.note ?? day("missingHandoff")}</bdi>
    </span>}
    {status === "shipped" && (service.clientReplyAt
      ? <ClientReplyNotice recordedAt={service.clientReplyAt} version={service.version} newer={newer} />
      : <span>{day("internalResult")}</span>)}
  </span>;
}

function OrderProgress({ order }: { order: NonNullable<Stock["order"]> }) {
  const t = useTranslations("world");
  const count = useFormatter().number;
  const { received, held, scrap, shipped, delivered, inTransit } = order;
  if (!scrap && !shipped) return null;
  const untracked = shipped - delivered - inTransit;
  return <span className={styles.totals}>
    <span>{t("inProgress")} <b>{count(received - held - scrap - shipped)}</b></span>
    {scrap > 0 && <span>{t("lost")} <b>{count(scrap)}</b></span>}
    {shipped > 0 && <>
      <span className={styles.shipped}>{t("shipped")} <b>{count(shipped)}</b></span>
      <span>{t("delivered")} <b>{count(delivered)}</b></span>
      {inTransit > 0 && <span>{t("transit")} <b>{count(inTransit)}</b></span>}
      {untracked > 0 && <span>{t("noTrack")} <b>{count(untracked)}</b></span>}
    </>}
  </span>;
}

function ReceiptProgress({ stock, inbound }: { stock: Stock; inbound: Link["inbound"] }) {
  const world = useTranslations("world");
  const count = useFormatter().number;
  const { order, unit } = stock;
  const status = inbound?.due ? world("duePart", { count: `${count(inbound.due)} ${unit}` })
    : inbound && !order ? world("receivedStatus") : undefined;
  return <>
    {order && <span className={styles.progress} data-order-balance data-held={order.held > 0 || undefined}>
      <strong>{world("arrivedPart", { count: count(order.received), expected: count(order.expected), unit })}</strong>
      {world("orderHeld", { count: count(order.held), unit })}
      <OrderProgress order={order} />
    </span>}
    {(inbound?.carrier || status) && <span className={styles.inbound}>
      {inbound?.carrier && <bdi>{inbound.carrier}</bdi>}
      {inbound?.carrier && status && " · "}{status}
    </span>}
  </>;
}

function StockProgress({ stock }: { stock: Stock }) {
  const world = useTranslations("world");
  const day = useTranslations("memberDay");
  const format = useFormatter();
  if (stock.status === "incoming") return null;
  const decision = stock.decision;
  const status = stock.status === "held" ? world("paused") :
    stock.status === "rejected" ? world("rejected") :
    stock.status === "shipped" ? world(stock.tracked ? (stock.delivered ? "delivered" : "transit") : stock.delivered ? "documented" : "untracked") :
    decision ? day(decision.kind === "release" ? "stockReleased" : "stockRework") : world("inProgress");
  return <span className={styles.progress} data-held={stock.status === "held" || undefined}>
    {stock.order && <strong>{world("finalLot")}</strong>}
    <strong>{status}{stock.units > 0 && <> · {format.number(stock.units)} <bdi>{stock.unit}</bdi></>}</strong>
    <bdi>{stock.stage}</bdi>
    {(stock.question || decision) && <span dir="auto">{stock.question ?? decision?.note}</span>}
  </span>;
}

export function TaskSources({ base, batches, practices, reviews, newTab }: {
  base: string; batches: WorldTask["batches"]; practices: WorldTask["practices"];
  reviews?: WorldTask["reviews"]; newTab?: boolean;
}) {
  const t = useTranslations("actions");
  const day = useTranslations("memberDay");
  const phase = useTranslations("practices.phase");
  const target = newTab ? { target: "_blank", rel: "noopener noreferrer" } : {};
  return <>
    {reviews?.map((review, index) => (
      <a key={review.stepId} data-task-review={review.stepId} className={styles.batch}
        href={base + "/today?focus=1&question=" + encodeURIComponent(review.stepId)} {...target}>
        <Bot size={17} aria-hidden />
        <span><strong dir="auto">{review.name}{reviews.length > 1 && ` · ${index + 1}`}</strong>
          {t(review.answered ? "reviewReceipt" : "reviewDraft")}{newTab && ` (${t("reviewNewTab")})`}</span>
        <ArrowUpRight size={16} aria-hidden />
      </a>
    ))}
    {practices?.map(practice => (
      <a key={practice.caseId} data-task-practice={practice.caseId} className={styles.batch}
        href={base + "/practices?case=" + encodeURIComponent(practice.caseId)} {...target}>
        <Vote size={17} aria-hidden />
        <span><strong dir="auto">{practice.title} · {t("decisionRevision", { number: practice.revision })}</strong>
          {phase(practice.phase)} · {t(newTab ? "checkDecisionTab" : "checkDecision")}</span>
        <ArrowUpRight size={16} aria-hidden />
      </a>
    ))}
    {batches?.flatMap(batch => (batch.service?.replyVersions ?? [undefined]).map(version => {
      const newer = hasNewerReply(batch.service, version);
      return <a key={batch.id + ":" + version} data-task-batch={batch.id} data-task-reply={version} className={styles.batch}
        href={base + requestPath(batch.id, version)}
        {...target}>
        <MapPin size={17} aria-hidden />
        <span><strong dir="auto">{batch.label} · {batch.supplier}</strong>
          {version && <strong>{day("linkedReply", { version })}</strong>}
          {batch.stock && <LotReference batchId={batch.id} />}
          {batch.stock && <ReceiptProgress stock={batch.stock} inbound={batch.inbound} />}
          {batch.service && <ServiceProgress service={batch.service} newer={newer} />}
          {batch.stock && <StockProgress stock={batch.stock} />}
          {newer ? t(newTab ? "checkWithTeamTab" : "checkWithTeam") : t(newTab ? "openInWorldTab" : "openInWorld")}</span>
        <ArrowUpRight size={16} aria-hidden />
      </a>;
    }))}
  </>;
}
