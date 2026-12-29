import { useFormatter, useTranslations } from "next-intl";

// Two replies can arrive within one minute. Keep the request revision
// visible alongside the timestamp on both the task and the shared request.
export function ClientReplyNotice({ recordedAt, version, newer }: { recordedAt: string; version: number; newer?: boolean }) {
  const t = useTranslations("memberDay");
  const format = useFormatter();
  return <span data-client-update={version}>
    <strong>{t(newer ? "newerReply" : "clientSaved")}</strong>{" "}{t("requestVersion", { version })} ·{" "}
    <time dateTime={recordedAt}>{format.dateTime(new Date(recordedAt), {
      dateStyle: "medium", timeStyle: "short", timeZone: "UTC",
    })} UTC</time>
  </span>;
}
