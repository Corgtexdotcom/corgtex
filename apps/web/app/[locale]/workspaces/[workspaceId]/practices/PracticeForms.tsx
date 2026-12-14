"use client";

import { useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { PracticeBoard, PracticeCommand, PracticeMethod, PracticeRecord, PracticeRule, PracticeStep } from "@corgtex/domain";
import { practiceOutcome } from "@corgtex/domain/practice-preview";
import { choices, methods, readStep, rules } from "./practice-input";
import styles from "./practices.module.css";

type Kind = PracticeStep["kind"];
type Target = { workspaceId: string; record?: PracticeRecord };
const failures = ["INVALID_INPUT", "FORBIDDEN", "INVALID_STATE", "OUT_OF_SCOPE", "VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT", "NOT_FOUND"] as const;
type Failure = typeof failures[number] | "UNKNOWN";

// The server markup must never submit a native POST before React takes over.
const subscribe = () => () => {};
export function useHydrated() {
  return useSyncExternalStore(subscribe, () => true, () => false);
}

function PracticeForm({ workspaceId, record, kind, children, label, secondary }: Target & {
  kind: Kind;
  children?: ReactNode;
  label?: string;
  secondary?: boolean;
}) {
  const t = useTranslations("practices");
  const ready = useHydrated();
  const [error, setError] = useState<Failure>();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const uncertain = useRef<PracticeCommand | null>(null);
  const reload = error && error !== "INVALID_INPUT" && error !== "OUT_OF_SCOPE" && error !== "UNKNOWN";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || inFlight.current || reload) return;
    // A lost response may have already committed. A retry must carry the exact command.
    const step = uncertain.current?.step ?? readStep(kind, new FormData(event.currentTarget));
    if (!step) {
      setError("INVALID_INPUT");
      return;
    }
    inFlight.current = true;
    setPending(true);
    setError(undefined);
    try {
      const command = uncertain.current ?? {
        step, expectedVersion: record?.version ?? 0,
        caseId: record?.caseId ?? crypto.randomUUID(), requestId: crypto.randomUUID(),
      };
      uncertain.current = command;
      const result = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/practices`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command), signal: AbortSignal.timeout(60_000),
      });
      const data = await result.json();
      if (!result.ok) {
        const code = failures.find(item => item === data?.error?.code);
        if (code && result.status < 500) uncertain.current = null;
        setError(code ?? "UNKNOWN");
      } else if (data?.caseId === command.caseId && data.version === command.expectedVersion + 1) {
        window.location.assign(`?case=${encodeURIComponent(command.caseId)}`);
        return;
      } else {
        setError("UNKNOWN");
      }
    } catch {
      setError("UNKNOWN");
    }
    inFlight.current = false;
    setPending(false);
  }

  return (
    <form onSubmit={submit} method="post" data-step={kind} data-ready={ready} aria-busy={!ready || pending} className={styles.form}>
      {children && <fieldset disabled={!ready || pending || Boolean(reload) || error === "UNKNOWN"}>{children}</fieldset>}
      {error && (
        <div className="form-message form-message-error" role="alert">
          {t(`errors.${error}`)}{" "}
          {(reload || error === "UNKNOWN") && <a href="" className="nr-link">{t("reload")}</a>}
        </div>
      )}
      <button type="submit" data-step={kind} disabled={!ready || pending || Boolean(reload)} className={secondary ? "secondary" : undefined}>
        {pending ? t("saving") : error === "UNKNOWN" ? t("retry") : label ?? t(`submit.${kind}`)}
      </button>
    </form>
  );
}

function Participants({ members, method, lead }: { members: PracticeBoard["members"]; method: PracticeMethod; lead: string }) {
  const t = useTranslations("practices");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const available = members.filter(member => method !== "ADVICE" || member.id !== lead);
  const match = (name: string) => name.toLowerCase().includes(query.trim().toLowerCase());
  return (
    <fieldset>
      <legend>{t(`participants.${method}`)}</legend>
      <div className={styles.meta}>{t("eligibleHint", { count: available.filter(m => selected.includes(m.id)).length })}</div>
      {available.length > 8 && (
        <label>{t("find")}<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      )}
      <div className={styles.people}>
        {available.map(({ id, name }) => (
          <label key={id} className={styles.check} hidden={!match(name)}>
            <input name="eligibleIds" value={id} type="checkbox" checked={selected.includes(id)}
              onChange={event => setSelected(event.target.checked ? [...selected, id] : selected.filter(item => item !== id))} />
            {name}
          </label>
        ))}
        {!available.some(member => match(member.name)) && <span className={styles.meta}>{t("noMatch")}</span>}
      </div>
    </fieldset>
  );
}

export function NewPractice({ workspaceId, board, preset }: { workspaceId: string; board: PracticeBoard; preset?: PracticeMethod }) {
  const t = useTranslations("practices");
  const [method, setMethod] = useState<PracticeMethod>(preset ?? "SHIFT");
  const [expanded, setExpanded] = useState(Boolean(preset));
  const [lead, setLead] = useState("");
  const [rule, setRule] = useState<PracticeRule>("ALL_RESPOND");

  return (
    <details className={styles.new} open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary data-new-practice="true">{t("new")}</summary>
      <PracticeForm workspaceId={workspaceId} kind="OPEN">
        <p className={styles.notice}>{t("openHint")}</p>
        <div className={styles.pair}>
          <label>{t("methodLabel")}
            <select value={method} name="method" onChange={event => setMethod(event.target.value as PracticeMethod)}>
              {methods.map(item => <option value={item} key={item}>{t(`method.${item}`)}</option>)}
            </select>
          </label>
          <label>{t("ends")} (UTC)<input name="endsAt" type="datetime-local" required /></label>
        </div>
        <p className={styles.meta}>{t(`descriptionByMethod.${method}`)}</p>
        {method === "BALLOT" && (
          <>
            <label>{t("bindingRule")}
              <select name="rule" value={rule} onChange={event => setRule(event.target.value as PracticeRule)}>
                {rules.map(item => <option value={item} key={item}>{t(`rule.${item}`)}</option>)}
              </select>
            </label>
            <p className={styles.meta}>{t(`ruleText.${rule}`)}</p>
          </>
        )}
        {method === "ADVICE" && <label>{t("ceilingEUR")}<input name="ceiling" inputMode="decimal" required /></label>}
        <label>{t("name")}<input name="title" maxLength={160} placeholder={preset ? t(`starter.${method}.title`) : undefined} required /></label>
        <label>{t("terms")}<textarea name="terms" maxLength={2000} placeholder={preset ? t(`starter.${method}.terms`) : undefined} required /></label>
        <label>{t("source")}<textarea name="source" maxLength={2000} required /></label>
        <label>{t("fallback")}<textarea name="fallback" maxLength={2000} required /></label>
        <label>{t("lead")}
          <select name="leadId" value={lead} onChange={event => setLead(event.target.value)} required>
            <option value="" disabled>{t("choose")}</option>
            {board.members.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <Participants key={method} members={board.members} method={method} lead={lead} />
      </PracticeForm>
    </details>
  );
}

export function PracticeControls({ workspaceId, record, actions }: Required<Target> & { actions: Kind[] }) {
  const t = useTranslations("practices");
  const { state } = record;
  const target = { workspaceId, record };
  const move = (kind: Kind) => {
    if (kind === "CLAIM" || kind === "PASS" || kind === "RELEASE") {
      return <PracticeForm key={kind} {...target} kind={kind} secondary={kind !== "CLAIM"} />;
    }
    const changeQuote = kind === "QUOTE" && state.amountCents !== undefined;
    const form = (
      <PracticeForm key={kind} {...target} kind={kind} secondary={kind === "STOP"}
        label={kind === "DECIDE" && practiceOutcome(state) === "UNMET" ? t("reject") : undefined}>
        {kind === "QUOTE" && (
          <>
            <label>{t("amountEUR")}<input name="amount" inputMode="decimal" required /></label>
            <label className={styles.check}><input type="checkbox" name="recurring" />{t("recurring")}</label>
            <p className={styles.meta}>{t("once")}{changeQuote && " " + t("freshAdvice")}</p>
          </>
        )}
        {kind === "RESPOND" && (
          <label>{t("choiceLabel")}
            <select name="choice" required defaultValue="">
              <option value="" disabled>{t("choose")}</option>
              {choices.map(choice => <option key={choice} value={choice}>{t(`choice.${choice}`)}</option>)}
            </select>
          </label>
        )}
        {kind === "REVISE" && (
          <>
            <label>{t("terms")}<textarea name="terms" maxLength={2000} required defaultValue={state.terms} /></label>
            <p className={styles.meta}>{t("freshConsent")}</p>
          </>
        )}
        <label>{t(`evidence.${kind}`)}<textarea name="evidence" required maxLength={2000} /></label>
      </PracticeForm>
    );
    if (kind === "REVISE" || kind === "STOP" || changeQuote) {
      return (
        <details key={kind} data-form={kind}>
          <summary>{changeQuote ? t("changeQuote") : t(`submit.${kind}`)}</summary>
          {form}
        </details>
      );
    }
    return form;
  };
  const direct = (kind: Kind) => ["CLAIM", "PASS", "RELEASE"].includes(kind);
  return (
    <div className={styles.controls}>
      {actions.some(direct) && <div className={styles.inline}>{actions.filter(direct).map(move)}</div>}
      {actions.filter(kind => !direct(kind)).map(move)}
    </div>
  );
}
