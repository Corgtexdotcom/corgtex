import { ArrowRight } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import styles from "./workspace-recovery.module.css";

export function ChooseWorkspace() {
  const t = useTranslations("auth");
  const locale = useLocale();
  // Reload the current memberships outside the old workspace's client state.
  return (
    <a className={styles.choose} href={`/${locale}/find-account`}>
      {t("chooseWorkspace")} <ArrowRight size={16} aria-hidden />
    </a>
  );
}

export function WorkspaceAccessChanged() {
  const t = useTranslations("auth");
  return (
    <section className="panel" role="alert">
      <strong>{t("workspaceAccessChanged")}</strong>
      <div className={styles.options}>
        <a href="">{t("workspaceReload")}</a>
        <ChooseWorkspace />
      </div>
    </section>
  );
}
