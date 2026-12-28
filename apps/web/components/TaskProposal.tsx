import type { WorldTask } from "@corgtex/domain";
import { useTranslations } from "next-intl";
import { ArrowUpRight } from "lucide-react";

export function TaskProposal({ base, proposal, newTab }: {
  base: string; proposal: NonNullable<WorldTask["proposal"]>; newTab?: boolean;
}) {
  const actions = useTranslations("actions");
  const t = useTranslations("proposals");
  const status = {
    OPEN: t("openReview"), RESOLVED: t("statusResolved"), ADOPTED: t("adoptedReview"),
    NOT_ADOPTED: t("outcomeNotAdopted"), WITHDRAWN: t("outcomeWithdrawn"),
  }[proposal.state];
  const target = newTab ? { target: "_blank", rel: "noopener noreferrer" } : {};
  return <a href={base + "/proposals/" + encodeURIComponent(proposal.id)} {...target}>
    <span>{t("linkedReview", { status, title: proposal.title, version: String(proposal.version) })}
      {newTab && ` (${actions("reviewNewTab")})`}</span>
    <ArrowUpRight size={15} aria-hidden />
  </a>;
}
