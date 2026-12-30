import type { WorldTask } from "@corgtex/domain";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { TaskProposal } from "../TaskProposal";
import { HandoffReplyNotice } from "../TaskHandoff";
import { resultSources, TaskSources, type ResultSources } from "../TaskSources";
import type { Data } from "./model";
import { watchVisiblePage } from "./revalidate";
import s from "./world.module.css";

type Task = Pick<Data["actions"][number], "id" | "version" | "updatedAt">;
type Context = {
  base?: string;
  api: string;
  data: Data;
  taskRefresh: number;
  invalidateTask: (reason: "access" | "task") => void;
};

// A handoff uses the same live, permission-checked revision as the task panel.
// Keep notes out of the directory and off the offer itself.
export function useTaskDetail(task: Task | undefined, { api, data, taskRefresh, invalidateTask }: Context) {
  const [result, setResult] = useState<{ refresh: number; revision: string; id: string; detail: WorldTask | null; stale?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const id = task?.id;
  const revision = task?.updatedAt;
  const version = task?.version;
  const memberId = data.viewer.id;
  const workspaceId = data.workspace.id;
  const access = data.accessRevision;
  useEffect(() => {
    if (!id || !revision) return;
    const url = api + "?task=" + encodeURIComponent(id);
    const stale = () => {
      setResult({ id, refresh: taskRefresh, revision, detail: null, stale: true });
      invalidateTask("task");
    };
    const read = async (signal: AbortSignal) => {
      try {
        const response = await fetch(url, { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
        if (signal.aborted) return;
        if (response.status === 401) return invalidateTask("access");
        if ([403, 404, 409].includes(response.status)) return stale();
        if (!response.ok) throw Error();
        const record: WorldTask = await response.json();
        if (signal.aborted) return;
        if (record.memberId !== memberId || record.workspaceId !== workspaceId || record.accessRevision !== access) {
          return invalidateTask("access");
        }
        if (record.id !== id || record.version !== version || record.updatedAt !== revision) return stale();
        setResult({ id, refresh: taskRefresh, revision, detail: record });
      } catch {
        if (!signal.aborted) setResult({ id, refresh: taskRefresh, revision, detail: null });
      }
    };
    return watchVisiblePage(read, 12000, true);
  }, [api, memberId, workspaceId, access, id, revision, version, taskRefresh, invalidateTask, attempt]);
  const latest = result?.id === id && result?.refresh === taskRefresh && result?.revision === revision ? result : undefined;
  const detail = latest?.detail;
  const current = detail?.memberId === memberId && detail.workspaceId === workspaceId && detail.accessRevision === access
    && detail.id === id && detail.version === version ? detail : undefined;
  return { current, stale: latest?.stale, failed: detail === null, retry: () => {
    setResult(undefined);
    setAttempt(n => n + 1);
  } };
}

export function TaskPreview({ taskId, base, detail, composing, noteAt }: {
  taskId: string; base?: string; detail: ReturnType<typeof useTaskDetail>; composing?: boolean; noteAt?: string;
}) {
  const t = useTranslations("worldWork");
  const { current, stale, failed } = detail;
  // The offer stays open across refreshes. A new ruling can have the
  // same title, text version and status as the one the recipient saw.
  const [opened, setOpened] = useState<ResultSources>();
  useEffect(() => {
    if (!composing && current && !opened) setOpened(resultSources(current));
  }, [composing, current, opened]);
  const changedProposal = current && opened && opened.expectedProposalRevision !== current.proposal?.revision;
  const changedDecision = current && opened && opened.expectedPracticeRevision !== current.practiceRevision;
  const inactive = current?.practices?.some(practice => practice.phase !== "ACTIVE");
  const notes = current?.body?.trim();
  const summary = notes && notes.length > 240 ? <details className={s.preview} data-task-preview={taskId}>
    <summary>{t("taskNotes")} · {notes.slice(0, 180)}…</summary>
    <span className={s.copy}>{notes}</span>
  </details> : <div className={s.preview} role="status" data-task-preview={taskId}>
    <small>{t("taskNotes")}</small>
    {current ? <span className={s.copy}>{notes || t("noNotes")}</span>
      : <small>{t(stale ? "staleTask" : failed ? "failedTask" : "loadingTask")}</small>}
    {failed && <button type="button" onClick={detail.retry}>{t("refresh")}</button>}
  </div>;
  return <>
    {summary}
    {changedProposal && <strong className={s.overdue} role="status">{t("offerProposalChanged")}</strong>}
    {base && current?.proposal && <TaskProposal base={base} proposal={current.proposal} newTab />}
    {!composing && (inactive || changedDecision) && <strong className={s.overdue} role="status">
      {t(inactive ? "offerInactiveDecision" : "offerDecisionChanged")}
    </strong>}
    {base && current && <TaskSources base={base} practices={current.practices}
      batches={current.batches} reviews={current.reviews} newTab />}
    {noteAt && <HandoffReplyNotice batches={current?.batches} createdAt={noteAt} />}
    {composing && base && !!current?.reviews?.length && <small>{t("reviewPrivacy")}</small>}
  </>;
}
