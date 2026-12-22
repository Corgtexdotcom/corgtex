import { useEffect, useId, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { PracticeSearchItem } from "@corgtex/domain";
import { euroCents } from "../practice-input";
import { spendingCopy } from "./spending-copy";
import { spendingStatus, type SpendingCheck } from "./spending";
import styles from "./finder.module.css";

type Props = {
  item: PracticeSearchItem;
  href: string;
  check: SpendingCheck | null;
  update: (check: SpendingCheck | null) => void;
  verify: (check: SpendingCheck) => void;
};

export function Spending({ item, href, check, update, verify }: Props) {
  const locale = useLocale();
  const t = spendingCopy(locale);
  const p = useTranslations("practices");
  const id = useId();
  const [invalid, setInvalid] = useState(false);
  const result = useRef<HTMLOutputElement>(null);
  const proposed = check && euroCents(check.raw);
  const status = check?.verified && proposed !== null ? spendingStatus(item, proposed) : null;
  const money = new Intl.NumberFormat(locale, { currency: "EUR", style: "currency" });
  const toggle = t(check ? "close" : "open");
  const draft = (raw: string) => ({ caseId: item.caseId, raw, verified: false });

  useEffect(() => {
    if (status) result.current?.focus();
  }, [status]);

  return (
    <div className={styles.spending}>
      <button type="button" data-check-spending aria-expanded={!!check} aria-label={toggle + " · " + item.title}
        onClick={() => {
          setInvalid(false);
          update(check ? null : draft(""));
        }}>{toggle}</button>
      {check && (
        <form data-spending autoComplete="off" onSubmit={event => {
          event.preventDefault();
          if (proposed === null) return setInvalid(true);
          verify(check);
        }}>
          <label htmlFor={id}>{t("label")}</label>
          <div className={styles.searchLine}>
            <div className={styles.field}>
              <span aria-hidden>€</span>
              <input id={id} inputMode="decimal" enterKeyHint="go" spellCheck={false} maxLength={24}
                aria-invalid={invalid} aria-describedby={invalid ? id + "-invalid" : id + "-scope"}
                value={check.raw} onChange={event => {
                  setInvalid(false);
                  update(draft(event.target.value));
                }} />
            </div>
            <button type="submit">{t("compare")}</button>
          </div>
          {invalid && <p id={id + "-invalid"} role="alert">{t("invalid")}</p>}
          <p className={styles.muted} id={id + "-scope"}>{t("scope")}</p>
          {status && proposed !== null && (
            <output data-spending-result={status} ref={result} tabIndex={-1} htmlFor={id} aria-live="polite">
              {item.quoteRevision && <b>{p("quoteNumber", { number: item.quoteRevision })}</b>}
              <span>{t(status, {
                cost: money.format(proposed / 100), limit: money.format((item.ceilingCents ?? 0) / 100),
                quoted: money.format((item.amountCents ?? 0) / 100), lead: item.lead ?? "",
              })}</span>
              {status === "inactive" && (
                <span>{p("next." + item.phase)} <b>{p("fallbackNow")}</b> {item.fallback}</span>
              )}
              <a href={href}>{p("source")} · {item.source}</a>
            </output>
          )}
        </form>
      )}
    </div>
  );
}
