import type { WorldTask } from "@corgtex/domain";
import { ArrowUpRight, Bot, MapPin, Vote } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import styles from "./TaskSources.module.css";

export function TaskSources({ base, batches, practices, reviews, newTab }: {
  base: string; batches: WorldTask["batches"]; practices: WorldTask["practices"];
  reviews?: WorldTask["reviews"]; newTab?: boolean;
}) {
  const t = useTranslations("actions");
  const world = useTranslations("world");
  const format = useFormatter();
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
          {t(newTab ? "checkDecisionTab" : "checkDecision")}</span>
        <ArrowUpRight size={16} aria-hidden />
      </a>
    ))}
    {batches?.map(batch => (
      <a key={batch.id} data-task-batch={batch.id} className={styles.batch}
        href={base + "/world?batchId=" + encodeURIComponent(batch.id)}
        {...target}>
        <MapPin size={17} aria-hidden />
        <span><strong dir="auto">{batch.label} · {batch.supplier}</strong>
          {batch.inbound && <span className={styles.inbound}>
            {batch.inbound.carrier && <><bdi>{batch.inbound.carrier}</bdi> · </>}
            {batch.inbound.due > 0
              ? world("duePart", { count: `${format.number(batch.inbound.due)} ${batch.inbound.unit}` })
              : world("receivedStatus")}
          </span>}
          {t(newTab ? "openInWorldTab" : "openInWorld")}</span>
        <ArrowUpRight size={16} aria-hidden />
      </a>
    ))}
  </>;
}
