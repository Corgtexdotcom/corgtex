import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { MessageSquareText } from "lucide-react";

export const separateTab = { target: "_blank", rel: "noopener noreferrer" };

// The question and its original feedback are separate keyboard targets.
export function AgentReviewPair({ children, base, stepId, original, number, className, newTab }: {
  children: ReactNode; base?: string; stepId: string; original?: string; number: number; className: string; newTab?: boolean;
}) {
  const t = useTranslations("agentReview");
  if (!original || !base) return children;
  return <div className={className} data-review-pair={stepId}>
    {children}
    <a data-revision={original} data-revision-status="ready" {...(newTab && separateTab)}
      href={base + "/today?focus=1&question=" + encodeURIComponent(original)}>
      <MessageSquareText size={15} aria-hidden />
      <span>{t("feedbackFor", { number })}{newTab && ` (${t("newTab")})`}</span>
    </a>
  </div>;
}
