import { getLocale, getTranslations } from "next-intl/server";

// The shared Action and approval flows already exclude accounts with no
// display name. Point the member to their own settings without reading any
// work, disclosing a thread's existence or changing who counts in a vote.
export async function ProfileName({ workspaceId }: { workspaceId: string }) {
  const locale = await getLocale();
  const t = await getTranslations("memberDay");
  return (
    <section data-profile-name>
      <h1>{t("nameTitle")}</h1>
      <p>{t("nameHint")}</p>
      <a className="nr-link" href={`/${locale}/workspaces/${encodeURIComponent(workspaceId)}/settings?tab=user`}>
        {t("nameEdit")}
      </a>
    </section>
  );
}
