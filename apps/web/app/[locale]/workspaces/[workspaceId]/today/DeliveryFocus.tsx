"use client";

import { useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { ArrowLeft, ChevronRight } from "lucide-react";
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

export function DeliveryFocus({ base, workspaceId, memberId, batchId, flowPage }: DeliverySelection & { base: string }) {
  const locale = useLocale();
  const { delivery: t, mine } = focusCopy(locale);
  const [delivery, setDelivery] = useState<Delivery | "error">();
  const query = new URLSearchParams({ batchId, flowPage: String(flowPage) });
  useEffect(() => watchVisiblePage(async signal => {
    try {
      const current = await loadFocusDelivery({ workspaceId, memberId, batchId, flowPage }, signal);
      if (!signal.aborted) setDelivery(current);
    } catch {
      if (!signal.aborted) setDelivery("error");
    }
  }, 15_000, true), [workspaceId, memberId, batchId, flowPage]);

  return <div className={styles.root} data-delivery-focus>
    <header>
      <a href={`${base}/world?${query}`}><ArrowLeft size={16} aria-hidden/>{t.world}</a>
      <a href={base + "/today?focus=1"}>{mine}<ChevronRight size={16} aria-hidden/></a>
    </header>
    <section className={styles.surface} aria-live="polite">
      {!delivery || delivery === "error" ? <>
        <h1>{t.title}</h1>
        <p>{delivery === undefined ? t.loading : delivery === null ? t.gone : t.unavailable}</p>
        {delivery !== undefined && <a href={`${base}/today?focus=1&${query}`}>{t.retry}</a>}
      </> : <>
        <p className={styles.info}>{t[delivery.direction]} · {delivery.flow}</p>
        <h1>{delivery.label}</h1>
        <dl className={styles.delivery}>
          {delivery.direction === "outbound" ? <>
            <div><dt>{t.shipped}</dt><dd><strong>{delivery.shipped.toLocaleString(locale)} {delivery.unit}</strong></dd></div>
            <div><dt>{t.destination}</dt><dd>{delivery.destination}</dd></div>
          </> : <>
            <div><dt>{t.remaining}</dt><dd><strong>{delivery.remaining.toLocaleString(locale)} {delivery.unit}</strong></dd></div>
            {delivery.received !== undefined &&
              <div><dt>{t.received}</dt><dd>{delivery.received.toLocaleString(locale)} {delivery.unit}</dd></div>}
            <div><dt>{t.supplier}</dt><dd>{delivery.supplier}</dd></div>
          </>}
          {delivery.carrier && <div><dt>{t.carrier}</dt><dd dir="auto">{delivery.carrier}</dd></div>}
          <Estimate label={delivery.etaPassed ? t.late : t.eta} value={delivery.eta} />
          {delivery.direction === "outbound" && delivery.dispatchEta && delivery.dispatchEta !== delivery.eta &&
            <Estimate label={t.dispatchEta} value={delivery.dispatchEta} />}
          <div><dt>{t.stage}</dt><dd>{delivery.stage}</dd></div>
          {delivery.roleId && <div><dt>{t.role}</dt>
            <dd><a href={base + "/roles/" + encodeURIComponent(delivery.roleId)}>{delivery.roleName || t.viewRole}</a></dd></div>}
        </dl>
      </>}
    </section>
  </div>;
}
