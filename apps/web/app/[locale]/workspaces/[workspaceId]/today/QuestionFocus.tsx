"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, ArrowUpRight, ChevronDown, ListPlus, Send } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type { readWorldQuestion } from "@corgtex/domain";
import { OwnWork } from "@/components/OwnWork";
import { watchVisiblePage } from "@/components/world/revalidate";
import styles from "./focus.module.css";

type Props = { workspaceId: string; memberId: string; stepId: string; base: string; history?: string };
type ResponseData = Awaited<ReturnType<typeof readWorldQuestion>>;
type Item = NonNullable<ResponseData["item"]>;
type Revision = NonNullable<ResponseData["revision"]>;
type View = Item | { revision: Revision } | "loading" | "unavailable" | "gone" | "sent";

async function read(api: string, { memberId, workspaceId, stepId }: Props, signal: AbortSignal): Promise<View> {
  try {
    const response = await fetch(api + "?question=" + encodeURIComponent(stepId), {
      cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if ([401, 403, 404].includes(response.status)) return "gone";
    if (!response.ok) return "unavailable";
    const result: ResponseData = await response.json();
    if (result.memberId !== memberId || result.workspaceId !== workspaceId) return "gone";
    // A read proves the checkpoint was answered, possibly in another tab.
    // Only a direct acknowledgement confirms this particular submission.
    if (result.sent && result.revision?.stepId === stepId) return { revision: result.revision };
    return result.item?.stepId === stepId ? result.item : "gone";
  } catch {
    return "unavailable";
  }
}

function Draft({ label, content }: { label: string; content: NonNullable<Revision["original"]> }) {
  return <section>
    <h2>{label}</h2>
    <p className={styles.note} dir="auto">{content.question}</p>
    <p className={styles.note} dir="auto">{content.review}</p>
  </section>;
}

export function QuestionFocus(props: Props) {
  const { base, workspaceId, memberId, stepId } = props;
  const api = `/api/workspaces/${encodeURIComponent(workspaceId)}/world`;
  const t = useTranslations("agentReview");
  const locale = useLocale();
  const [view, setView] = useState<View>("loading");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<"retrySend" | "busy">();
  const [retry, setRetry] = useState(0);
  const closed = view === "gone";
  const answered = typeof view === "object" && "revision" in view;
  const work = typeof view === "object" && ("revision" in view ? view.revision.followUps : view.followUps);

  useEffect(() => {
    if (closed || sending) return;
    return watchVisiblePage(async signal => {
      const result = await read(api, { base, workspaceId, memberId, stepId }, signal);
      if (signal.aborted) return;
      if (result === "gone" || (typeof result === "object" && "revision" in result)) setText("");
      setView(result);
    }, 15_000, true);
  }, [api, base, workspaceId, memberId, stepId, closed, sending, retry]);

  async function reply(item: Item) {
    if (sending || !item.canReply || !text.trim()) return;
    setSending(true);
    setError(undefined);
    try {
      const command = { kind: "AGENT_REPLY", agentId: item.agentId, runId: item.runId, stepId, text: text.trim() };
      const result = await fetch(api, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ memberId, command }),
        redirect: "error", signal: AbortSignal.timeout(20_000),
      });
      if (result.ok && (await result.json()).jobId) {
        setText("");
        setView("sent");
        return;
      }
      setError(result.status === 429 ? "busy" : "retrySend");
    } catch {
      setError("retrySend");
    } finally {
      // Recheck the original checkpoint on any uncertain result. Never
      // replay a POST or move an unsent reply to a different review.
      setView(current => current === "sent" ? current : "loading");
      setSending(false);
    }
  }

  return <div className={styles.root} data-question-focus>
    <header><a href={base + "/today" + (props.history ? props.history + "#reviews" : "")}>
      <ArrowLeft size={16} aria-hidden />{t(props.history ? "backHistory" : "back")}
    </a></header>
    <section className={styles.surface}>
      {typeof view === "string" ? <>
        <h1>{t("title")}</h1>
        <p role="status">{t(view)}</p>
        {view === "unavailable" && <button type="button" className={styles.link} onClick={() => {
          setView("loading");
          setRetry(value => value + 1);
        }}>{t("retry")}</button>}
      </> : "revision" in view ? <div data-revision-detail data-revision-status={view.revision.status}>
        <p className={styles.info}>{view.revision.name} · <time dateTime={view.revision.submittedAt}>
          {new Date(view.revision.submittedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" })} UTC
        </time></p>
        <h1 dir="auto">{view.revision.title}</h1>
        <p role="status">
          {error && <>{t("uncertain")} </>}
          <strong>{t(`revision.${view.revision.status}`)}</strong>{" "}
          {t(`progress.${view.revision.status}`)}
        </p>
        {view.revision.status === "ready" && view.revision.nextStepId &&
          <a href={base + "/today" + (props.history ? props.history + "&" : "?") + "focus=1&question=" + encodeURIComponent(view.revision.nextStepId)}>
            {t("next")}
          </a>}
        <h2>{t("recorded")}</h2>
        <p className={styles.note} dir="auto">{view.revision.feedback}</p>
        {view.revision.original && <details className={styles.thread} data-review-drafts>
          <summary>
            {t(view.revision.revised ? "compareDrafts" : "readOriginal")}
            <ChevronDown size={18} aria-hidden />
          </summary>
          <div className={styles.drafts}>
            <Draft label={t("originalDraft")} content={view.revision.original} />
            {view.revision.revised && <Draft label={t("revisedDraft")} content={view.revision.revised} />}
          </div>
        </details>}
      </div> : <>
        <p className={styles.info}>{view.name} · <time dateTime={view.askedAt}>
          {new Date(view.askedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" })} UTC
        </time></p>
        <h1 dir="auto">{view.review.split("\n", 1)[0]}</h1>
        <p className={styles.note} dir="auto">{view.question}</p>
        <details className={styles.thread}>
          <summary>{t("context")}</summary>
          <p className={styles.note} dir="auto">{view.review}</p>
        </details>
        {view.canReply ? <form className={styles.composer} aria-busy={sending}
          onSubmit={event => { event.preventDefault(); void reply(view); }}>
          <label>{t("guidance")}
            <textarea rows={4} required maxLength={4000} value={text} readOnly={sending}
              onChange={event => setText(event.target.value)} />
          </label>
          <p className={styles.meta}>{t("effect")}</p>
          {error && <p role="alert">{t(error)}</p>}
          <div className={styles.actions}>
            <button type="submit" className="primary" disabled={!text.trim() || sending}>
              <Send size={16} aria-hidden /> {t(sending ? "sending" : "send")}
            </button>
          </div>
        </form> : <p role="status">{t("paused")}</p>}
      </>}
    </section>
    {work && (!answered || work.length > 0) && (
      <section className={styles.reviewWork} data-review-work aria-labelledby="review-work">
        <h2 id="review-work">{t("work")}</h2>
        {work.map(task => (
          <a key={task.id} href={task.completed
            ? base + "/actions/" + encodeURIComponent(task.id) + "#completion"
            : base + "/world?action=" + encodeURIComponent(task.id)}>
            <span>{t(task.completed ? "outcome" : "openTask")} · <bdi>{task.title}</bdi></span>
            <ArrowUpRight size={16} aria-hidden />
          </a>
        ))}
        {!answered && <>
          <p className={styles.meta}>{t("workHint")}</p>
          <details>
            <summary><ListPlus size={18} aria-hidden />{t("createTask")}</summary>
            <OwnWork base={base} workspaceId={workspaceId} memberId={memberId} reviewStepId={stepId} />
          </details>
        </>}
      </section>
    )}
  </div>;
}
