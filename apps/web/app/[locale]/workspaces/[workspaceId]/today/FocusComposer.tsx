import { useState, type FormEvent } from "react";
import type { FocusCopy, Intent } from "./focus-copy";
import type { FocusItem } from "./focus-order";
import { postFocusReply, updateFocusTask, type FocusDetail } from "./focus-task";
import styles from "./focus.module.css";

export function FocusComposer({ item, detail, workspaceId, t, save, close }: {
  item: FocusItem; detail: FocusDetail; workspaceId: string; t: FocusCopy;
  save: (intent: Intent, write: () => Promise<void>) => void; close: () => void;
}) {
  const options: Intent[] = [];
  if (detail.canDiscuss) options.push("question", "call", "comment");
  if (detail.canEdit) {
    options.push("edit");
    if (item.status === "OPEN") options.push("start");
    options.push("complete");
  }
  const suggested = !detail.body?.trim() && !detail.discussion.length && detail.canDiscuss ? "question"
    : item.status === "OPEN" && detail.canEdit ? "start" : detail.canDiscuss ? "comment" : "edit";
  const [intent, setIntent] = useState<Intent>(suggested);
  const [drafts, setDrafts] = useState({ ...t.draft, complete: "" });
  const [title, setTitle] = useState(item.title);
  const [notes, setNotes] = useState(detail.body ?? "");
  const originalDay = item.due?.slice(0, 10) ?? "";
  const [day, setDay] = useState(originalDay);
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
    save(intent, () => {
      if (intent === "edit") return updateFocusTask(workspaceId, item.id, item.version, changes, item.updatedAt);
      if (intent === "start") return updateFocusTask(workspaceId, item.id, item.version, { status: "IN_PROGRESS" }, item.updatedAt);
      if (intent === "complete") return updateFocusTask(workspaceId, item.id, item.version, {
        status: "COMPLETED", completedVia: drafts.complete.trim(),
      }, item.updatedAt);
      return postFocusReply(workspaceId, item.id, intent, drafts[intent], item.version, item.updatedAt);
    });
  }

  return <form className={styles.composer} onSubmit={submit} method="post">
    <label>{t.choose}{intent === suggested && <span className={styles.meta}>{t.suggested}</span>}
      <select name="intent" value={intent} onChange={e => setIntent(e.target.value as Intent)}>
        {options.map(option => <option key={option} value={option}>{t.label[option]}</option>)}
      </select>
    </label>
    {intent === "edit" ? <>
      <label>{t.title}<input required name="title" value={title} onChange={e => setTitle(e.target.value)} /></label>
      <label>{t.notes}<textarea rows={4} name="bodyMd" value={notes} onChange={e => setNotes(e.target.value)} /></label>
      <label>{t.date}<input type="date" max="9999-12-31" name="dueAt" value={day} onChange={e => setDay(e.target.value)} /></label>
    </> : intent !== "start" && <label>{intent === "complete" ? t.result : t.message}
      <textarea rows={4} maxLength={2000} name="message" required value={drafts[intent]}
        placeholder={intent === "comment" ? t.placeholder : undefined}
        onChange={e => setDrafts({ ...drafts, [intent]: e.target.value })} />
    </label>}
    {intent === "complete" && detail.checklist.done < detail.checklist.total && <p>{t.incomplete}</p>}
    <p aria-live="polite" className={styles.meta}>
      {intent === "call" ? t.unbooked : intent === "edit" ? t.editNote : intent === "start" ? t.startNote
        : intent === "complete" ? t.completeNote : t.shared}
    </p>
    <div className={styles.actions}>
      <button type="submit" data-submit-task disabled={disabled}>{t.submit[intent]}</button>
      <button type="button" className={styles.link} onClick={close}>{t.cancel}</button>
    </div>
  </form>;
}
