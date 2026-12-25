import type { WorldTask } from "@corgtex/domain";
import { ArrowUpRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { adviceRequestUrl } from "@/lib/workspace-entity-url";
import styles from "./TaskInvitations.module.css";

export function TaskInvitations({ base, task }: {
  base: string;
  task: { id: string; invitations?: WorldTask["invitations"] };
}) {
  const t = useTranslations("workItems");
  if (!task.invitations) return null;
  const path = base + "/actions/" + encodeURIComponent(task.id);
  // Keep the task and its unsaved result open. Both views refresh on return.
  return <section className={styles.requests} aria-label={t("inputForYou")}>
    <strong>{t("inputForYou")}</strong>
    <small>{t("replyInNewTab")}</small>
    {task.invitations.questions.map(({ id, text }) => (
      <a key={id} href={adviceRequestUrl(path, id)} target="_blank" rel="noopener noreferrer">
        <span>{text}</span><ArrowUpRight size={16} aria-hidden />
      </a>
    ))}
    {task.invitations.hasMore && <a href={path + "#advice-requests"} target="_blank" rel="noopener noreferrer">
      {t("allAdviceRequests")}<ArrowUpRight size={16} aria-hidden />
    </a>}
  </section>;
}
