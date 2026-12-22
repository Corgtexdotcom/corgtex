"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowRight, BookOpen, CircleAlert, RefreshCw, Search, X } from "lucide-react";
import type { PracticeSearchItem, PracticeSearchResult } from "@corgtex/domain";
import { readSearchPage, nextChange, type SearchRequest } from "./search-response";
import { Spending } from "./SpendingPanel";
import { spendingCopy } from "./spending-copy";
import { sameSpendingRecord, type SpendingCheck } from "./spending";
import styles from "./finder.module.css";

type Props = { workspaceId: string; base: string; initial: PracticeSearchResult | null };

function Stamp({ when }: { when: string }) {
  const locale = useLocale();
  const date = new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });
  return <time dateTime={when}>{date.format(new Date(when))} UTC</time>;
}

type MatchProps = {
  item: PracticeSearchItem;
  base: string;
  check: SpendingCheck | null;
  update: (check: SpendingCheck | null) => void;
  verify: (check: SpendingCheck) => void;
};

function Match({ item, base, check, update, verify }: MatchProps) {
  const t = useTranslations("practiceFinder");
  const p = useTranslations("practices");
  const day = useTranslations("memberDay");
  const money = new Intl.NumberFormat(useLocale(), { style: "currency", currency: "EUR" });
  const href = base + "/practices?case=" + encodeURIComponent(item.caseId);
  const active = item.applies === "TERMS";
  const ended = ["EXPIRED", "STOPPED", "DECLINED"].includes(item.phase);
  const label = active ? p("now") : p("fallbackNow");
  return (
    <article className={styles.match} data-record={item.caseId} data-phase={item.phase}>
      <div className={styles.line}>
        <span className={styles.kind}>{p("method." + item.method)}</span>
        <span className={"tag " + (active ? "success" : item.phase === "REVIEW" ? "warning" : "")}>{p("phase." + item.phase)}</span>
      </div>
      <h2><a href={href}>{item.title}</a></h2>
      <div className={styles.summary} data-applies={item.applies}>
        <h3>{label}</h3>
        <p>{active ? item.terms : item.fallback}</p>
      </div>
      <div className={styles.alternate}>
        <h3>{active ? p("after") : item.phase === "OPEN" ? p("proposed") : p("previousTerms")}</h3>
        <p>{active ? item.fallback : item.terms}</p>
      </div>
      <dl>
        <div><dt>{p("source")}</dt><dd>{item.source}</dd></div>
        {item.method === "ADVICE" && item.ceilingCents !== undefined && (
          <div><dt>{item.quoteRevision ? p("numberedLimit", { number: item.quoteRevision }) : p("quoteLimit")}</dt>
            <dd>{item.amountCents === undefined ? p("noQuote") : money.format(item.amountCents / 100)} / {money.format(item.ceilingCents / 100)}</dd>
          </div>
        )}
        {item.method === "BALLOT" && item.rule && <div><dt>{p("bindingRule")}</dt><dd>{p("rule." + item.rule)}</dd></div>}
        <div><dt>{p("lead")}</dt><dd>{item.lead ?? t("checkLead")}</dd></div>
        {item.method === "SHIFT" && !ended &&
          <div><dt>{p("holder")}</dt><dd>{item.owner ?? p("noOwner")}</dd></div>}
        <div><dt>{t("deadline")}</dt><dd><Stamp when={item.endsAt} /></dd></div>
      </dl>
      {item.method === "ADVICE" && (
        <Spending item={item} href={href} check={check} update={update} verify={verify} />
      )}
      <div className={styles.end}>
        {item.signal && item.signal !== "REVIEW" && <span className={styles.signal}>{day("signals." + item.signal)}</span>}
        <a href={href} aria-label={t("detailFor", { title: item.title })}>{t("detail")} <ArrowRight size={16} aria-hidden /></a>
      </div>
    </article>
  );
}

const emptySearch = { query: "", page: 1 };

export function PracticeFinder({ workspaceId, base, initial }: Props) {
  const t = useTranslations("practiceFinder");
  const day = useTranslations("memberDay");
  const locale = useLocale();
  const [value, setValue] = useState("");
  const [ready, setReady] = useState(false);
  const [check, setCheck] = useState<SpendingCheck | null>(null);
  const [state, setState] = useState<{
    status: "loading" | "error" | "ready"; result: PracticeSearchResult | null; request: SearchRequest; restarted?: boolean;
    changed?: boolean;
  }>({
    status: initial ? "ready" : "error", result: initial, request: emptySearch,
  });
  const { result, status } = state;
  const last = useRef<SearchRequest>(emptySearch);
  const revision = useRef(initial?.revision);
  const pending = useRef<AbortController | null>(null);
  const heading = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const search = useCallback(async (request: SearchRequest, moveFocus = false, proposal?: SpendingCheck) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    last.current = request;
    setCheck(null);
    setState({ status: "loading", result: null, request });
    if (moveFocus) heading.current?.focus();
    const timeout = window.setTimeout(() => controller.abort(), 12_000);
    try {
      const fresh = await readSearchPage(workspaceId, request, controller.signal, revision.current);
      if (pending.current !== controller) return;
      // The proposed cost stays in this tab. Verify the reader and the displayed
      // record with the original query before comparing it to the new result.
      const changed = !!proposal && !sameSpendingRecord(revision.current, fresh.result, proposal.caseId);
      if (proposal && !changed) setCheck({ ...proposal, verified: true });
      revision.current = fresh.result.revision;
      last.current = { query: fresh.result.query, page: fresh.result.page };
      setState({ status: "ready", ...fresh, changed, request: last.current });
    } catch {
      if (pending.current === controller) setState({ status: "error", result: null, request });
    } finally {
      clearTimeout(timeout);
      if (pending.current === controller) pending.current = null;
    }
  }, [workspaceId]);

  useEffect(() => {
    setReady(true);
    const recheck = () => { if (!document.hidden && !pending.current) void search(last.current); };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) recheck(); };
    window.addEventListener("focus", recheck);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("focus", recheck);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", recheck);
      pending.current?.abort();
      pending.current = null;
    };
  }, [search]);

  useEffect(() => {
    if (!result) return;
    const when = nextChange(result);
    if (!Number.isFinite(when)) return;
    // The server supplies both timestamps. A device clock offset should
    // never extend the authority of a record.
    const expires = Date.now() + when - Date.parse(result.now);
    let timer: number;
    function check() {
      const left = expires - Date.now();
      if (left > 0) timer = window.setTimeout(check, Math.min(left, 2_147_000_000));
      else if (!pending.current) void search(last.current);
    }
    check();
    return () => clearTimeout(timer);
  }, [result, search]);

  const clear = () => {
    setValue("");
    input.current?.focus();
    void search(emptySearch);
  };
  const query = value.trim().replace(/\s+/g, " ");
  const editing = query !== state.request.query;
  return (
    <div className={styles.root} data-finder data-ready={ready}>
      <form role="search" className={styles.form} autoComplete="off" onSubmit={event => {
        event.preventDefault();
        void search({ query, page: 1 });
      }}>
        <label htmlFor="practice-terms">{t("label")}</label>
        <div className={styles.searchLine}>
          <div className={styles.field}>
            <Search size={19} aria-hidden />
            <input id="practice-terms" aria-describedby="practice-hint" ref={input} type="text" value={value}
              maxLength={160} disabled={!ready} onChange={event => {
                setCheck(null);
                setValue(event.target.value);
              }}
              placeholder={t("placeholder")} enterKeyHint="search" spellCheck={false} />
            {value && <button className={styles.clear} type="button" aria-label={t("clear")} onClick={clear}><X size={18} aria-hidden /></button>}
          </div>
          <button type="submit" disabled={!ready || (status === "loading" && !editing)}>{t("search")}</button>
        </div>
        <p id="practice-hint" className={styles.muted}>{t("hint")}</p>
      </form>
      <div ref={heading} tabIndex={-1} className={styles.status} role="status" aria-live="polite">
        {editing ? t("submitHint") : status === "loading" ? t("checking") : result && (
          <>
            {state.restarted && <span data-search-restarted>{t("restarted")}</span>}
            {state.changed && <span data-spending-changed>{spendingCopy(locale)("changed")}</span>}
            <strong>{t("counts", { count: result.total, active: result.activeTotal })}</strong>
            <span className={styles.muted}>{day("checked")} <Stamp when={result.now} /></span>
          </>
        )}
      </div>
      {!editing && status === "error" && <div className={styles.notice} role="alert">
        <p>{t("failed")}</p>
        <button type="button" onClick={() => void search(last.current)}><RefreshCw size={15} aria-hidden /> {t("retry")}</button>
      </div>}
      {!editing && result && (
        <>
          {result.query && result.activeTotal > 1 && (
            <aside className={styles.notice} data-overlap>
              <CircleAlert aria-hidden size={20} /><p><b>{t("overlap")}</b> {t("checkSources")}</p>
            </aside>
          )}
          {!result.items.length && <div className={styles.notice} data-empty>
            <BookOpen size={20} aria-hidden />
            <p>{result.page > 1 ? day("outOfRange") : t("noAnswer")}</p>
            {(result.query || result.page > 1) && <button type="button" onClick={clear}>{t("all")}</button>}
          </div>}
          <div className={styles.cards}>
            {result.items.map(item => <Match key={item.caseId} item={item} base={base}
              check={check?.caseId === item.caseId ? check : null} update={setCheck}
              verify={proposal => void search(state.request, true, proposal)} />)}
          </div>
          {(result.page > 1 || result.hasMore) && (
            <nav className={styles.pages} aria-label={t("pages")}>
              {result.page > 1 && <button type="button" onClick={() => void search({ query, page: result.page - 1 }, true)}>{day("previous")}</button>}
              <span>{day("page", { page: result.page })}</span>
              {result.hasMore && <button type="button" onClick={() => void search({ query, page: result.page + 1 }, true)}>{day("next")}</button>}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
