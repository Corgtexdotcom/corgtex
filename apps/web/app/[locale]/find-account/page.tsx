import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { hasActiveWorkspaceSupport, listActorWorkspaces, resolveSessionActor } from "@corgtex/domain";
import { sessionCookieName } from "@corgtex/shared";
import { filterWorkspacesForDeploymentScope } from "@/lib/deployment-workspace-scope";
import { FindAccountForm } from "./FindAccountForm";
import { WorkspaceLinkStatus } from "./WorkspaceLinkStatus";
import styles from "./picker.module.css";

export const dynamic = "force-dynamic";

function localizedPath(path: string, locale: string) {
  return locale === "es" ? `/es${path}` : path;
}

async function optionalSessionActor() {
  const cookieStore = await cookies();
  const token = cookieStore.get(sessionCookieName())?.value;
  if (!token) return null;

  try {
    return await resolveSessionActor(token);
  } catch {
    return null;
  }
}

export default async function FindAccountPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations("auth");
  const actor = await optionalSessionActor();
  const hasSupportAccess = actor ? await hasActiveWorkspaceSupport(actor) : false;
  const workspaces = actor
    ? filterWorkspacesForDeploymentScope(await listActorWorkspaces(actor).catch(() => []))
    : [];
  const choosing = workspaces.length > 0;

  return (
    <main className="login-shell">
      <section className={`panel login-card ${styles.card}`}>
        <span className="tag">Corgtex</span>
        <h1>{choosing ? t("chooseWorkspace") : t("findAccountTitle")}</h1>
        <p className="muted" style={{ marginBottom: "20px" }}>
          {choosing ? t("findAccountSignedIn") : t("findAccountSubtitle")}
        </p>

        {choosing && (
          <nav className="stack" aria-label={t("chooseWorkspace")}>
            {workspaces.map((workspace) => (
              <Link
                key={workspace.id}
                href={localizedPath(`/workspaces/${workspace.id}`, locale)}
                prefetch={false}
                className={styles.workspace}
              >
                <span>
                  <strong>{workspace.name}</strong>
                  <WorkspaceLinkStatus
                    slug={workspace.slug}
                    openingLabel={t("findAccountOpeningWorkspace", { workspace: workspace.name })}
                  />
                </span>
                <ChevronRight size={18} aria-hidden />
              </Link>
            ))}
          </nav>
        )}

        {hasSupportAccess && <Link href={localizedPath("/support", locale)} className="button-outline">Workspace Support</Link>}
        {choosing ? (
          <details className={styles.other}>
            <summary>{t("findOtherAccount")}</summary>
            <FindAccountForm />
          </details>
        ) : <FindAccountForm />}

        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 20, fontSize: 14 }}>
          <Link href={localizedPath("/login", locale)} className="muted">
            {t("findAccountPasswordLogin")}
          </Link>
          <Link href={localizedPath("/signup", locale)} className="muted">
            {t("findAccountStartTrial")}
          </Link>
        </div>
      </section>
    </main>
  );
}
