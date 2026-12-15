import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ChevronDown, Sparkles } from "lucide-react";
import type { FocusCopy, Intent } from "./focus-copy";
import type { FocusItem } from "./focus-order";
import { postFocusReply, suggestStep, updateFocusTask, type FocusDetail, type Suggestion } from "./focus-task";
import { prepareFocus } from "./focus-preparation";
import styles from "./focus.module.css";

type Message = Exclude<Intent, "edit" | "start" | "wait" | "step">;
export type FocusDraft = {
  intent?: Intent;
  messages?: Partial<Record<Message, string>>;
  preview?: Suggestion;
  basis?: string;
  prepared?: Message;
  title?: string;
  notes?: string;
  day?: string;
};

export function FocusComposer({ item, detail, workspaceId, locale, t, save, draft, change, children, invalidate, remind }: {
  item: FocusItem; detail: FocusDetail; workspaceId: string; locale: string; t: FocusCopy;
  save: (intent: Exclude<Intent, "wait">, write: () => Promise<void>) => void;
  remind?: () => void;
  draft: FocusDraft; change: (draft: FocusDraft) => void; children: ReactNode;
  invalidate: (code: "stale" | "unavailable") => void;
}) {
  const options: Intent[] = [];
  const preparation = prepareFocus(item, detail, t, !!remind);
  if (preparation.intent === "wait") options.push("wait");
  if (preparation.intent === "note") options.push("note");
  if (detail.canEdit && detail.checklist.nextId) options.push("step");
  if (detail.canDiscuss) options.push("question", "call", "comment");
  if (detail.canEdit) {
    options.push("edit");
    if (item.status === "OPEN") options.push("start");
    options.push("complete");
  }
  // The provider cannot see replies or checklist items. Prefer that newer
  // context locally and never ask it to guess what a teammate said.
  const canAssist = detail.canDiscuss && detail.canSuggest && !detail.discussion.length &&
    !detail.checklist.total && !preparation.draft;
  const preview = canAssist ? draft.preview : undefined;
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
      const response = await suggestStep(workspaceId, detail, locale, controller.signal);
      if (controller.signal.aborted) return;
      change({ ...draft, preview: response, basis: detail.discussionRevision });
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

  const intent = preview ? preview.intent ?? "question" :
    draft.intent && options.includes(draft.intent) ? draft.intent : preparation.intent;
  const drafts = { ...t.draft, complete: "", note: "", ...draft.messages };
  if (preparation.draft && (preparation.intent === "note" || preparation.intent === "question")
    && draft.messages?.[preparation.intent] === undefined) drafts[preparation.intent] = preparation.draft;
  if (preview) drafts[preview.intent ?? "question"] = preview.draft;
  const title = draft.title ?? item.title;
  const notes = draft.notes ?? detail.body ?? "";
  const originalDay = item.due?.slice(0, 10) ?? "";
  const day = draft.day ?? originalDay;
  const changes = {
    ...(title.trim() !== item.title && { title: title.trim() }),
    ...(notes !== (detail.body ?? "") && { bodyMd: notes || null }),
    ...(day !== originalDay && { dueAt: day ? day + "T00:00:00.000Z" : null }),
  };
  const message = intent !== "edit" && intent !== "start" && intent !== "wait" && intent !== "step" ? intent : undefined;
  const disabled = intent === "edit" ? !title.trim() || Object.keys(changes).length === 0 :
    !!message && !drafts[message].trim();

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled) return;
    request.current?.abort();
    request.current = null;
    setState(undefined);
    if (intent === "wait") return remind?.();
    save(intent, () => {
      if (intent === "note") return updateFocusTask(workspaceId, item.id, item.version, {
        appendNote: drafts.note.trim(), expectedDiscussionRevision: detail.discussionRevision,
      }, item.updatedAt);
      if (intent === "step") return updateFocusTask(workspaceId, item.id, item.version, {
        checklistItemId: detail.checklist.nextId!,
      }, item.updatedAt);
      if (intent === "edit") return updateFocusTask(workspaceId, item.id, item.version, changes, item.updatedAt);
      if (intent === "start") return updateFocusTask(workspaceId, item.id, item.version, { status: "IN_PROGRESS" }, item.updatedAt);
      if (intent === "complete") return updateFocusTask(workspaceId, item.id, item.version, {
        status: "COMPLETED", completedVia: drafts.complete.trim(),
      }, item.updatedAt);
      return postFocusReply(workspaceId, item.id, intent, drafts[intent], item.version, item.updatedAt, detail.discussionRevision);
    });
  }

  return <form className={styles.composer} onSubmit={submit} method="post" autoComplete="off">
    {!preview && preparation.reason && intent === preparation.intent && <p className={styles.meta}>{preparation.reason}</p>}
    {canAssist && <div className={styles.assist}>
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
      {message &&
        <textarea key={preview ? "preview" : intent} rows={3} maxLength={2000} name="message" required value={drafts[message]}
          aria-label={intent === "complete" ? t.result : intent === "note" ? t.notes : t.message} aria-describedby="focus-effect"
          placeholder={intent === "comment" ? t.placeholder : intent === "complete" ? t.result : undefined}
          onChange={e => {
            if (preview) edit({ preview: { ...preview, draft: e.target.value } });
            else edit({ intent, messages: { ...draft.messages, [message]: e.target.value },
              ...(preparation.draft && intent === preparation.intent && { basis: detail.discussionRevision, prepared: message }) });
          }} />}
    </div>
    {intent === "edit" && <>
      <label>{t.title}<input required name="title" value={title} onChange={e => edit({ title: e.target.value })} /></label>
      <label>{t.notes}<textarea rows={4} name="bodyMd" value={notes} onChange={e => edit({ notes: e.target.value })} /></label>
      <label>{t.date}<input type="date" max="9999-12-31" name="dueAt" value={day} onChange={e => edit({ day: e.target.value })} /></label>
    </>}
    {intent === "complete" && detail.checklist.done < detail.checklist.total && <p>{t.incomplete}</p>}
    <p id="focus-effect" aria-live="polite" className={styles.meta}>
      {intent === "note" ? t.appendNote : intent === "step" ? t.stepNote : intent === "wait" ? t.waitNote :
        intent === "call" ? t.unbooked : intent === "edit" ? t.editNote : intent === "start" ? t.startNote
        : intent === "complete" ? t.completeNote : t.shared}
    </p>
    <div className={styles.actions}>
      <button key={preview ? "preview" : intent} type="submit" data-submit-task disabled={disabled || state === "pending"}
        onClick={e => { if (e.detail > 1) e.preventDefault(); }}>{t.submit[intent]}</button>
      {children}
    </div>
  </form>;
}
