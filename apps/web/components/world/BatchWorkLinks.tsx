import type { WorldSnapshot } from "@corgtex/domain";
import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import styles from "./service-result.module.css";

type FollowUps = NonNullable<WorldSnapshot["batches"][number]["followUps"]>;

// The same destination appears in the recent list and beside the exact desk reply.
export function BatchWorkLinks({ base, items, heading: Heading, version }: {
  base: string; items: FollowUps;
} & ({ heading: "h2" | "h3"; version?: never } | { version: number; heading?: never })) {
  const t = useTranslations("world");
  const actions = version === undefined ? items : items.filter(action => action.replyVersions?.includes(version));
  return <>
    {Heading && <Heading>{t("recent")}</Heading>}
    {actions.map(action => <a key={action.id} className={styles.work}
      href={action.completed ? base + "/actions/" + encodeURIComponent(action.id) + "#completion"
        : base + "/world?action=" + encodeURIComponent(action.id)}>
      <span>
        {(version === undefined ? action.replyVersions : [version])?.map(v =>
          <strong key={v}>{t("replyNumber", { version: v })} · </strong>)}
        {t(action.completed ? "outcome" : "openTask")}{action.replyVersions ? <br /> : " · "}
        <bdi>{action.title}</bdi>
      </span>
      <ArrowRight size={15} aria-hidden />
    </a>)}
  </>;
}
