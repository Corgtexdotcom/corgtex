"use client";

import { createContext, useContext, useId, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { PracticeBoard, PracticeCommand, PracticeMethod, PracticeRecord, PracticeRule, PracticeStep } from "@corgtex/domain";
import { practiceOutcome } from "@corgtex/domain/practice-preview";
import { choices, methods, readStep, rules } from "./practice-input";
import { canSubmit, sendPractice, type Attempt } from "./practice-request";
import styles from "./practices.module.css";

type Kind = PracticeStep["kind"];
type Target = { workspaceId: string; onDenied: () => void; record?: PracticeRecord; onConflict?: () => void };

// The server markup must never submit a native POST before React takes over.
const subscribe = () => () => {};
export function useHydrated() {
  return useSyncExternalStore(subscribe, () => true, () => false);
}

// All actions on one record share a single outstanding command. Other records keep their own drafts.
function useSubmission({ workspaceId, record, onDenied, onConflict }: Target) {
  const ready = useHydrated();
  const [attempt, setAttempt] = useState<Attempt>();
  const inFlight = useRef(false);
  const uncertain = useRef<PracticeCommand | null>(null);

  async function submit(kind: Kind, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || inFlight.current || !canSubmit(attempt, kind)) return;
    const step = uncertain.current?.step ?? readStep(kind, new FormData(event.currentTarget));
    if (!step) {
      setAttempt({ kind, error: "INVALID_INPUT" });
      return;
    }
    const command = uncertain.current ?? {
      step, expectedVersion: record?.version ?? 0,
      caseId: record?.caseId ?? crypto.randomUUID(), requestId: crypto.randomUUID(),
    };
    inFlight.current = true;
    setAttempt({ kind });
    const result = await sendPractice(workspaceId, command);
    if (result === "SAVED") {
      window.location.assign(`?case=${encodeURIComponent(command.caseId)}`);
      return;
    }
    if (result === "DENIED") return onDenied();
    // A named participant can lose eligibility without a new turn. Re-read
    // existing records, but keep setup errors on the unsaved opening form.
    if (onConflict && (result === "VERSION_CONFLICT" || result === "INVALID_STATE" || result === "FORBIDDEN")) {
      return onConflict();
    }
    uncertain.current = result === "UNKNOWN" ? command : null;
    inFlight.current = false;
    setAttempt({ kind, error: result });
  }

  return { ready, attempt, submit };
}

function PracticeForm({ submission, kind, children, label, secondary }: {
  submission: ReturnType<typeof useSubmission>;
  kind: Kind;
  children?: ReactNode;
  label?: string;
  secondary?: boolean;
}) {
  const t = useTranslations("practices");
  const { ready, attempt, submit } = submission;
  const pending = attempt?.kind === kind && !attempt.error;
  const error = attempt?.kind === kind ? attempt.error : undefined;
  const disabled = !ready || !canSubmit(attempt, kind);
  const reload = error && (disabled || error === "UNKNOWN");

  return (
    <form onSubmit={event => void submit(kind, event)} method="post" data-step={kind} data-ready={ready} aria-busy={!ready || pending} className={styles.form}>
      {children && <fieldset disabled={disabled || error === "UNKNOWN"}>{children}</fieldset>}
      {error && (
        <div className="form-message form-message-error" role="alert">
          {t(`errors.${error}`)}{" "}
          {reload && <a href="" className="nr-link">{t("reload")}</a>}
        </div>
      )}
      <button type="submit" data-step={kind} disabled={disabled} className={secondary ? "secondary" : undefined}>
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

export function NewPractice({ workspaceId, board, preset, onDenied }: Target & { board: PracticeBoard; preset?: PracticeMethod }) {
  const t = useTranslations("practices");
  const submission = useSubmission({ workspaceId, onDenied });
  const [method, setMethod] = useState<PracticeMethod>(preset ?? "SHIFT");
  const [expanded, setExpanded] = useState(Boolean(preset));
  const [lead, setLead] = useState("");
  const [rule, setRule] = useState<PracticeRule>("ALL_RESPOND");

  return (
    <details className={styles.new} open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary data-new-practice="true">{t("new")}</summary>
      <PracticeForm submission={submission} kind="OPEN">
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

type Draft = { choice: string; evidence: string; version: number };
const ResponseContext = createContext<{ draft: Draft; edit: (next: Draft) => void } | null>(null);

// Only these two fields survive a record refresh. Keep commands, retries and
// the lead's decision form tied to the exact version they were started on.
export function ResponseDraft({ children }: { children: ReactNode }) {
  const [draft, edit] = useState<Draft>({ choice: "", evidence: "", version: 0 });
  return <ResponseContext.Provider value={{ draft, edit }}>{children}</ResponseContext.Provider>;
}

function ResponseFields({ version, consent }: { version: number; consent: boolean }) {
  const t = useTranslations("practices");
  const response = useContext(ResponseContext);
  const visibility = useId();
  const description = response ? visibility : undefined;
  const kept = response && response.draft.version !== version && (response.draft.choice || response.draft.evidence);
  return (
    <>
      {kept && <p className={styles.notice} role="status">{t(consent ? "responseDraft" : "voteDraft")}</p>}
      {response && <p className={styles.meta} id={visibility}>{t(consent ? "responseVisibility" : "voteVisibility")}</p>}
      <label>{t("choiceLabel")}
        <select name="choice" required aria-describedby={description}
          value={response?.draft.choice} defaultValue={response ? undefined : ""}
          onChange={event => response?.edit({ ...response.draft, choice: event.target.value, version })}>
          <option value="" disabled>{t("choose")}</option>
          {choices.map(choice => <option key={choice} value={choice}>{t(`choice.${choice}`)}</option>)}
        </select>
      </label>
      <label>{t("evidence.RESPOND")}
        <textarea name="evidence" required maxLength={2000} aria-describedby={description}
          value={response?.draft.evidence}
          onChange={event => response?.edit({ ...response.draft, evidence: event.target.value, version })} />
      </label>
    </>
  );
}

export function PracticeControls({ actions, ...target }: Required<Target> & { actions: Kind[] }) {
  const t = useTranslations("practices");
  const { state } = target.record;
  const submission = useSubmission(target);
  const move = (kind: Kind) => {
    if (kind === "CLAIM" || kind === "PASS" || kind === "RELEASE") {
      return <PracticeForm key={kind} submission={submission} kind={kind} secondary={kind !== "CLAIM"} />;
    }
    const changeQuote = kind === "QUOTE" && state.amountCents !== undefined;
    const form = (
      <PracticeForm key={kind} submission={submission} kind={kind} secondary={kind === "STOP"}
        label={kind === "DECIDE" && practiceOutcome(state) === "UNMET" ? t("reject") : undefined}>
        {kind === "QUOTE" && (
          <>
            <label>{t("amountEUR")}<input name="amount" inputMode="decimal" required /></label>
            <label className={styles.check}><input type="checkbox" name="recurring" />{t("recurring")}</label>
            <p className={styles.meta}>{t("once")}{changeQuote && " " + t("freshAdvice")}</p>
          </>
        )}
        {kind === "REVISE" && (
          <>
            <label>{t("terms")}<textarea name="terms" maxLength={2000} required defaultValue={state.terms} /></label>
            <p className={styles.meta}>{t("freshConsent")}</p>
          </>
        )}
        {kind === "RESPOND" ? <ResponseFields version={target.record.version} consent={state.method === "CONSENT"} /> : (
          <label>{t(`evidence.${kind}`)}<textarea name="evidence" required maxLength={2000} /></label>
        )}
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
