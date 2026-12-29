"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { OwnWork } from "../OwnWork";
import styles from "../own-work.module.css";

export function ShipmentShortage({ base, workspaceId, memberId, batchId, label, unit, shipped, investigation }: {
  base: string; workspaceId: string; memberId: string; batchId: string; label: string; unit: string;
  shipped?: number; investigation?: { id: string; title: string };
}) {
  const t = useTranslations("memberDay");
  const [editing, setEditing] = useState(false);
  // Keep a draft or uncertain submission available if another device opens the case.
  return <>
    {investigation && <a data-shortage-link href={base + "/world?action=" + encodeURIComponent(investigation.id)}>
      <span>{t("shortageOpen")} · <bdi>{investigation.title}</bdi></span>
    </a>}
    {shipped !== undefined && (!investigation || editing) && <details className={styles.shortage} data-shortage
      onToggle={event => setEditing(event.currentTarget.open)}>
      <summary>{t("reportShortage")}</summary>
      <p><bdi>{label}</bdi> · {shipped} <bdi>{unit}</bdi></p>
      <p>{t("shortageScope")}</p>
      <OwnWork {...{ base, workspaceId, memberId, batchId, shipped }} />
    </details>}
  </>;
}
