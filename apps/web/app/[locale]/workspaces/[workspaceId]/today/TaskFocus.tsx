"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { ArrowLeft, ChevronDown, ChevronRight } from "lucide-react";
import { QueueActions } from "@/components/QueueActions";
import { TaskProposal } from "@/components/TaskProposal";
import { TaskHandoff } from "@/components/TaskHandoff";
import { TaskSources } from "@/components/TaskSources";
import { TaskAgreement, taskHistoryHref } from "@/components/TaskAgreement";
import { TaskInvitations } from "@/components/TaskInvitations";
import { ChooseWorkspace } from "@/components/WorkspaceRecovery";
import { focusCopy, type FocusCopy, type Intent } from "./focus-copy";
import { loadQueue, selectTask, placeTask, sectionOf, type FocusItem, type FocusQueue, type Placement } from "./focus-order";
import { loadFocusTask, type FocusDetail } from "./focus-task";
import { FocusComposer } from "./FocusComposer";
import { prepareFocus, type Preparation } from "./focus-preparation";
import { retainDrafts, replyChange, type FocusDraft, type FocusDrafts } from "./focus-draft";
import styles from "./focus.module.css";

type Move = "skip" | Placement;
type Outcome = Move | Exclude<Intent, "wait">;
type Panel = "card" | "queue";
type TaskCheck = { id: string; submittedDiscussion?: string; restoreQueue?: boolean };
type FocusError = { code: "stale" | "stepChanged" | "invalid" | "unknown" | "unavailable" | "removed" | "interrupted" | "queueInterrupted"; check?: TaskCheck };
type Refresh = { id?: string; outcome?: Outcome; background?: boolean; checkUpdated?: string; recheck?: TaskCheck };
const revision = (item: FocusItem) => [item.id, item.version, item.updatedAt].join("/");
type Snapshot = { queue: FocusQueue; order: ReturnType<typeof selectTask>["order"]; current: { item: FocusItem; detail: FocusDetail; preparation: Preparation } | null };

function TaskNotes({ detail, t, draft }: { detail: FocusDetail; t: FocusCopy; draft?: FocusDraft }) {
  const body = detail.body?.trim();
  const last = detail.discussion.at(-1);
  const review = draft?.preview ? draft.preview.kind === "edit" && !draft.preview.reviewed :
    !!draft && (draft.intent === "complete" ? !!draft.resultRevision && draft.resultRevision !== detail.discussionRevision :
      !!replyChange(draft, draft.intent, detail));
  return <>
    {!body ? !last && !detail.checklist.total && <p>{t.noNotes}</p> :
      body.length <= 200 && body.split("\n").length <= 4 ? <p className={styles.note}>{body}</p> :
      <details><summary>{body.slice(0, 140)}… <span>{t.more}</span></summary>
        <p className={styles.note}>{body}</p></details>}
    {detail.checklist.next && <p className={styles.next}><strong>{t.next}</strong> · {detail.checklist.next}</p>}
    {last && <details key={detail.discussionRevision} className={styles.thread} open={review}>
      <summary><span><strong>{last.mine ? t.you : last.author ?? t.member}</strong>{" · "}
        {last.body.length > 120 ? last.body.slice(0, 120) + "…" : last.body}</span>
        <ChevronDown aria-hidden size={16}/>
      </summary>
      <h2>{t.recent}</h2>
      {detail.discussion.map(entry => <p key={entry.id} className={styles.note}>
        <strong>{entry.mine ? t.you : entry.author ?? t.member}</strong>{" · "}{entry.body}
      </p>)}
    </details>}
  </>;
}

export function TaskFocus({ workspaceId, base, initialAction, initialPick }: {
  workspaceId: string; base: string; initialAction?: string; initialPick?: string;
}) {
  const locale = useLocale();
  const format = useFormatter();
  const day = useTranslations("memberDay");
  const work = useTranslations("worldWork");
  const t = focusCopy(locale);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [panel, setPanel] = useState<Panel>("card");
  // Private drafts live only for this pass, scoped to the assigned task.
  const [drafts, setDrafts] = useState<FocusDrafts>({});
  const [notice, setNotice] = useState<Outcome | "saved">();
  const [error, setError] = useState<FocusError>();
  const [busy, setBusy] = useState(false);
  const skipped = useRef(new Map<string, string>());
  const reading = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const queueFocus = useRef<string | undefined>(undefined);
  const focusedRow = () => viewport.current?.querySelector<HTMLElement>("[data-pick]:focus")?.dataset.pick;
  const picked = useRef(!!initialPick);
  const current = snapshot?.current;
  const selected = current?.item.id;
  const updated = current?.item.updatedAt;

  function focusCard() {
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      viewport.current?.scrollIntoView({ block: "start" });
    });
  }

  // A returned reminder moves between sections, replacing its button. Restore
  // by assignment only if the browser lost focus during that render.
  useLayoutEffect(() => {
    const id = queueFocus.current;
    queueFocus.current = undefined;
    if (!id || document.activeElement !== document.body) return;
    const row = viewport.current?.querySelector<HTMLElement>('[data-pick="' + CSS.escape(id) + '"]');
    const target = row ?? heading.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [snapshot]);

  useLayoutEffect(() => {
    if (!error || busy || document.activeElement !== document.body) return;
    const retry = viewport.current?.querySelector<HTMLElement>("[data-check-task], [role=alert] a");
    retry?.focus({ preventScroll: true });
    retry?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [error, busy]);

  const refresh = useCallback(async ({ id, outcome, background, checkUpdated, recheck }: Refresh = {}) => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    const timer = setTimeout(() => controller.abort(), 20_000);
    // An explicit task survives a failed read. Advancing the queue passes no id.
    const check = recheck ?? (id ? { id } : undefined);
    if (!background) setBusy(true);
    try {
      const queue = await loadQueue(workspaceId, controller.signal);
      const { order, item } = selectTask(queue, skipped.current, check?.id, checkUpdated);
      const detail = item && await loadFocusTask(workspaceId, item.id, controller.signal);
      if (reading.current !== controller) return;
      if (item && (detail?.version !== item.version || detail.updatedAt !== item.updatedAt)) throw new Error("stale");
      const preparation = item && detail && prepareFocus(item, detail, t,
        queue.canOrganize && item.placement !== "REMIND" && item.placement !== "BACKLOG"
          && (!item.due || Date.parse(item.due) > Date.parse(queue.now) + 48 * 60 * 60 * 1000));
      setDrafts(previous => retainDrafts(previous, queue.items, detail, recheck?.submittedDiscussion, preparation));
      if (background) {
        queueFocus.current = focusedRow();
        if (!queue.items.length) setPanel("card");
        if (!id) setNotice(undefined);
      } else {
        setError(undefined);
        setNotice(outcome);
        if (recheck?.restoreQueue) {
          queueFocus.current = recheck.id;
          setPanel("queue");
        } else {
          setPanel("card");
          if (outcome || id || recheck) focusCard();
        }
      }
      setSnapshot({ queue, order, current: item && detail && preparation ? { item, detail, preparation } : null });
    } catch (reason) {
      if (reading.current !== controller) return;
      setSnapshot(undefined);
      setPanel("card");
      // A confirmed write stays confirmed even if we advanced past its task.
      // Retrying a read carries that receipt forward. Skips are local only.
      if (!recheck) setNotice(outcome && outcome !== "skip" ? "saved" : undefined);
      const code = reason instanceof Error ? reason.message : "unknown";
      // During a reminder wake the focused row can differ from the card behind
      // the queue. Keep only its id and recheck the assignment before restoring it.
      const row = background ? focusedRow() : recheck?.restoreQueue ? recheck.id : undefined;
      if (code === "removed" || code === "unavailable") {
        setDrafts({});
        setError({ code });
      }
      else if (row && code !== "stale") setError({ code: "queueInterrupted", check: { id: row, restoreQueue: true } });
      else if (check) setError({ code: code === "stale" ? "stale" : "interrupted", check });
      else setError({ code: "unavailable" });
    } finally {
      clearTimeout(timer);
      if (reading.current === controller) {
        reading.current = null;
        setBusy(false);
      }
    }
  }, [workspaceId, t]);

  useEffect(() => {
    void refresh({ id: initialAction ?? initialPick });
    return () => { reading.current?.abort(); reading.current = null; };
  }, [refresh, initialAction, initialPick]);

  // Preserve explicit choices on reload. Ordinary Focus starts with the next
  // ready task, and a pick from Today should still return to Today.
  useEffect(() => {
    if (!snapshot || (!initialAction && !picked.current)) return;
    const key = initialAction ? "action=" : "focus=1&pick=";
    const path = base + "/today?" + (selected ? key + encodeURIComponent(selected) : "focus=1");
    if (window.location.pathname + window.location.search !== path) {
      window.history.replaceState(window.history.state, "", path);
    }
  }, [base, initialAction, selected, snapshot]);

  // Check assignment, permission and version again when returning to the tab.
  // A background check for the same task must not clear an unfinished reply.
  useEffect(() => {
    if (!snapshot) return;
    const check = () => {
      if (document.hidden || writing.current || reading.current) return;
      if (error?.check) void refresh({ recheck: error.check });
      // A pass with only parked tasks has no selected revision to check.
      else void refresh({ background: true, id: selected, checkUpdated: updated });
    };
    const restore = (e: PageTransitionEvent) => { if (e.persisted) check(); };
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", check);
    const due = snapshot.order.groups.REMIND[0]?.remindAt;
    const wake = due ? setTimeout(check, Math.max(0, Date.parse(due) - Date.parse(snapshot.queue.now)) + 100) : undefined;
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", check);
      clearTimeout(wake);
    };
  }, [refresh, selected, updated, snapshot, error]);

  function invalidate(code: "unavailable" | "stale" | "stepChanged") {
    reading.current?.abort();
    reading.current = null;
    if (code === "unavailable") setDrafts({});
    setSnapshot(undefined);
    setPanel("card");
    setNotice(undefined);
    setBusy(false);
    setError({ code, check: code !== "unavailable" && selected ? { id: selected } : undefined });
  }

  async function save(outcome: Outcome, write: () => Promise<void>) {
    if (writing.current || !current) return;
    writing.current = true;
    reading.current?.abort();
    reading.current = null;
    setBusy(true);
    setNotice(undefined);
    setError(undefined);
    try {
      await write();
      if (outcome !== "step" && outcome in t.submit) {
        setDrafts(previous => {
          const next = { ...previous };
          delete next[current.item.id];
          return next;
        });
      }
      const advance = ["skip", "REMIND", "BACKLOG", "complete"].includes(outcome);
      await refresh({ id: advance ? undefined : current.item.id, outcome });
    } catch (err) {
      const code = err instanceof Error ? err.message : "unknown";
      if (code === "stale" || code === "unavailable") {
        invalidate(code === "stale" && outcome === "step" ? "stepChanged" : code);
      } else if (code === "invalid") setError({ code });
      else setError({ code: "unknown", check: {
        id: current.item.id,
        submittedDiscussion: ["comment", "question", "call"].includes(outcome)
          ? current.detail.discussionRevision : undefined,
      } });
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function move(action: Move) {
    if (!current) return;
    const { item } = current;
    void save(action, async () => {
      if (action === "skip") skipped.current.set(item.id, item.updatedAt);
      else await placeTask(workspaceId, item, action, action === "REMIND" ? current.detail.discussionRevision : undefined);
    });
  }

  function show(next: Panel) {
    setPanel(next);
    setNotice(undefined);
    setError(undefined);
    requestAnimationFrame(() => {
      const target = viewport.current?.querySelector<HTMLElement>("[data-pick], [data-focus-task] h1");
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    });
  }

  const today = snapshot?.queue.now.slice(0, 10);
  const deadline = (due: string) => <time dateTime={due}>
    {today && due.slice(0, 10) < today ? t.late : t.due}{" "}
    {format.dateTime(new Date(due), { dateStyle: "medium", timeZone: "UTC" })}
  </time>;
  const reminder = (at: string) => <time dateTime={at}>
    {t.returns} {format.dateTime(new Date(at), { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC
  </time>;
  const groups = snapshot?.order.groups;
  const ready = snapshot?.order.active.length ?? 0;
  const count = snapshot?.queue.items.length ?? 0;
  const item = current?.item;
  const draft = item && drafts[item.id]?.draft;
  const hold = item && snapshot && sectionOf(item, Date.parse(snapshot.queue.now));
  return <div ref={viewport} className={styles.root} data-task-focus>
    <header>
      {initialAction
        ? <a href={base + "/world" + (selected ? "?action=" + encodeURIComponent(selected) : "")}>
            <ArrowLeft size={16} aria-hidden/>{day("world")}
          </a>
        : <a href={base + "/today"}><ArrowLeft size={16} aria-hidden/>{t.today}</a>}
      {snapshot && count > 0 && <button className={styles.link} data-queue disabled={busy || error?.code === "unknown"}
        aria-expanded={panel === "queue"} onClick={() => show(panel === "queue" ? "card" : "queue")}>
        {panel === "queue" ? t.close : t.queue + " · " + count} <ChevronDown size={16} aria-hidden/>
      </button>}
    </header>
    <div role="status" className={styles.notice} data-focus-notice={!busy ? notice : undefined}>
      {busy ? (writing.current ? t.saving : t.loading) : notice && t.notice[notice]}
    </div>
    {error && <p role="alert" className="form-message form-message-error">
      {error.code === "stepChanged" ? work("stepChanged") : t[error.code]}{" "}
      {error.check ? <button type="button" className={styles.link} data-check-task disabled={busy}
        onClick={() => void refresh({ recheck: error.check })}>{error.check.restoreQueue ? t.retry : t.check}</button> :
        error.code !== "invalid" && <a href={base + "/today?focus=1"}>{error.code === "removed" ? t.mine : t.retry}</a>}
      {error.code === "unavailable" && <ChooseWorkspace />}
    </p>}
    {snapshot && <fieldset className={styles.surface} disabled={busy || error?.code === "unknown"}>
      {panel === "queue" && groups ? <div className={styles.list}>
        <h1 ref={heading} tabIndex={-1}>{t.mine}</h1>
        {(Object.keys(groups) as Array<keyof typeof groups>).map(group => groups[group].length > 0 &&
          <section key={group}>
            <h2>{t.groups[group]} · {groups[group].length}</h2>
            {groups[group].map(task => <button key={task.id} data-pick={task.id} data-placement={task.placement}
              className={styles.choice} onClick={() => {
                picked.current = true;
                skipped.current.delete(task.id);
                void refresh({ id: task.id });
              }}>
              <strong>{task.title}</strong>
              {task.circleName && <span className={styles.circle}>{task.circleName}</span>}
              {task.due && deadline(task.due)}
              {task.remindAt && group === "REMIND" && reminder(task.remindAt)}
            </button>)}
          </section>)}
      </div> : item && current && hold ? <article key={item.id + "-" + item.version} data-focus-task={item.id}>
        <div className={styles.toolbar}>
          <div className={styles.taskInfo}>
            <div className={styles.info}>
              <span>{item.status === "OPEN" ? t.open : t.progress}</span>
              {hold !== "NORMAL" && hold !== "PRIORITY" && <span>{t.groups[hold]}</span>}
            </div>
            {item.due && deadline(item.due)}
          </div>
          <QueueActions labels={t} placement={item.placement} canOrganize={snapshot.queue.canOrganize}
            active={hold !== "REMIND" && hold !== "BACKLOG"} onMove={move}/>
        </div>
        <h1 ref={heading} tabIndex={-1}>{item.title}</h1>
        {item.circleName && <p className={styles.circle}>{item.circleName}</p>}
        {current.detail.agreement && <TaskAgreement agreement={current.detail.agreement}
          historyHref={item.version > 1 ? taskHistoryHref(base, item.id) : undefined} />}
        {current.detail.proposal && <TaskProposal base={base} proposal={current.detail.proposal} newTab={!!draft} />}
        <TaskSources base={base} batches={current.detail.batches} practices={current.detail.practices}
          reviews={current.detail.reviews} newTab={!!draft} />
        {hold === "REMIND" && item.remindAt && <p>{reminder(item.remindAt)}</p>}
        {current.detail.hasPrivateNote && <TaskHandoff batches={current.detail.batches} workspaceId={workspaceId} actionId={current.detail.id}
          version={current.detail.version} updatedAt={current.detail.updatedAt} />}
        <TaskInvitations base={base} task={current.detail} />
        <TaskNotes detail={current.detail} t={t} draft={draft} />
        {/* A direct queue action must cancel pending suggestions without losing this revision's saved drafts. */}
        {(current.detail.canEdit || current.detail.canDiscuss) &&
          <FocusComposer key={[revision(item), current.detail.discussionRevision, current.detail.batchRevision,
            current.detail.practiceRevision, current.detail.proposal?.revision, current.detail.canSuggest, busy].join("/")}
            item={item} detail={current.detail} t={t} locale={locale} workspaceId={workspaceId}
            preparation={current.preparation} remind={() => move("REMIND")}
            draft={draft ?? { scope: current.detail.draftScope }} save={save} invalidate={invalidate}
            change={draft => {
              setNotice(undefined);
              setDrafts(previous => ({
                ...previous, [item.id]: { version: item.version, updatedAt: item.updatedAt, draft },
              }));
            }}/>}
        <footer>
          {hold === "RETURNED" && snapshot.queue.canOrganize ?
            <button type="button" className={styles.link} data-dismiss-reminder onClick={() => move("NORMAL")}>
              {t.dismissReminder}
            </button> : <span>{ready} {t.ready} · {count - ready} {t.onHold}</span>}
          <a href={base + "/actions/" + encodeURIComponent(item.id)}>
            {current.detail.checklist.total > 0 && t.checklist + " " + current.detail.checklist.done + "/" + current.detail.checklist.total + " · "}
            {t.view} <ChevronRight size={15} aria-hidden/>
          </a>
        </footer>
      </article> : <div>
        <h1 tabIndex={-1} ref={heading}>{count ? t.caughtUp : t.empty}</h1>
        {count > 0 && <p>{t.parked}</p>}
        <div className={styles.actions}>
          {groups && groups.SKIPPED.length > 0 ?
            <button onClick={() => { skipped.current.clear(); void refresh(); }}>{t.again}</button>
            : count > 0 ? <button onClick={() => show("queue")}>{t.show}</button> :
              <a href={base + "/today?start=1"}>{t.start}</a>}
        </div>
      </div>}
    </fieldset>}
  </div>;
}
