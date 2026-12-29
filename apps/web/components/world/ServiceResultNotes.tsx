"use client";

import { useEffect, useRef, useState } from "react";
import type { readClientReplyHistory, WorldSnapshot } from "@corgtex/domain";
import { useFormatter, useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { BatchWorkLinks } from "./BatchWorkLinks";
import { watchVisiblePage } from "./revalidate";
import styles from "./service-result.module.css";

type Batch = WorldSnapshot["batches"][number];
type Result = NonNullable<Batch["serviceResult"]>;
type Work = { base?: string; followUps?: Batch["followUps"] };
type History = Awaited<ReturnType<typeof readClientReplyHistory>>;
type Selection = Pick<History, "workspaceId" | "memberId" | "batchId"> & { base?: string };

const replyLabel = { accepted: "clientAccepted", changes: "clientChanges", update: "clientUpdate" } as const;

function Reply({ item, linked, base, followUps }: Work & { item: History["items"][number]; linked: boolean }) {
  const t = useTranslations("memberDay");
  const format = useFormatter();
  const marker = useRef<HTMLElement>(null);
  useEffect(() => {
    if (linked && document.activeElement === document.body) marker.current?.scrollIntoView({ block: "center" });
  }, [linked]);
  return <>
    {linked && <strong ref={marker} className={styles.source} data-linked-reply={item.version}>
      {t("linkedReply", { version: item.version })}
    </strong>}
    <strong>{t(replyLabel[item.decision])}</strong>
    <p dir="auto">{item.note}</p>
    <small>{t("clientReported")} · {t("requestVersion", { version: item.version })}<br />
      <time dateTime={item.recordedAt}>{format.dateTime(new Date(item.recordedAt), {
        dateStyle: "medium", timeStyle: "short", timeZone: "UTC",
      })} UTC</time>
    </small>
    {base && followUps && <BatchWorkLinks base={base} items={followUps} version={item.version} />}
  </>;
}

function EarlierReplies({ workspaceId, memberId, batchId, latest, linked, base }: Selection & {
  latest: NonNullable<Result["clientReply"]>; linked?: number;
}) {
  const t = useTranslations("memberDay");
  // Only replies advance a completed request. readClientReplyHistory serves five per page.
  const [page, setPage] = useState(linked ? Math.ceil((latest.version - linked) / 5) : 0);
  const [history, setHistory] = useState<History | "error">();
  const [retry, setRetry] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const version = latest.version;

  useEffect(() => {
    if (!page) return;
    let expiry: ReturnType<typeof setTimeout>;
    const hide = () => { setPage(0); setHistory(undefined); };
    const onVisibility = () => { if (document.hidden) hide(); };
    const stop = watchVisiblePage(async signal => {
      try {
        const params = new URLSearchParams({ clientReplies: batchId, version: String(version), page: String(page) });
        const response = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/world?${params}`, {
          cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        });
        if (!response.ok) throw Error();
        const data: History = await response.json();
        if (signal.aborted || document.hidden) return;
        if (data.workspaceId !== workspaceId || data.memberId !== memberId || data.batchId !== batchId
          || data.version !== version || data.page !== page) throw Error();
        clearTimeout(expiry);
        if (data.expiresAt) {
          const remaining = Date.parse(data.expiresAt) - Date.now();
          if (!(remaining > 0)) throw Error();
          if (remaining < 2_147_483_647) expiry = setTimeout(hide, remaining);
        }
        setHistory(data);
      } catch {
        if (!signal.aborted) setHistory("error");
      }
    }, 20_000, true);
    window.addEventListener("pagehide", hide);
    window.addEventListener("offline", hide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      clearTimeout(expiry);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("offline", hide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [workspaceId, memberId, batchId, version, page, retry]);

  function show(next: number) {
    setHistory(undefined);
    setPage(next);
    trigger.current?.focus();
  }
  return <div className={styles.history} data-reply-history>
    <button ref={trigger} type="button" aria-expanded={page > 0} onClick={() => show(page ? 0 : 1)}>
      {t("earlierReplies", { count: latest.earlier })}<ChevronDown size={16} aria-hidden />
    </button>
    {page > 0 && <div aria-live="polite">
      {history === "error" ? <>
        <p>{t("replyUnavailable")}</p>
        <button type="button" onClick={() => { show(page); setRetry(n => n + 1); }}>{t("retryReplies")}</button>
      </> : !history ? <small>{t("loadingReplies")}</small> : <>
        <ol>
          {history.items.map(item => <li key={item.version} data-reply-version={item.version}>
            <Reply base={base} followUps={history.followUps} item={item} linked={item.version === linked} />
          </li>)}
        </ol>
        {latest.earlier > history.size && <div className={styles.pages}>
          {page > 1 && <button type="button" onClick={() => show(page - 1)}>{t("newerReplies")}</button>}
          {page * history.size < latest.earlier &&
            <button type="button" onClick={() => show(page + 1)}>{t("olderReplies")}</button>}
        </div>}
      </>}
    </div>}
  </div>;
}

export function ServiceResultNotes({ result, stage, ...selection }: Selection & { result: Result; stage: string }) {
  const t = useTranslations("memberDay");
  const { correction, finalHandoff, clientReply } = result;
  const [linked, setLinked] = useState<number>();
  const version = clientReply?.version;
  const earlier = clientReply?.earlier;
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const target = Number(query.get("replyVersion"));
    setLinked(query.get("batchId") === selection.batchId && version && earlier !== undefined
      && Number.isSafeInteger(target) && target <= version && target >= version - earlier ? target : undefined);
  }, [selection.batchId, version, earlier]);
  return <>
    {correction && <>
      <div><strong>{t("lastChange")}</strong><p dir="auto">{correction.requested}</p></div>
      <div><strong>{t("changeReply")}</strong><p dir="auto">{correction.handoff ?? t("missingHandoff")}</p></div>
    </>}
    {finalHandoff !== undefined && <div>
      <strong>{t("finalHandoff", { stage })}</strong>
      <p dir="auto">{finalHandoff ?? t("missingHandoff")}</p>
    </div>}
    {clientReply ? <>
      <div className={styles.current} data-client-reply={clientReply.decision}>
        <small>{t("latestReply")}</small>
        <Reply base={selection.base} followUps={clientReply.followUps} item={clientReply} linked={clientReply.version === linked} />
        {clientReply.decision === "update" && (clientReply.priorDecision ? <div className={styles.prior}>
          <small>{t("lastClientDecision")} · {t("requestVersion", { version: clientReply.priorDecision.version })}</small>
          <strong>{t(replyLabel[clientReply.priorDecision.decision])}</strong>
        </div> : <small>{t("noClientDecision")}</small>)}
      </div>
      {clientReply.earlier > 0 && <EarlierReplies key={`${selection.batchId}-${clientReply.version}-${linked}`}
        {...selection} latest={clientReply} linked={linked} />}
    </> : <small>{t("internalResult")}</small>}
  </>;
}
