import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Ellipsis, Reply, Sparkles } from "lucide-react";
import { resultSources, sourceChangeMessage } from "@/components/TaskSources";
import { ReplyChoices } from "@/components/ReplyChoices";
import type { FocusCopy, Intent } from "./focus-copy";
import type { FocusItem } from "./focus-order";
import { postFocusReply, suggestStep, updateFocusTask, type FocusDetail } from "./focus-task";
import { replyBasis, replyChange, type FocusDraft, type Message } from "./focus-draft";
import { prepareFocus } from "./focus-preparation";
import styles from "./focus.module.css";

const replies = ["question", "call", "comment"] as const;

export function FocusComposer({ item, detail, workspaceId, locale, t, save, draft, change, invalidate, remind }: {
  item: FocusItem; detail: FocusDetail; workspaceId: string; locale: string; t: FocusCopy;
  save: (intent: Exclude<Intent, "wait">, write: () => Promise<void>) => void;
  remind?: () => void;
  draft: FocusDraft; change: (draft: FocusDraft) => void;
  invalidate: (code: "stale" | "unavailable") => void;
}) {
  const work = useTranslations("worldWork");
  const options: Intent[] = detail.canDiscuss ? [...replies] : [];
  const preparation = prepareFocus(item, detail, t, !!remind);
  if (preparation.intent === "wait") options.push("wait");
  if (preparation.intent === "note") options.push("note");
  if (detail.canEdit && detail.checklist.nextId) options.push("step");
  if (detail.canEdit) {
    options.push("edit");
    if (item.status === "OPEN") options.push("start");
    options.push("complete");
  }
  // The provider cannot see replies or checklist items. Prefer that newer
  // context locally and never ask it to guess what a teammate said.
  const canAssist = detail.canDiscuss && detail.canSuggest && !detail.discussion.length &&
    !detail.checklist.total && !preparation.draft;
  const preview = canAssist || draft.preview?.kind === "edit" ? draft.preview : undefined;
  const review = preview?.kind === "edit" && !preview.reviewed;
  const [state, setState] = useState<"pending" | "failed">();
  const [showActions, setShowActions] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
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
    setShowActions(false);
    const controller = new AbortController();
    request.current = controller;
    setState("pending");
    try {
      const response = await suggestStep(workspaceId, detail, locale, controller.signal);
      if (controller.signal.aborted) return;
      change({ ...draft, preview: { ...response, kind: "suggestion", original: response.draft }, basis: replyBasis(detail) });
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
  const sourceChange = draft.messages?.complete?.trim() && sourceChangeMessage(draft.resultSources, detail);
  const reviewResult = intent === "complete" &&
    (!!sourceChange || draft.taskChanged || (!!draft.resultRevision && draft.resultRevision !== detail.discussionRevision));
  const reviewMessage = sourceChange ? work(sourceChange) : draft.taskChanged ? t.taskChanged : t.resultChanged;
  const reviewReply = !preview && replyChange(draft, intent, detail);
  const replying = replies.some(key => key === intent);
  const actions = options.filter(option => option !== intent && !replies.some(key => key === option));
  const hasActions = !preview && actions.length > 0;
  function choose(next: Intent) {
    setShowActions(false);
    edit({ intent: next, preview: undefined,
      ...(next === "complete" && !draft.messages?.complete && { resultRevision: detail.discussionRevision }) });
    // Switching answers should leave native radio and text focus intact.
    if (!replying || !replies.some(key => key === next)) requestAnimationFrame(() => {
      const selector = replies.some(key => key === next) ? "[data-replies] input:checked" :
        "textarea, input, [data-submit-task]";
      form.current?.querySelector<HTMLElement>(selector)?.focus();
    });
  }
  function write(message: Message, text: string) {
    if (preview) edit({ preview: { ...preview, draft: text } });
    else edit({ intent: message, messages: { ...draft.messages, [message]: text },
      ...(message !== "complete" && message !== "note" && {
        replyRevisions: { ...draft.replyRevisions, [message]: replyBasis(detail) },
      }),
      ...(message === "complete" && {
        resultRevision: draft.resultRevision ?? detail.discussionRevision, resultSources: resultSources(detail),
      }),
      ...(preparation.draft && message === preparation.intent && (message === "question" || message === "note") && {
        basis: replyBasis(detail), prepared: { intent: message, original: preparation.draft },
      }) });
  }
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
    if (disabled || review || reviewResult || reviewReply || state === "pending") return;
    request.current?.abort();
    request.current = null;
    setState(undefined);
    if (intent === "wait") return remind?.();
    save(intent, () => {
      if (intent === "note") return updateFocusTask(workspaceId, item.id, item.version, {
        appendNote: drafts.note.trim(), ...(draft.basis ?? replyBasis(detail)),
      }, item.updatedAt);
      if (intent === "step") return updateFocusTask(workspaceId, item.id, item.version, {
        checklistItemId: detail.checklist.nextId!, ...resultSources(detail),
      }, item.updatedAt);
      if (intent === "edit") return updateFocusTask(workspaceId, item.id, item.version, changes, item.updatedAt);
      if (intent === "start") return updateFocusTask(workspaceId, item.id, item.version, { status: "IN_PROGRESS" }, item.updatedAt);
      if (intent === "complete") return updateFocusTask(workspaceId, item.id, item.version, {
        status: "COMPLETED", completedVia: drafts.complete.trim(),
        expectedDiscussionRevision: draft.resultRevision ?? detail.discussionRevision,
        ...draft.resultSources,
      }, item.updatedAt);
      const basis = preview ? draft.basis : draft.replyRevisions?.[intent];
      return postFocusReply(workspaceId, item.id, intent, drafts[intent], item.version, item.updatedAt, basis ?? replyBasis(detail));
    });
  }

  return <form ref={form} className={styles.composer} data-intent={intent} onSubmit={submit} method="post" autoComplete="off"
    onKeyDown={e => {
      if (e.key === "Escape" && showActions) {
        setShowActions(false);
        more.current?.focus();
      }
    }}>
    {(canAssist || preview) && <div className={styles.assist}>
      {preview ? <button type="button" className={styles.link} data-dismiss-suggestion
        onClick={() => edit({ preview: undefined })}>{t.back}</button> :
        <button type="button" className={styles.link} data-suggest onClick={assist} disabled={state === "pending"}>
          <Sparkles size={16} aria-hidden/>{state === "pending" ? t.thinking : t.suggest}
        </button>}
      <div className={styles.meta} id="focus-source" role="status">
        {preview?.kind === "edit" ? <><strong>{t.unsent}</strong> · {preview.linkedChange ? t.changedSources :
          detail.discussion.length ? t.changedThread : t.checkEdit}</> :
          preview ? <><strong>{t.ai}</strong> · “{preview.quote}”<br/>{preview.reason}</> :
          state === "failed" ? <span data-assist-error>{t.failed}</span> : t.source}
      </div>
    </div>}
    {replying && !preview ? <ReplyChoices name="reply" label={t.replies} options={[
      { value: "question", label: drafts.question, editLabel: t.label.question, onEdit: text => write("question", text),
        readOnly: !!reviewReply,
        recommended: preparation.intent === "question" && preparation.draft === drafts.question ? t.recommended : undefined },
      { value: "call", label: drafts.call, editLabel: t.label.call, onEdit: text => write("call", text), readOnly: !!reviewReply },
    ]} otherLabel={t.other} otherName="other" placeholder={t.placeholder}
      otherReadOnly={!!replyChange(draft, "comment", detail)}
      value={intent === "comment" ? "other" : intent} text={drafts.comment}
      onSelect={key => choose(key === "question" || key === "call" ? key : "comment")}
      onText={text => write("comment", text)} /> :
      message && <div className={styles.draft}>
        <textarea key={preview ? "preview" : intent} rows={3} maxLength={2000} name="message" required value={drafts[message]}
          aria-label={intent === "complete" ? t.result : intent === "note" ? t.notes : t.message}
          aria-describedby={preview ? "focus-source focus-effect" : "focus-effect"} readOnly={review || reviewResult}
          placeholder={intent === "complete" ? t.result : undefined}
          onChange={e => write(message, e.target.value)} />
      </div>}
    {intent === "edit" && <>
      <label>{t.title}<input required name="title" value={title} onChange={e => edit({ title: e.target.value })} /></label>
      <label>{t.notes}<textarea rows={4} name="bodyMd" value={notes} onChange={e => edit({ notes: e.target.value })} /></label>
      <label>{t.date}<input type="date" max="9999-12-31" name="dueAt" value={day} onChange={e => edit({ day: e.target.value })} /></label>
    </>}
    {intent === "complete" && detail.checklist.done < detail.checklist.total && <p>{t.incomplete}</p>}
    <div className={styles.effect}>
      <p id="focus-effect" aria-live="polite" className={styles.meta}>
        {reviewReply === "linked" ? t.changedSources : reviewReply ? t.changedThread :
          intent === "note" ? t.appendNote : intent === "step" ? t.stepNote : intent === "wait" ? t.waitNote :
          intent === "call" ? t.unbooked : intent === "edit" ? t.editNote : intent === "start" ? t.startNote
          : reviewResult ? reviewMessage : intent === "complete" ? t.completeNote : t.shared}
      </p>
      {!preview && !replying && detail.canDiscuss && <button type="button" data-open-reply className={styles.link}
        onClick={() => choose("comment")}><Reply size={16} aria-hidden/>{t.reply}</button>}
    </div>
    <div className={styles.actions}>
      {reviewResult ? <button key="result-review" type="button" data-review-result onClick={() => {
        edit({ resultRevision: detail.discussionRevision, resultSources: resultSources(detail), taskChanged: false });
        requestAnimationFrame(() => form.current?.querySelector("textarea")?.focus());
      }}>{t.reviewResult}</button> : review || reviewReply ? <button key="draft-review" type="button" data-review-draft onClick={() => {
        if (review) edit({ preview: { ...preview, reviewed: true } });
        else edit({ replyRevisions: { ...draft.replyRevisions, [intent]: replyBasis(detail) } });
        requestAnimationFrame(() => form.current?.querySelector("textarea")?.focus());
      }}>{t.reviewDraft}</button> :
        <button key={preview ? "preview" : intent} type="submit" data-submit-task disabled={disabled || state === "pending"}
          onClick={e => { if (e.detail > 1) e.preventDefault(); }}>{t.submit[intent]}</button>}
      {hasActions && <button type="button" ref={more} data-task-actions className={styles.link}
        aria-label={t.choose} title={t.choose} aria-expanded={showActions} aria-controls="focus-actions"
        onClick={() => {
          setShowActions(!showActions);
          if (!showActions) requestAnimationFrame(() =>
            form.current?.querySelector("#focus-actions")?.scrollIntoView({ block: "nearest" }));
        }}><Ellipsis aria-hidden size={20}/></button>}
    </div>
    {hasActions && <div id="focus-actions" hidden={!showActions}>
      {actions.map(option => <button type="button" key={option} data-intent-choice={option} className={styles.choice}
        onClick={() => choose(option)}><strong>{t.label[option]}</strong></button>)}
    </div>}
  </form>;
}
