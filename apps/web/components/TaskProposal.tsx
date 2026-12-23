import type { WorldTask } from "@corgtex/domain";
import { useTranslations } from "next-intl";
import { ArrowUpRight } from "lucide-react";

export function TaskProposal({ base, proposal }: { base: string; proposal: NonNullable<WorldTask["proposal"]> }) {
  const t = useTranslations("proposals");
  const status = {
    OPEN: t("openReview"), RESOLVED: t("statusResolved"), ADOPTED: t("adoptedReview"),
    NOT_ADOPTED: t("outcomeNotAdopted"), WITHDRAWN: t("outcomeWithdrawn"),
  }[proposal.state];
  return <a href={base + "/proposals/" + encodeURIComponent(proposal.id)}>
    <span>{t("linkedReview", { status, title: proposal.title, version: String(proposal.version) })}</span>
    <ArrowUpRight size={15} aria-hidden />
  </a>;
}
