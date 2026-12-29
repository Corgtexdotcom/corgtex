"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { OwnWork } from "../OwnWork";
import styles from "../own-work.module.css";

export function ReplyFollowUp(props: {
  base: string; workspaceId: string; memberId: string; batchId: string; replyVersion: number;
}) {
  const t = useTranslations("memberDay");
  const [started, setStarted] = useState(false);
  // Mount on first open, then keep the draft and any pending retry across refreshes.
  return <details className={styles.linked} data-reply-work onToggle={event => {
    if (event.currentTarget.open) setStarted(true);
  }}>
    <summary>{t("followReply", { version: props.replyVersion })}</summary>
    <p>{t("replyScope")}</p>
    {started && <OwnWork {...props} />}
  </details>;
}
