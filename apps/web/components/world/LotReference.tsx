import { useTranslations } from "next-intl";
import { lotReference } from "./lot-reference";
import styles from "./lot-reference.module.css";

type Reference = { batchId: string; packingSlip?: boolean } | { code: string };

export function LotReference(props: Reference) {
  const t = useTranslations("world");
  const code = "code" in props ? props.code : lotReference(props.batchId);
  if (!code) return null;
  return <small className={styles.reference} data-lot-reference>
    {"packingSlip" in props && props.packingSlip ? t("packingSlip") : t("lotReference")}{" "}
    <bdi dir="ltr">{code}</bdi>
  </small>;
}
