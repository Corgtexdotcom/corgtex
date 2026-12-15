import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ChevronDown, Sparkles } from "lucide-react";
import type { FocusCopy, Intent } from "./focus-copy";
import type { FocusItem } from "./focus-order";
import { postFocusReply, suggestQuestion, updateFocusTask, type FocusDetail, type Suggestion } from "./focus-task";
import styles from "./focus.module.css";

type Message = Exclude<Intent, "edit" | "start">;
export type FocusDraft = {
  intent?: Intent;
  messages?: Partial<Record<Message, string>>;
  preview?: Suggestion;
  title?: string;
  notes?: string;
  day?: string;
};

export function FocusComposer({ item, detail, workspaceId, locale, t, save, draft, change, children, invalidate }: {
  item: FocusItem; detail: FocusDetail; workspaceId: string; locale: string; t: FocusCopy;
  save: (intent: Intent, write: () => Promise<void>) => void;
  draft: FocusDraft; change: (draft: FocusDraft) => void; children: ReactNode;
  invalidate: (code: "stale" | "unavailable") => void;
}) {
  const options: Intent[] = [];
  if (detail.canDiscuss) options.push("question", "call", "comment");
  if (detail.canEdit) {
    options.push("edit");
    if (item.status === "OPEN") options.push("start");
    options.push("complete");
  }
  const last = detail.discussion.at(-1);
  const missing = !detail.body?.trim() && !last && !detail.checklist.next;
  const suggested = missing && detail.canDiscuss ? "question" :
    last && detail.canDiscuss ? "comment" : options.includes("start") ? "start" : detail.canDiscuss ? "comment" : "edit";

  // Preview separately so a late response cannot replace any private work.
  const preview = detail.canSuggest && detail.canDiscuss ? draft.preview : undefined;
  const [state, setState] = useState<"pending" | "failed">();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  function edit(fields: Partial<FocusDraft>) {
    request.current?.abort();
    request.current = null;
    setState(undefined);
    change({ ...draft, ...fields });
  }
  async function assist() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState("pending");
    try {
      const response = await suggestQuestion(workspaceId, detail, locale, controller.signal);
      if (controller.signal.aborted) return;
      change({ ...draft, preview: response });
      setState(undefined);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof Error && (error.message === "unavailable" || error.message === "stale")) {
        invalidate(error.message);
      } else setState("failed");
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  const intent = preview ? "question" : draft.intent && options.includes(draft.intent) ? draft.intent : suggested;
  const drafts = { ...t.draft, complete: "", ...draft.messages, ...(preview && { question: preview.draft }) };
  const title = draft.title ?? item.title;
  const notes = draft.notes ?? detail.body ?? "";
  const originalDay = item.due?.slice(0, 10) ?? "";
  const day = draft.day ?? originalDay;
  const changes = {
    ...(title.trim() !== item.title && { title: title.trim() }),
    ...(notes !== (detail.body ?? "") && { bodyMd: notes || null }),
    ...(day !== originalDay && { dueAt: day ? day + "T00:00:00.000Z" : null }),
  };
  const disabled = intent === "edit" ? !title.trim() || Object.keys(changes).length === 0 :
    intent !== "start" && !drafts[intent].trim();

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled) return;
    request.current?.abort();
    request.current = null;
    setState(undefined);
    save(intent, () => {
      if (intent === "edit") return updateFocusTask(workspaceId, item.id, item.version, changes, item.updatedAt);
      if (intent === "start") return updateFocusTask(workspaceId, item.id, item.version, { status: "IN_PROGRESS" }, item.updatedAt);
      if (intent === "complete") return updateFocusTask(workspaceId, item.id, item.version, {
        status: "COMPLETED", completedVia: drafts.complete.trim(),
      }, item.updatedAt);
      return postFocusReply(workspaceId, item.id, intent, drafts[intent], item.version, item.updatedAt);
    });
  }

  return <form className={styles.composer} onSubmit={submit} method="post" autoComplete="off">
    {detail.canDiscuss && detail.canSuggest && <div className={styles.assist}>
      {preview ? <button type="button" className={styles.link} data-dismiss-suggestion
        onClick={() => edit({ preview: undefined })}>{t.back}</button> :
        <button type="button" className={styles.link} data-suggest onClick={assist} disabled={state === "pending"}>
          <Sparkles size={16} aria-hidden/>{state === "pending" ? t.thinking : t.suggest}
        </button>}
      <div className={styles.meta} role="status">
        {preview ? <><strong>{t.ai}</strong> · “{preview.quote}”<br/>{preview.reason}</> :
          state === "failed" ? <span data-assist-error>{t.failed}</span> : t.source}
      </div>
    </div>}
    <div className={styles.draft}>
      <div className={styles.picker}>
        <select aria-label={t.choose} name="intent" value={intent} onChange={e => {
          edit({ intent: e.target.value as Intent, preview: undefined });
        }}>
          {options.map(option => <option key={option} value={option}>{t.label[option]}</option>)}
        </select><ChevronDown size={16} aria-hidden/>
      </div>
      {intent !== "edit" && intent !== "start" &&
        <textarea key={preview ? "preview" : intent} rows={3} maxLength={2000} name="message" required value={drafts[intent]}
          aria-label={intent === "complete" ? t.result : t.message} aria-describedby="focus-effect"
          placeholder={intent === "comment" ? t.placeholder : intent === "complete" ? t.result : undefined}
          onChange={e => {
            if (preview) edit({ preview: { ...preview, draft: e.target.value } });
            else edit({ intent, messages: { ...draft.messages, [intent]: e.target.value } });
          }} />}
    </div>
    {intent === "edit" && <>
      <label>{t.title}<input required name="title" value={title} onChange={e => edit({ title: e.target.value })} /></label>
      <label>{t.notes}<textarea rows={4} name="bodyMd" value={notes} onChange={e => edit({ notes: e.target.value })} /></label>
      <label>{t.date}<input type="date" max="9999-12-31" name="dueAt" value={day} onChange={e => edit({ day: e.target.value })} /></label>
    </>}
    {intent === "complete" && detail.checklist.done < detail.checklist.total && <p>{t.incomplete}</p>}
    <p id="focus-effect" aria-live="polite" className={styles.meta}>
      {intent === "call" ? t.unbooked : intent === "edit" ? t.editNote : intent === "start" ? t.startNote
        : intent === "complete" ? t.completeNote : t.shared}
    </p>
    <div className={styles.actions}>
      <button key={preview ? "preview" : intent} type="submit" data-submit-task disabled={disabled || state === "pending"}
        onClick={e => { if (e.detail > 1) e.preventDefault(); }}>{t.submit[intent]}</button>
      {children}
    </div>
  </form>;
}
