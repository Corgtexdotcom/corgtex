import type { WorldSnapshot } from "@corgtex/domain";
import { useLocale, useTranslations } from "next-intl";

type Result = NonNullable<WorldSnapshot["batches"][number]["serviceResult"]>;

export function ServiceResultNotes({ result, stage }: { result: Result; stage: string }) {
  const t = useTranslations("memberDay");
  const locale = useLocale();
  const { correction, finalHandoff, clientReply } = result;
  return <>
    {correction && <>
      <div><strong>{t("lastChange")}</strong><p dir="auto">{correction.requested}</p></div>
      <div><strong>{t("changeReply")}</strong><p dir="auto">{correction.handoff ?? t("missingHandoff")}</p></div>
    </>}
    {finalHandoff !== undefined && <div>
      <strong>{t("finalHandoff", { stage })}</strong>
      <p dir="auto">{finalHandoff ?? t("missingHandoff")}</p>
    </div>}
    {clientReply ? <div data-client-reply={clientReply.decision}>
      <strong>{t(clientReply.decision === "accepted" ? "clientAccepted" : "clientChanges")}</strong>
      <p dir="auto">{clientReply.note}</p>
      <small>{t("clientReported")} · <time dateTime={clientReply.recordedAt}>
        {new Date(clientReply.recordedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
      </time></small>
    </div> : <small>{t("internalResult")}</small>}
  </>;
}
