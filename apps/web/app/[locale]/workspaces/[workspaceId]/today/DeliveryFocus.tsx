"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { LotReference } from "@/components/world/LotReference";
import { holdQuestion } from "@/components/world/hold";
import { ShipmentShortage } from "@/components/world/ShipmentShortage";
import { BatchWorkLinks } from "@/components/world/BatchWorkLinks";
import { ReplyFollowUp } from "@/components/world/ReplyFollowUp";
import { ServiceResultNotes } from "@/components/world/ServiceResultNotes";
import { watchVisiblePage } from "@/components/world/revalidate";
import { focusCopy } from "./focus-copy";
import { loadFocusDelivery, type DeliverySelection } from "./focus-delivery";
import styles from "./focus.module.css";

type Delivery = Awaited<ReturnType<typeof loadFocusDelivery>>;

function Estimate({ label, value }: { label: string; value: string }) {
  const locale = useLocale();
  return <div><dt>{label}</dt><dd><time dateTime={value}>{new Date(value).toLocaleString(locale, {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  })}</time></dd></div>;
}

type Trip = Extract<Delivery, { direction: "inbound" | "outbound" }>;

function HeldLots({ holds, unit, worldLink, focusLink, paged, siblings }: {
  holds: NonNullable<Trip["holds"]>; unit: string; worldLink: (id: string) => string; focusLink: string; paged: boolean;
  siblings: boolean;
}) {
  const locale = useLocale();
  const t = focusCopy(locale).delivery;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Only move focus after navigating the list, never on a background refresh.
    if (paged && document.activeElement === document.body) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "start" });
    }
  }, [paged]);
  return <section className={styles.holds} aria-labelledby="held-lots">
    <h2 id="held-lots" tabIndex={-1} ref={heading}>{siblings ? t.otherHolds : t.onHold} · {holds.units.toLocaleString(locale)} {unit}</h2>
    {siblings && <p>{t.sameDelivery}</p>}
    {holds.items.map(lot => <a key={lot.id} className={styles.lot} href={worldLink(lot.id)}>
      <span>
        <strong dir="auto">{lot.label}</strong>
        <LotReference batchId={lot.id} />
        <span>{lot.units.toLocaleString(locale)} {unit} · {lot.stage}</span>
        <span dir="auto">{holdQuestion(locale, { ...lot, unit })}</span>
      </span>
      <ChevronRight size={18} aria-hidden />
    </a>)}
    {holds.pages > 1 && <nav aria-label={t.onHold}>
      {holds.page > 1 && <a href={`${focusLink}&holdPage=${holds.page - 1}`}>{t.previous}</a>}
      <span>{t.page} {holds.page} {t.of} {holds.pages}</span>
      {holds.page < holds.pages && <a href={`${focusLink}&holdPage=${holds.page + 1}`}>{t.next}</a>}
    </nav>}
  </section>;
}

export function DeliveryFocus({ base, workspaceId, memberId, batchId, flowPage: requestedPage, holdPage }: DeliverySelection & { base: string }) {
  const locale = useLocale();
  const day = useTranslations("memberDay");
  const world = useTranslations("world");
  const { delivery: t, mine } = focusCopy(locale);
  const [delivery, setDelivery] = useState<Delivery | "error">();
  const flowPage = delivery && delivery !== "error" ? delivery.flowPage : requestedPage;
  const worldLink = (id: string) => `${base}/world?batchId=${encodeURIComponent(id)}&flowPage=${flowPage}`;
  const focusLink = `${base}/today?focus=1&batchId=${encodeURIComponent(batchId)}&flowPage=${flowPage}`;
  const held = delivery && delivery !== "error" && delivery.direction === "held" ? delivery : null;
  const service = delivery && delivery !== "error" && delivery.direction === "service" ? delivery : null;
  const completed = delivery && delivery !== "error" && delivery.direction === "completed" ? delivery : null;
  const trip = delivery && delivery !== "error" && (delivery.direction === "inbound" || delivery.direction === "outbound")
    ? delivery : null;
  const review = held ?? service;
  const receipt = trip?.direction === "outbound" ? trip.receipt : undefined;
  const untracked = delivery && delivery !== "error" && delivery.direction === "untracked" ? delivery : null;
  const stock = delivery && delivery !== "error" && delivery.direction === "stock" ? delivery : null;
  const shipped = trip?.direction === "outbound" && receipt ? trip.shipped
    : untracked?.proofRecordedAt ? untracked.units : undefined;
  const lot = receipt ?? untracked ?? stock;
  const source = trip?.direction === "outbound" ? trip : untracked ?? stock;
  const holds = trip?.holds ?? stock?.holds;
  useEffect(() => watchVisiblePage(async signal => {
    try {
      const current = await loadFocusDelivery({ workspaceId, memberId, batchId, flowPage: requestedPage, holdPage }, signal);
      if (!signal.aborted) setDelivery(current);
    } catch {
      if (!signal.aborted) setDelivery("error");
    }
  }, 15_000, true), [workspaceId, memberId, batchId, requestedPage, holdPage]);

  return <div className={styles.root} data-delivery-focus>
    <header>
      {held ? held.sourceBatchId && <a href={worldLink(held.sourceBatchId)}><ArrowLeft size={16} aria-hidden/>{t.fromOrder}</a>
        : <a href={worldLink(batchId)}><ArrowLeft size={16} aria-hidden/>{t.world}</a>}
      <a href={base + "/today?focus=1"}>{mine}<ChevronRight size={16} aria-hidden/></a>
    </header>
    <section className={styles.surface} aria-live="polite">
      {!delivery || delivery === "error" ? <>
        <h1>{t.title}</h1>
        <p>{delivery === undefined ? t.loading : delivery === null ? t.gone : t.unavailable}</p>
        {delivery !== undefined && <a href={holdPage ? `${focusLink}&holdPage=${holdPage}` : focusLink}>{t.retry}</a>}
      </> : <>
        <p className={styles.info}>{untracked?.proofRecordedAt ? world("documented") : receipt ? t.confirmed : t[delivery.direction]} · {delivery.flow}</p>
        <h1>{delivery.label}</h1>
        {!service && !completed && <LotReference batchId={batchId} />}
        {untracked && <div className={styles.decision} data-untracked-detail>
          {untracked.proofRecordedAt ? <>
            <strong>{world("proofSaved")}</strong>
            <p dir="auto">{untracked.proofNote}</p>
          </> : <>
            <p>{t.noReceipt}</p>
            <a href={worldLink(batchId)}>{world("recordProof")}<ChevronRight size={16} aria-hidden /></a>
          </>}
        </div>}
        {stock && <div className={styles.decision}>
          <strong>{stock.units.toLocaleString(locale)} {stock.unit} · {stock.stage}</strong>
          {stock.decision && <div>
            <strong>{day(stock.decision.kind === "release" ? "stockReleased" : "stockRework")}</strong>
            <p dir="auto">{stock.decision.note}</p>
          </div>}
          <a href={worldLink(batchId)}>{t.review}<ChevronRight size={16} aria-hidden /></a>
        </div>}
        {review && <div className={styles.decision}>
          <strong>{(!service || review.units > 1) && `${review.units.toLocaleString(locale)} ${review.unit} · `}{review.stage}</strong>
          {service?.question && <strong>{t.held}</strong>}
          {review.question && <p dir="auto">{holdQuestion(locale, review)}</p>}
          {service?.requestedChange && <div>
            <strong>{t.reviewChange}</strong>
            <p dir="auto">{service.requestedChange}</p>
          </div>}
          {(service?.update || service?.requestedChange) && <div>
            <strong>{t[service.update?.kind ?? "handoff"]}</strong>
            <p dir="auto">{service.update?.note ?? t.noHandoffNote}</p>
          </div>}
          {review.proposedUnits !== null && <div>
            <strong>{t.proposed}</strong>
            <p>{t.kept} · {review.proposedUnits.toLocaleString(locale)} {review.unit}</p>
            <p>{t.lost} · {(review.units - review.proposedUnits).toLocaleString(locale)} {review.unit}</p>
          </div>}
          <a href={worldLink(batchId)}>{t.review}<ChevronRight size={16} aria-hidden /></a>
        </div>}
        <dl className={styles.delivery}>
          {untracked && <>
            <div><dt>{t.dispatched}</dt><dd><strong>{untracked.units.toLocaleString(locale)} {untracked.unit}</strong></dd></div>
            <Estimate label={t.dispatchedAt} value={untracked.dispatchedAt} />
            {untracked.proofRecordedAt && <Estimate label={world("proofAt")} value={untracked.proofRecordedAt} />}
          </>}
          {delivery.direction === "outbound" && <>
            <div><dt>{receipt ? t.delivered : t.shipped}</dt><dd><strong>{delivery.shipped.toLocaleString(locale)} {delivery.unit}</strong></dd></div>
            <div><dt>{t.destination}</dt><dd>{delivery.destination}</dd></div>
            {receipt && <Estimate label={t.confirmedAt} value={receipt.arrivedAt} />}
          </>}
          {delivery.direction === "inbound" && <>
            <div><dt>{t.remaining}</dt><dd><strong>{delivery.remaining.toLocaleString(locale)} {delivery.unit}</strong></dd></div>
            {delivery.received !== undefined &&
              <div><dt>{t.received}</dt><dd>{delivery.received.toLocaleString(locale)} {delivery.unit}</dd></div>}
          </>}
          {stock && stock.remaining !== undefined && <div>
            <dt>{t.remaining}</dt><dd>{stock.remaining.toLocaleString(locale)} {stock.unit}</dd>
          </div>}
          {holds && holds.units > 0 && <div>
            <dt>{source ? t.otherHolds : t.onHold}</dt>
            <dd><a href="#held-lots">{holds.units.toLocaleString(locale)} {delivery.unit}
              <ChevronRight size={16} aria-hidden /></a></dd>
          </div>}
          {(service || completed) && <div><dt>{t.requester}</dt><dd dir="auto">{(service ?? completed)?.requester}</dd></div>}
          {completed && <>
            <Estimate label={t.completedAt} value={completed.result.completedAt} />
            {completed.received > 1 && <div><dt>{t.completed}</dt><dd>
              {completed.units.toLocaleString(locale)} {t.of} {completed.received.toLocaleString(locale)} {completed.unit}
            </dd></div>}
            <div><dt>{t.stage}</dt><dd>{completed.stage}</dd></div>
          </>}
          {(delivery.direction === "held" || delivery.direction === "inbound") &&
            <div><dt>{t.supplier}</dt><dd>{delivery.supplier}</dd></div>}
          {trip && <>
            {trip.carrier && <div><dt>{t.carrier}</dt><dd dir="auto">{trip.carrier}</dd></div>}
            <Estimate label={receipt ? t.lastEta : trip.etaPassed ? t.late : t.eta} value={trip.eta} />
          </>}
          {delivery.direction === "outbound" && delivery.dispatchEta && delivery.dispatchEta !== delivery.eta &&
            <Estimate label={t.dispatchEta} value={delivery.dispatchEta} />}
          {lot && <>
            <div><dt>{t.lotInput}</dt><dd>{lot.received.toLocaleString(locale)} {delivery.unit}</dd></div>
            {lot.scrap > 0 && <div><dt>{t.productionLoss}</dt><dd>{lot.scrap.toLocaleString(locale)} {delivery.unit}</dd></div>}
          </>}
          {source && <div><dt>{t.supplier}</dt><dd>{source.sourceBatchId
            ? <a href={worldLink(source.sourceBatchId)}><bdi>{source.supplier}</bdi> · {t.fromOrder}</a> : source.supplier}</dd></div>}
          {(trip || untracked) && <div><dt>{t.stage}</dt><dd>{delivery.stage}</dd></div>}
          {delivery.roleId && <div><dt>{t.role}</dt>
            <dd><a href={base + "/roles/" + encodeURIComponent(delivery.roleId)}>{delivery.roleName || t.viewRole}</a></dd></div>}
        </dl>
        {completed && <div className={styles.decision} data-service-result>
          <ServiceResultNotes key={batchId} result={completed.result} stage={completed.stage} base={base} canFollowUp
            workspaceId={workspaceId} memberId={memberId} batchId={batchId} />
          <a href={worldLink(batchId)}>{day(completed.result.clientReply ? "clientView" : "clientRecord")}
            <ChevronRight size={16} aria-hidden /></a>
        </div>}
        {holds && holds.units > 0 &&
          <HeldLots holds={holds} unit={delivery.unit} worldLink={worldLink} focusLink={focusLink} paged={!!holdPage}
            siblings={!!source} />}
      </>}
    </section>
    {delivery && delivery !== "error" && (!!delivery.followUps?.length || shipped !== undefined || completed?.result.clientReply) &&
      <section className={styles.reviewWork} data-batch-follow-ups>
        <ShipmentShortage key={batchId} {...{ base, workspaceId, memberId, batchId, shipped }}
          label={delivery.label} unit={delivery.unit} investigations={delivery.shortages} />
        {!!delivery.followUps?.length && <BatchWorkLinks base={base} items={delivery.followUps} heading="h2" />}
        {completed?.result.clientReply && <ReplyFollowUp key={batchId + "-reply"} {...{ base, workspaceId, memberId, batchId }}
          replyVersion={completed.result.clientReply.version} />}
      </section>}
  </div>;
}
