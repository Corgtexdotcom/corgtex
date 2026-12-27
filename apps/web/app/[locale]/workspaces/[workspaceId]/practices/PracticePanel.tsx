"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { CalendarClock, CheckCheck, Download, MessagesSquare, Printer, Vote } from "lucide-react";
import { OwnWork } from "@/components/OwnWork";
import { WorkspaceEmptyState } from "@/lib/components/ControlPrimitives";
import type { PracticeBoard, PracticeMethod, PracticeRecord, PracticeRule, PracticeState } from "@corgtex/domain";
import { practiceActions, practiceOutcome, previewRule } from "@corgtex/domain/practice-preview";
import { ResponseDraft, NewPractice, PracticeControls, useHydrated } from "./PracticeForms";
import { responseDraftKey, choices, rules } from "./practice-input";
import { expandForPrint, pageQuery, verifySnapshot } from "./practice-snapshot";
import { quoteHistory } from "@/lib/practice-quote";
import { shiftTiming } from "@/lib/practice-timing";
import { printVerifiedHandoff } from "@/lib/verified-print";
import styles from "./practices.module.css";

const icons = { SHIFT: CalendarClock, ADVICE: MessagesSquare, CONSENT: CheckCheck, BALLOT: Vote };
type Panel = { workspaceId: string; board: PracticeBoard; focused: boolean; preset?: PracticeMethod };
type Lookup = { person: (id: string) => string; date: (at: string) => string; cost: (amount?: number) => string };
type Tool = "print" | "txt" | "json";

async function saveFile(record: PracticeRecord, workspaceId: string, locale: string, format: "txt" | "json", signal: AbortSignal) {
  const params = new URLSearchParams({ format, locale, version: String(record.version), phase: record.state.phase });
  const path = `/api/workspaces/${encodeURIComponent(workspaceId)}/practices/${encodeURIComponent(record.caseId)}/handoff`;
  const response = await fetch(`${path}?${params}`, { cache: "no-store", redirect: "error", signal });
  const expected = format === "json" ? "application/json" : "text/plain";
  if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== expected) return false;
  const blob = await response.blob();
  if (signal.aborted || !blob.size) return false;
  const anchor = document.createElement("a");
  anchor.download = `practice-${record.caseId}-v${record.version}.${format}`;
  anchor.href = URL.createObjectURL(blob);
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
  return true;
}

function VotePreview({ state, memberId }: { state: PracticeState; memberId: string }) {
  const t = useTranslations("practices");
  const [rule, setRule] = useState<PracticeRule | undefined>(state.rule);
  if (!rule || !state.rule) return null;
  const votes = state.eligibleIds.map(id => state.decisions[id] ?? null);
  const missing = votes.filter(vote => vote === null).length;
  const adopted = previewRule(state.rule, votes);
  const pending = missing > 0 && adopted !== "REVIEW";
  const comparison = rule !== state.rule ? previewRule(rule, votes) : null;
  const mine = state.decisions[memberId];
  return (
    <div className={styles.ballot}>
      <h3>{t("bindingRule")} · {t(`rule.${state.rule}`)}</h3>
      <p>{t(`ruleText.${state.rule}`)}</p>
      <ul className={styles.counts}>
        {choices.map(item => <li key={item}>{t(`choice.${item}`)} <b>{votes.filter(vote => vote === item).length}</b></li>)}
        <li>{t("missing")} <b>{missing}</b></li>
      </ul>
      {state.phase === "OPEN" && (
        <p data-outcome={pending ? "PENDING" : adopted}>
          <b>{t("voteCount", { count: votes.length - missing, total: votes.length })}</b>{" "}
          {pending ? t("votePending") : t(`result.${adopted}`)}
        </p>
      )}
      <div className={styles.interactive}>
        <label>{t("compare")}
          <select name="previewRule" value={rule} onChange={e => setRule(e.target.value as PracticeRule)}>
            {rules.map(item => <option key={item} value={item}>{t(`rule.${item}`)}</option>)}
          </select>
        </label>
        <output aria-live="polite" data-outcome={comparison ?? undefined}>
          {comparison && <><b>{t("previewOnly")} · {t(`result.${comparison}`)}</b>{" "}{t(`ruleText.${rule}`)}{" "}</>}
          {t("compareHint")}
        </output>
      </div>
      {mine && <p className={styles.notice} data-my-vote={mine}>{t("recordedVote")} · <b>{t(`choice.${mine}`)}</b></p>}
    </div>
  );
}

// Read back just one change. Don't attach an older objection to a revision
// the participant skipped, or show a superseded response as their last one.
function previousConsent(events: PracticeRecord["events"], memberId: string) {
  let reason: string | undefined;
  let response: Extract<PracticeRecord["events"][number]["step"], { kind: "RESPOND" }> | undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    const { step, actorId } = events[i];
    if (reason === undefined) {
      if (step.kind === "REVISE") reason = step.evidence;
    } else if (step.kind === "OPEN" || step.kind === "REVISE") {
      return { terms: step.terms, reason, response };
    } else if (step.kind === "RESPOND" && actorId === memberId && !response) {
      response = step;
    }
  }
}

function ConsentReview({ record, memberId }: { record: PracticeRecord; memberId: string }) {
  const t = useTranslations("practices");
  const { state, events, activeIds } = record;
  if (!activeIds.includes(memberId) || !state.eligibleIds.includes(memberId)) return null;
  const mine = state.decisions[memberId];
  const previous = state.revision > 1 ? previousConsent(events, memberId) : undefined;
  if (!previous && !mine) return null;
  return (
    <div className={styles.quote} data-consent-review>
      {previous && <>
        <h3>{t("revision", { number: state.revision - 1 })}</h3>
        <p dir="auto">{previous.terms}</p>
        {previous.response && <>
          <p><b>{t("earlierResponse")} · {t(`choice.${previous.response.choice}`)}</b></p>
          <p dir="auto">{previous.response.evidence}</p>
        </>}
        <p><b>{t("revisionReason")}</b></p>
        <p dir="auto">{previous.reason}</p>
      </>}
      <p className={styles.notice}>
        <b>{t("revision", { number: state.revision })}</b>
        {mine ? <>{t("recordedResponse")} · <b>{t(`choice.${mine}`)}</b></>
          : t(state.phase === "OPEN" ? "respondAgain" : "noResponse")}
      </p>
    </div>
  );
}

function NextStep({ state, person, soleVolunteer }: { state: PracticeState; person: Lookup["person"]; soleVolunteer?: string }) {
  const t = useTranslations("practices");
  if (state.phase !== "OPEN") {
    return t(`next.${state.phase}`);
  }
  const lead = person(state.leadId);
  if (state.method === "SHIFT") {
    return soleVolunteer ? t("next.onlyVolunteer", { name: person(soleVolunteer) }) : t("next.volunteer");
  }
  if (state.method === "ADVICE" && state.amountCents === undefined) return t("next.quote", { lead });
  const responses = state.method === "ADVICE" ? state.advice : state.decisions;
  if (state.method === "CONSENT" && Object.values(state.decisions).some(choice => choice !== "YES")) {
    return t("next.revise", { lead });
  }
  const missing = state.eligibleIds.filter(id => !Object.hasOwn(responses, id)).length;
  if (missing) return t("next.wait", { count: missing });
  if (practiceOutcome(state) === "REVIEW") return t("next.block");
  return t("next.decide", { lead });
}

function Participants({ state, active, person, qualified }: {
  state: PracticeState; active: ReadonlySet<string>; person: Lookup["person"]; qualified: number;
}) {
  const t = useTranslations("practices");
  const total = state.eligibleIds.length;
  const count = qualified === total ? total : t("qualifiedCount", { qualified, total });
  return (
    <details data-handoff="participants" className={styles.responses} open={total <= 6}>
      <summary>{t(`participants.${state.method}`)} ({count})</summary>
      <ul>
        {state.eligibleIds.map(id => {
          const choice = state.decisions[id];
          const status = state.method === "SHIFT"
            ? state.ownerId === id ? t("holder") : state.passed.includes(id) ? t("passed") : t("noClaim")
            : state.method === "ADVICE" ? state.advice[id] ?? t("noAdvice") : choice ? t(`choice.${choice}`) : t("missing");
          return (
            <li key={id}>
              <b>{person(id)}{!active.has(id) && " · " + t("unavailable")}</b>
              <span className={choice === "BLOCK" ? styles.block : undefined}>{status}</span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function History({ record, focused, person, cost, date, quotes }: Lookup & {
  record: PracticeRecord; focused: boolean; quotes: ReturnType<typeof quoteHistory>;
}) {
  const t = useTranslations("practices");
  return (
    <details data-handoff="history" open={focused} className={styles.history}>
      <summary>{t("history")} ({record.events.length})</summary>
      <ol>
        {record.events.map(({ step, at, actorId, version }) => (
          <li key={version}>
            <div className={styles.historyLabel}>
              <b>
                {step.kind === "EXPIRE" ? t("automatic") : person(actorId)} · {t(`event.${step.kind}`)}
                {quotes?.byVersion.has(version) && " · " + t("quoteNumber", { number: quotes.byVersion.get(version)! })}
              </b>
              <time dateTime={at}>{date(at)}</time>
            </div>
            {"terms" in step && <p>{step.terms}</p>}
            {step.kind === "QUOTE" && <p>{cost(step.amountCents)}</p>}
            {step.kind === "RESPOND" && <b>{t(`choice.${step.choice}`)}</b>}
            {"evidence" in step && <p>{step.evidence}</p>}
          </li>
        ))}
      </ol>
    </details>
  );
}

function ConflictNotice({ children }: { children: ReactNode }) {
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    notice.current?.focus({ preventScroll: true });
    notice.current?.scrollIntoView({ block: "center" });
  }, []);
  return <p className={styles.notice} data-conflict role="status" tabIndex={-1} ref={notice}>{children}</p>;
}

function DecisionWork({ record, workspaceId, memberId }: {
  record: PracticeRecord; workspaceId: string; memberId: string;
}) {
  const t = useTranslations("practices");
  const base = `/${useLocale()}/workspaces/${encodeURIComponent(workspaceId)}`;
  const { work, caseId, version } = record;
  if (!work) return null;
  return (
    <div className={styles.controls} data-practice-work>
      <h3>{t("decisionWork")}</h3>
      {work.tasks.length > 0 && <>
        <p className={styles.meta}>{t("recentTasks")}</p>
        {work.tasks.map(task => (
          <a key={task.id} className={styles.task}
            href={base + "/actions/" + encodeURIComponent(task.id) + (task.completed ? "#completion" : "")}>
            <strong dir="auto">{task.title}</strong>
            <span>{t(task.completed ? "followUpResult" : "followUpTask")}</span>
          </a>
        ))}
      </>}
      {work.canCreate && <details>
        <summary>{t("createFollowUp")}</summary>
        <OwnWork base={base} workspaceId={workspaceId} memberId={memberId} practice={{ caseId, version }} />
      </details>}
    </div>
  );
}

function PracticeCard({ board, focused, workspaceId, record, busy, onUse, onDenied, onConflict, updated, ...lookup }: Panel & Lookup & {
  onDenied: () => void; onConflict: () => void; updated: boolean;
  record: PracticeRecord; busy: Tool | null; onUse: (tool: Tool) => void;
}) {
  const t = useTranslations("practices");
  const router = useRouter();
  const ready = useHydrated();
  const { person, cost, date } = lookup;
  const { memberId, isAdmin, now } = board;
  const { state, activeIds, caseId, version } = record;
  const { phase, method, leadId, endsAt } = state;
  const timing = shiftTiming(record);
  const Icon = icons[method];
  const quotes = quoteHistory(record);
  const actions = practiceActions(state, { memberId, isAdmin, activeIds, now });
  const active = phase === "ACTIVE";
  const open = phase === "OPEN";
  const currentMembers = new Set(activeIds);
  const volunteers = method === "SHIFT" ? state.eligibleIds.filter(id => currentMembers.has(id)) : undefined;
  const link = `?case=${encodeURIComponent(caseId)}`;
  // Membership changes can leave both version and phase unchanged. Only
  // suppress the rejected snapshot while waiting for a fresh server render.
  const [stale, setStale] = useState<{ record: PracticeRecord; reason: "expired" | "conflict" }>();

  // Do not continue showing a trial as effective on a tab that stayed open past expiry.
  useEffect(() => {
    const remaining = Date.parse(endsAt) - Date.parse(now);
    if (remaining <= 0 || !(active || open || phase === "REVIEW")) return;
    const deadline = Date.now() + remaining;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const delay = deadline - Date.now();
      if (delay > 0) timer = setTimeout(check, Math.min(delay, 2_147_000_000));
      else {
        setStale({ record, reason: "expired" });
        router.refresh();
      }
    };
    check();
    return () => clearTimeout(timer);
  }, [active, endsAt, now, open, phase, record, router]);

  if (stale?.record === record) return (
    <p role="alert">
      {t(stale.reason === "expired" ? "refreshing" : "stale")}{" "}
      <a className="nr-link" href={link}>{t("reload")}</a>
    </p>
  );

  function conflictMessage() {
    if (phase === "REVIEW") return t("reviewChanged");
    if (method === "SHIFT") {
      if (active && state.ownerId) return t("covered", { name: person(state.ownerId) });
      if (open && state.eligibleIds.includes(memberId) && !currentMembers.has(memberId)) return t("shiftEligibilityChanged");
    }
    return t("updated");
  }

  return (
    <article className={styles.card} data-method={method} data-case-id={caseId} data-version={version} data-phase={phase} data-ready={ready}>
      <header className={styles.head}>
        <div className={styles.row}>
          <span className={styles.method}><Icon size={17} aria-hidden="true" />{t(`method.${method}`)}</span>
          <span className={`tag ${active ? "success" : open ? "" : phase === "REVIEW" ? "warning" : "neutral"}`}>
            {t(`phase.${phase}`)}
          </span>
        </div>
        <h2>{focused ? state.title : <a href={link}>{state.title}</a>}</h2>
        <p className={styles.meta}>
          {t("revision", { number: state.revision })}
          {timing.stoppedAt && <> · {t("endedAt")} <time dateTime={timing.stoppedAt}>{date(timing.stoppedAt)}</time></>}
          {" · "}{t(timing.deadlineLabel)} <time dateTime={endsAt}>{date(endsAt)}</time>
        </p>
      </header>
      <div className={styles.body}>
        {updated && <ConflictNotice>{conflictMessage()}</ConflictNotice>}
        <div className={styles.summary}>
          <div className={styles.situation}>
            <h3>{active ? t("now") : open ? t("proposed") : t("previousTerms")}</h3>
            <p>{state.terms}</p>
            <h3>{active ? t("after") : t("fallbackNow")}</h3>
            <p>{state.fallback}</p>
            {state.reason && <><h3>{t(method === "ADVICE" && phase === "REVIEW" ? "pastDecision" : "reason")}</h3><p>{state.reason}</p></>}
          </div>
          <dl className={styles.facts}>
            {method === "SHIFT" && !timing.closed && (
              <div><dt>{t("holder")}</dt><dd>{state.ownerId ? person(state.ownerId) : t("noOwner")}</dd></div>
            )}
            {method === "ADVICE" && (
              <div>
                <dt>{t("quoteLimit")}</dt>
                <dd>{state.amountCents === undefined ? t("noQuote") : cost(state.amountCents)} / {cost(state.ceilingCents)}</dd>
              </div>
            )}
            <div><dt>{t("lead")}</dt><dd>{person(leadId)}{!activeIds.includes(leadId) && " · " + t("unavailable")}</dd></div>
            <div><dt>{t("source")}</dt><dd>{state.source}</dd></div>
            <div><dt>{t("issuer")}</dt><dd>{person(state.issuerId)} · {date(state.openedAt)}</dd></div>
          </dl>
        </div>
        {quotes && (
          <div className={styles.quote}>
            <h3>{t("quoteNumber", { number: quotes.number })} · {cost(state.amountCents)}</h3>
            <p dir="auto">{quotes.scope}</p>
            {quotes.number > 1 && (
              <p className={styles.meta}>{t(quotes.samePrice ? "samePrice" : "newPrice")}</p>
            )}
          </div>
        )}
        <div className={styles.notice}>
          <b>{t("nextLabel")}</b> <NextStep state={state} person={person}
            soleVolunteer={volunteers?.length === 1 && volunteers[0] !== memberId ? volunteers[0] : undefined} />
        </div>
        {method === "BALLOT" && <VotePreview state={state} memberId={memberId} />}
        <Participants state={state} active={currentMembers} person={person} qualified={volunteers?.length ?? state.eligibleIds.length} />
        {method === "CONSENT" && <ConsentReview record={record} memberId={memberId} />}
        {focused && record.work && <DecisionWork record={record} workspaceId={workspaceId} memberId={memberId} />}
        {actions.length > 0 && (
          <PracticeControls record={record} workspaceId={workspaceId} actions={actions} onDenied={onDenied}
            onConflict={() => {
              setStale({ record, reason: "conflict" });
              onConflict();
              router.refresh();
            }} />
        )}
        <History record={record} quotes={quotes} focused={focused} {...lookup} />
        <div className={styles.tools}>
          {focused ? (
            <>
              <p className={styles.meta}>{t("downloadHint")}</p>
              {(["txt", "json"] as const).map(format => (
                <button type="button" className="secondary" data-download={format} key={format}
                  onClick={() => onUse(format)} disabled={!ready || Boolean(busy)}>
                  <Download size={16} aria-hidden="true" />
                  {busy === format ? t("checking") : t(format === "txt" ? "download" : "downloadJson")}
                </button>
              ))}
              <button type="button" className="secondary" onClick={() => onUse("print")} disabled={!ready || Boolean(busy)}>
                <Printer size={16} aria-hidden="true" />{busy === "print" ? t("checking") : t("print")}
              </button>
            </>
          ) : <a href={link} className="nr-link">{t("open")}</a>}
        </div>
      </div>
    </article>
  );
}

export function PracticePanel({ board, workspaceId, focused, preset }: Panel) {
  const t = useTranslations("practices");
  const locale = useLocale();
  const router = useRouter();
  const container = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [denied, setDenied] = useState(false);
  // Announce only the render requested by the conflict. Later foreground checks
  // must not pull focus out of another record's draft.
  const conflict = useRef<string | null>(null);
  const [notice, setNotice] = useState<{ caseId: string; source: PracticeBoard }>();
  useEffect(() => {
    const caseId = conflict.current;
    conflict.current = null;
    setNotice(caseId ? { caseId, source: board } : undefined);
  }, [board]);
  const updatedId = notice?.source === board ? notice.caseId : undefined;

  function discardBoard() {
    pending.current?.abort();
    pending.current = null;
    setDenied(true);
  }

  // A fresh server render supersedes the old check. Keep the panel mounted
  // so only a changed case/version loses its controls, not unrelated drafts.
  const [check, setCheck] = useState<{
    source: PracticeBoard; result: Awaited<ReturnType<typeof verifySnapshot>>; downloadError?: boolean;
  }>();
  const [checking, setChecking] = useState<{ source: PracticeBoard; tool?: Tool }>();
  const current = check?.source === board ? check : undefined;
  const busy = checking?.source === board ? checking : undefined;
  const checkedAt = current?.result.status === "current" ? current.result.now : board.now;
  const locked = Boolean(current && current.result.status !== "current");
  const query = focused ? `?case=${encodeURIComponent(board.items[0].caseId)}` : pageQuery(board.page, board.through);
  const url = `/api/workspaces/${encodeURIComponent(workspaceId)}/practices${query}`;
  const verify = useCallback(async (tool?: Tool) => {
    // Coalesce focus + visibility events. Each tool starts its own check.
    if (!container.current || (!tool && pending.current)) return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setChecking({ source: board, tool });
    const timeout = setTimeout(() => request.abort(), 15_000);
    const result = await verifySnapshot(board, url, request.signal);
    const file = tool === "txt" || tool === "json";
    const saved = file && result.status === "current" && pending.current === request
      ? await saveFile(board.items[0], workspaceId, locale, tool, request.signal).catch(() => false) : false;
    clearTimeout(timeout);
    if (pending.current !== request) return;
    pending.current = null;
    setChecking(undefined);
    if (tool === "print" && result.status === "current") {
      flushSync(() => setCheck({ source: board, result }));
      if (container.current) await printVerifiedHandoff(container.current);
    } else {
      setCheck({
        source: board, result: file && !saved && result.status === "current" ? { status: "retry" } : result,
        downloadError: file && !saved,
      });
      if (!tool && result.status === "changed") router.refresh();
    }
  }, [board, url, locale, workspaceId, router]);

  useEffect(() => {
    const onFocus = () => { if (!document.hidden) void verify(); };
    const onRestore = (event: PageTransitionEvent) => { if (event.persisted) onFocus(); };
    window.addEventListener("focus", onFocus);
    window.addEventListener("pageshow", onRestore);
    document.addEventListener("visibilitychange", onFocus);
    const cleanupPrint = expandForPrint(() => container.current?.querySelectorAll<HTMLDetailsElement>("details[data-handoff]") ?? []);
    return () => {
      pending.current?.abort();
      pending.current = null;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pageshow", onRestore);
      document.removeEventListener("visibilitychange", onFocus);
      cleanupPrint();
    };
  }, [verify]);

  if (denied || current?.result.status === "revoked") return (
    <p className="form-message form-message-error" role="alert">
      {t(denied ? "accessChanged" : "stale")} <a className="nr-link" href={query}>{t("reload")}</a>
    </p>
  );
  const dates = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });
  const stamp = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "medium" });
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" });
  const names = new Map(board.members.map(({ id, name }) => [id, name]));
  const lookup: Lookup = {
    person: id => names.get(id) ?? t("unknown"),
    date: at => dates.format(new Date(at)) + " UTC",
    cost: amount => amount === undefined ? t("unknown") : money.format(amount / 100),
  };
  return (
    <>
    {locked && <p className="form-message form-message-error" role="alert">
      {t(current?.downloadError ? "downloadError" : "stale")}{" "}
      <button type="button" disabled={Boolean(busy)} onClick={() => void verify()}>{t("reload")}</button>
    </p>}
    <div className={locked ? undefined : styles.board} ref={container}
      hidden={locked} inert={locked || Boolean(busy)}
      onSubmitCapture={event => {
        if (locked || pending.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      <p className={styles.printInstructions} data-print-instructions>{t("printInstructions")}</p>
      <p className={styles.meta}>
        {t("checkedAt")} <time dateTime={checkedAt}>{stamp.format(new Date(checkedAt))} UTC</time>
        <span className={styles.printNote}> {t("printNote")}</span>
      </p>
      {updatedId && !board.items.some(record => record.caseId === updatedId) && (
        <ConflictNotice>
          {t("offPage")}{" "}
          <a className="nr-link" href={`?case=${encodeURIComponent(updatedId)}`}>{t("openUpdated")}</a>
        </ConflictNotice>
      )}
      {board.isAdmin && !focused && <NewPractice onDenied={discardBoard} board={board} workspaceId={workspaceId} preset={preset} />}
      {board.items.length === 0 && (board.page > 1
        ? <p className="muted">{t("last")}</p>
        : <WorkspaceEmptyState title={t("empty")} description={t("emptyDetail")} />)}
      {board.items.map(record => {
        const key = responseDraftKey(record, board.memberId);
        const card = (
          <PracticeCard key={`${record.caseId}-${record.version}-${record.state.phase}`}
            record={record} board={board} focused={focused} workspaceId={workspaceId}
            onDenied={discardBoard} onConflict={() => { conflict.current = record.caseId; }}
            updated={updatedId === record.caseId}
            busy={busy?.tool ?? null} onUse={tool => void verify(tool)} {...lookup} />
        );
        return key ? <ResponseDraft key={key}>{card}</ResponseDraft> : card;
      })}
      {!focused && (board.page > 1 || board.hasMore) && (
        <nav aria-label={t("pages")} className={styles.row}>
          <a className="nr-link" href={pageQuery(1)}>{t("latest")}</a>
          {board.page > 1 && <a className="nr-link" href={pageQuery(board.page - 1, board.through)}>{t("previous")}</a>}
          {board.hasMore && <a className="nr-link" href={pageQuery(board.page + 1, board.through)}>{t("nextPage")}</a>}
        </nav>
      )}
    </div>
    </>
  );
}
