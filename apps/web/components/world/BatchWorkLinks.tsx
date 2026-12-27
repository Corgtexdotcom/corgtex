import type { WorldSnapshot } from "@corgtex/domain";
import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";

type FollowUps = NonNullable<WorldSnapshot["batches"][number]["followUps"]>;

export function BatchWorkLinks({ base, items, heading: Heading }: {
  base: string; items: FollowUps; heading: "h2" | "h3";
}) {
  const t = useTranslations("world");
  return <>
    <Heading>{t("recent")}</Heading>
    {items.map(action => <a key={action.id}
      href={action.completed ? base + "/actions/" + encodeURIComponent(action.id) + "#completion"
        : base + "/world?action=" + encodeURIComponent(action.id)}>
      <span>{t(action.completed ? "outcome" : "openTask")} · <bdi>{action.title}</bdi></span>
      <ArrowRight size={15} aria-hidden />
    </a>)}
  </>;
}
