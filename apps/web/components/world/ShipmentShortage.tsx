"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { LotReference } from "./LotReference";
import { OwnWork } from "../OwnWork";
import styles from "../own-work.module.css";

export function ShipmentShortage({ base, workspaceId, memberId, batchId, label, unit, shipped, investigations }: {
  base: string; workspaceId: string; memberId: string; batchId: string; label: string; unit: string;
  shipped?: number; investigations?: { id: string; title: string }[];
}) {
  const t = useTranslations("memberDay");
  const [editing, setEditing] = useState(false);
  // Keep a draft or uncertain submission available if another device opens the case.
  return <>
    {investigations?.map(({ id, title }) => <a key={id} data-shortage-link href={base + "/world?action=" + encodeURIComponent(id)}>
      <span>{t("shortageOpen")} · <bdi>{title}</bdi></span>
    </a>)}
    {shipped !== undefined && (!investigations?.length || editing) && <details className={styles.linked} data-shortage
      onToggle={event => setEditing(event.currentTarget.open)}>
      <summary>{t("reportShortage")}</summary>
      <p><bdi>{label}</bdi> · {shipped} <bdi>{unit}</bdi></p>
      <LotReference batchId={batchId} />
      <p>{t("shortageScope")}</p>
      <OwnWork {...{ base, workspaceId, memberId, batchId, shipped }} />
    </details>}
  </>;
}
