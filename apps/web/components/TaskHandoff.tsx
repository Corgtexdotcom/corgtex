"use client";

import type { readAssignmentNote, WorldTask } from "@corgtex/domain";
import { ChevronDown, LockKeyhole } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { replyAfterNote } from "./world/client-reply";
import { messageTime } from "./world/model";
import { watchVisiblePage } from "./world/revalidate";
import styles from "./TaskHandoff.module.css";

type Task = { workspaceId: string; actionId: string; version: number; updatedAt: string; batches?: WorldTask["batches"] };
type Note = NonNullable<Awaited<ReturnType<typeof readAssignmentNote>>>;

export function HandoffReplyNotice({ batches, createdAt }: Pick<Task, "batches"> & { createdAt: string }) {
  const t = useTranslations("worldWork");
  return replyAfterNote(batches, createdAt)
    ? <strong className={styles.changed} data-reply-after-note>{t("replyAfterNote")}</strong> : null;
}

export function TaskHandoff(task: Task) {
  return <Disclosure key={[task.workspaceId, task.actionId, task.version, task.updatedAt].join("/")} {...task} />;
}

// Mount the private read only while the recipient is looking at it. Closing
// the disclosure or changing tasks cancels late replies and drops the text.
function Disclosure({ workspaceId, actionId, version, updatedAt, batches }: Task) {
  const t = useTranslations("worldWork");
  const world = useTranslations("world");
  const locale = useLocale();
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<Note | "failed" | "unavailable">();
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!open) return;
    const hide = () => {
      setNote(undefined);
      setOpen(false);
    };
    const onVisibility = () => { if (document.hidden) hide(); };
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", onVisibility);
    const url = "/api/workspaces/" + encodeURIComponent(workspaceId) + "/world?handoff=" + encodeURIComponent(actionId);
    const stop = watchVisiblePage(async (signal, foreground) => {
      if (foreground) setNote(undefined);
      try {
        const response = await fetch(url, { cache: "no-store", redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        });
        if (!response.ok && ![401, 403, 404, 409].includes(response.status)) throw Error();
        const next: Note | null = response.ok ? await response.json() : null;
        if (!signal.aborted) setNote(next?.actionId === actionId && next.version === version && next.updatedAt === updatedAt
          ? next : "unavailable");
      } catch {
        if (!signal.aborted) setNote("failed");
      }
    }, 30000, true);
    return () => {
      stop();
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [workspaceId, actionId, version, updatedAt, open, retry]);

  return <div className={styles.wrap} data-private-handoff>
    <button type="button" className={styles.toggle} ref={toggle} aria-expanded={open}
      onClick={() => { setNote(undefined); setOpen(!open); }}>
      <LockKeyhole size={16} aria-hidden />{t("privateNote")}<ChevronDown size={16} aria-hidden />
    </button>
    {open && <div className={styles.note} role="status">
      {!note ? t("loadingNote") : note === "unavailable" ? t("noteUnavailable") : note === "failed" ? <>
        {t("noteFailed")}
        <button type="button" onClick={() => {
          toggle.current?.focus();
          setNote(undefined);
          setRetry(count => count + 1);
        }}>{world("retry")}</button>
      </> : <>
        <small><bdi>{note.author}</bdi> · <time dateTime={note.createdAt}>{messageTime(note.createdAt, locale)}</time></small>
        {note.taskEdited && <strong className={styles.changed}>{t("editedAfterHandoff")}</strong>}
        <HandoffReplyNotice batches={batches} createdAt={note.createdAt} />
        <span dir="auto">{note.body}</span>
        <small>{t("noteAudience")}</small>
      </>}
    </div>}
  </div>;
}
