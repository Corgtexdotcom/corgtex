import type { WorldSnapshot } from "@corgtex/domain";
import { useTranslations } from "next-intl";

type Result = NonNullable<WorldSnapshot["batches"][number]["serviceResult"]>;

export function ServiceResultNotes({ result, stage }: { result: Result; stage: string }) {
  const t = useTranslations("memberDay");
  const { correction, finalHandoff } = result;
  return <>
    {correction && <>
      <div><strong>{t("lastChange")}</strong><p dir="auto">{correction.requested}</p></div>
      <div><strong>{t("changeReply")}</strong><p dir="auto">{correction.handoff ?? t("missingHandoff")}</p></div>
    </>}
    {finalHandoff !== undefined && <div>
      <strong>{t("finalHandoff", { stage })}</strong>
      <p dir="auto">{finalHandoff ?? t("missingHandoff")}</p>
    </div>}
    <small>{t("internalResult")}</small>
  </>;
}
