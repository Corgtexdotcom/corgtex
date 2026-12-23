import { getTranslations } from "next-intl/server";
import { ChooseWorkspace } from "@/components/WorkspaceRecovery";

// This boundary sits outside the workspace layout. Missing and inaccessible
// links must give the same response without looking up the requested workspace.
export default async function WorkspacePageNotFound() {
  const t = await getTranslations("auth");
  return (
    <main className="login-shell">
      <section className="panel login-card">
        <span className="tag">Corgtex · 404</span>
        <h1>{t("workspacePageUnavailable")}</h1>
        <p className="muted">{t("workspacePageHelp")}</p>
        <ChooseWorkspace />
      </section>
    </main>
  );
}
