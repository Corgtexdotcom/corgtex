"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { TaskProposal } from "@/components/TaskProposal";
import { resultSources, sourceChangeMessage, TaskSources } from "@/components/TaskSources";
import { Dialog } from "@/lib/components/Dialog";
import { MarkdownEditor } from "@/lib/components/MarkdownEditor";
import { useCloseMenuAfterDialog } from "@/lib/components/ui/ActionMenu";
import type { actionCompletionAction } from "./actions";

type Response = Awaited<ReturnType<typeof actionCompletionAction>>;
type Task = Extract<Response, { state: "open" }>;

export function ActionCompletionDialog({ action, workspaceId, actionId, className, menuItem }: {
  action: typeof actionCompletionAction;
  workspaceId: string;
  actionId: string;
  className?: string;
  menuItem?: boolean;
}) {
  const t = useTranslations("workItems");
  const button = useTranslations("actions")("btnComplete");
  const cancel = useTranslations("common")("cancel");
  const work = useTranslations("worldWork");
  const world = useTranslations("world");
  const base = `/${useLocale()}/workspaces/${encodeURIComponent(workspaceId)}`;
  const href = `${base}/actions/${encodeURIComponent(actionId)}`;
  const id = useId();
  const closeMenu = useCloseMenuAfterDialog();
  const field = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const warning = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<Response>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<"storage" | "unknown">();
  const failed = issue === "unknown";
  const [text, setText] = useState("");
  const [review, setReview] = useState<ReturnType<typeof sourceChangeMessage> | "resultTaskChanged">();
  const task = current?.state === "open" ? current : undefined;

  function close() {
    request.current++;
    setOpen(false);
    setCurrent(undefined);
    setText("");
    setReview(undefined);
    setIssue(undefined);
    setBusy(false);
  }

  async function check(previous?: Task, data?: FormData) {
    const token = ++request.current;
    setBusy(true);
    setIssue(undefined);
    try {
      const latest = await action(workspaceId, actionId, data);
      if (token !== request.current) return;
      if (latest.state === "saved") {
        close();
        if (menuItem) closeMenu?.();
        return;
      }
      if (latest.state === "storage") {
        setIssue("storage");
        requestAnimationFrame(() => warning.current?.focus());
        return;
      }
      setCurrent(latest);
      if (latest.state !== "open") setText("");
      if (previous && latest.state === "open" && previous.stamp !== latest.stamp) {
        setReview(sourceChangeMessage(resultSources(previous), latest) ?? "resultTaskChanged");
      }
      if (previous || latest.state !== "open") requestAnimationFrame(() => warning.current?.focus());
    } catch {
      if (token !== request.current) return;
      setIssue("unknown");
      requestAnimationFrame(() => warning.current?.focus());
    } finally {
      if (token === request.current) setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!task || busy || failed || review) return;
    if (!field.current?.value.trim()) {
      field.current?.setCustomValidity(t("completionNote"));
      field.current?.reportValidity();
      return;
    }
    const data = new FormData(event.currentTarget);
    data.set("stamp", task.stamp);
    void check(task, data);
  }

  return <>
    <button type="button" className={className ?? "secondary small"} role={menuItem ? "menuitem" : undefined}
      tabIndex={menuItem ? -1 : undefined} aria-haspopup={menuItem ? "dialog" : undefined}
      onClick={() => { setOpen(true); void check(); }}>{button}</button>
    <Dialog open={open} onClose={close} title={t("completeActionTitle")}>
      {open && <form className="stack nr-form-section" onSubmit={submit} aria-busy={busy}>
        <div className="stack" ref={warning} tabIndex={-1} role="status">
          {busy && !task && work("loadingTask")}
          {failed ? <>{t("resultUnconfirmed")}
            <button type="button" className="secondary" onClick={() => void check(task)}>{world("retry")}</button>
          </> : issue === "storage" ? <>
            {t("resultStorageFull")}
            <button type="button" className="secondary" onClick={() => {
              if (file.current) file.current.value = "";
              setIssue(undefined);
              file.current?.focus();
            }}>{t("removeResultFile")}</button>
          </> : current?.state === "closed" ? <>
            {t("resultAlreadySaved")}
            <a href={href + "#completion"} target="_blank" rel="noopener noreferrer">{world("outcome")}</a>
          </> : current?.state === "unavailable" ? work("missing") : review && <strong>{work(review)}</strong>}
        </div>
        {task && <>
          <a href={href} target="_blank" rel="noopener noreferrer" style={{ overflowWrap: "anywhere" }}>{task.title}</a>
          {task.proposal && <TaskProposal base={base} proposal={task.proposal} newTab />}
          <TaskSources base={base} batches={task.batches} practices={task.practices} newTab />
          <label htmlFor={id}>{t("completionNote")}</label>
          <MarkdownEditor key={review ? "review" : "edit"} value={text} id={id} name="completedVia" placeholder={t("completionPlaceholder")} required rows={5}
            textareaRef={field} onValueChange={value => {
              field.current?.setCustomValidity("");
              setText(value);
            }}
            disabled={busy || failed || !!review} />
          <label>{t("evidence")}
            <input ref={file} name="evidenceFile" type="file" onChange={() => setIssue(undefined)} disabled={busy || failed || !!review}
              accept=".txt,.md,.csv,.json,.pdf,.docx,.png,.jpg,.jpeg,.webp" />
          </label>
          <small>{work("visibleResult")}</small>
        </>}
        <div className="actions-inline">
          {task && !failed && (review ?
            <button key="review" type="button" data-review-result disabled={busy} onClick={() => {
              setReview(undefined);
              requestAnimationFrame(() => field.current?.focus());
            }}>{work("reviewResult")}</button> :
            <button key="submit" type="submit" disabled={busy}>{button}</button>)}
          <button type="button" className="secondary" onClick={close}>{cancel}</button>
        </div>
      </form>}
    </Dialog>
  </>;
}
