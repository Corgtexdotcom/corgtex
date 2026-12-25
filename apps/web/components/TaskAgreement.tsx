import type { WorldTask } from "@corgtex/domain";
import { ArrowUpRight, FileCheck2, FilePenLine } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import styles from "./TaskAgreement.module.css";

export function TaskAgreement({ agreement, historyHref, children }: {
  agreement: NonNullable<WorldTask["agreement"]>;
  historyHref?: string;
  children?: ReactNode;
}) {
  const t = useTranslations("actions");
  const changed = agreement.titleChanged || agreement.notesChanged || agreement.dueAdded;
  const state = agreement.vacant ? "vacant" : changed ? "changed" : agreement.assigneeChanged ? "reassigned" : "matched";
  const fields = [
    agreement.titleChanged && t("agreementTitle"),
    agreement.notesChanged && t("agreementNotes"),
    agreement.dueAdded && t("agreementDue"),
    agreement.assigneeChanged && t("agreementAssignee"),
  ].filter(Boolean);
  const Icon = changed || agreement.vacant ? FilePenLine : FileCheck2;
  return <div className={styles.notice} data-task-agreement={state}>
    <Icon size={18} aria-hidden />
    <div>
      {changed ? <>
        <strong>{t("commitmentChanged")}</strong>
        <div>{fields.join(" · ")}</div>
        {!agreement.vacant && <div>{t("agreementConfirm")}</div>}
      </> : !agreement.vacant && <span>{agreement.assigneeChanged ? t("agreementReassigned") : t("commitmentOrigin")}</span>}
      {agreement.vacant && <div>{t("commitmentVacant")}</div>}
      {changed && historyHref && <a href={historyHref} target="_blank" rel="noopener noreferrer">
        {t("agreementHistory")} <ArrowUpRight size={15} aria-hidden />
      </a>}
      {children}
    </div>
  </div>;
}

export function taskHistoryHref(base: string, id: string) {
  return base + "/versions?entityType=ACTION&entityId=" + encodeURIComponent(id);
}
