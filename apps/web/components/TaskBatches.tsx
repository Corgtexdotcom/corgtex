import type { WorldTask } from "@corgtex/domain";
import { ArrowUpRight, MapPin } from "lucide-react";
import { useTranslations } from "next-intl";
import styles from "./TaskBatches.module.css";

export function TaskBatches({ base, batches, newTab }: {
  base: string; batches: WorldTask["batches"]; newTab?: boolean;
}) {
  const t = useTranslations("actions");
  return batches?.map(batch => (
    <a key={batch.id} data-task-batch={batch.id} className={styles.batch}
      href={base + "/world?batchId=" + encodeURIComponent(batch.id)}
      target={newTab ? "_blank" : undefined} rel={newTab ? "noopener noreferrer" : undefined}>
      <MapPin size={17} aria-hidden />
      <span><strong dir="auto">{batch.label} · {batch.supplier}</strong>
        {t(newTab ? "openInWorldTab" : "openInWorld")}</span>
      <ArrowUpRight size={16} aria-hidden />
    </a>
  ));
}
