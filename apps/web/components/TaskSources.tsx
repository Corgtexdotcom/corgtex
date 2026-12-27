import type { WorldTask } from "@corgtex/domain";
import { ArrowUpRight, MapPin, Vote } from "lucide-react";
import { useTranslations } from "next-intl";
import styles from "./TaskSources.module.css";

export function TaskSources({ base, batches, practices, newTab }: {
  base: string; batches: WorldTask["batches"]; practices: WorldTask["practices"]; newTab?: boolean;
}) {
  const t = useTranslations("actions");
  const target = newTab ? { target: "_blank", rel: "noopener noreferrer" } : {};
  return <>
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
          {t(newTab ? "openInWorldTab" : "openInWorld")}</span>
        <ArrowUpRight size={16} aria-hidden />
      </a>
    ))}
  </>;
}
