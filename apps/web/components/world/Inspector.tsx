import type { WorldTask } from "@corgtex/domain";
import { useLocale, useTranslations } from "next-intl";
import { AgentReviewPair, separateTab } from "../AgentReviewPair";
import { TaskProposal } from "../TaskProposal";
import { HandoffReplyNotice, TaskHandoff } from "../TaskHandoff";
import { resultSources, sourceChangeMessage, TaskSources, type ResultSources } from "../TaskSources";
import { TaskAgreement, taskHistoryHref } from "../TaskAgreement";
import { TaskInvitations } from "../TaskInvitations";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRight, ArrowRightLeft, ArrowUpRight, Bot, Check, ChevronRight, CircleHelp, MessageCircle, Plus, Send } from "lucide-react";
import { agentPanel, agentStatus, conversationItems, dueFirst, entryKey, handoffDirectory, handoffChoices, handoffPreview, incomingHandoffs, messageTime, personId, roleStages, taskDate, type Data, type Entry, type PanelProps, type WorldIndex } from "./model";
import { chatContent, requestPath } from "./client-reply";
import { CompanyPanel, InTransit } from "./CompanyPanel";
import { Operations } from "./Operations";
import { TaskPreview, useTaskDetail } from "./TaskPreview";
import { Line, Rows } from "./View";
import s from "./world.module.css";

type Props = PanelProps & {
  api: string; index: WorldIndex; older: () => void; history: boolean; latest: () => void;
  offer?: string; handOver: (memberId: string) => void; taskRefresh: number;
  chooseColleague: (open: boolean) => void;
  retryRole: () => void;
  loadingInbox: boolean;
  returnOffer?: string;
  reviewNotice?: { id: string; text: string };
  directoryStatus: "ready" | "checking" | "failed";
  invalidateTask: (reason: "access" | "task") => void;
};
type Item = Data["inbox"]["items"][number];

function RecordLink({ base, path, name }: { base?: string; path: string; name: string }) {
  return base ? <a href={base + path}>{name}<ArrowUpRight size={14} /></a> : null;
}
function actionRevision(a: Data["actions"][number]) {
  return { actionId: a.id, expectedVersion: a.version, expectedUpdatedAt: a.updatedAt };
}

function RoleHolders({ role, index, data, contactHolder, onReview }: Props & {
  role: Data["roles"][number]; onReview?: () => void;
}) {
  const t = useTranslations("worldWork");
  const [text, setText] = useState("");
  const members = new Set(role.memberIds);
  const entries = index.directory.filter(e => e.kind === "person" && members.has(e.id) && (!onReview || e.id !== data.viewer.id));
  if (onReview && !entries.length) return <small>{t("noOther", { role: index.roleLabel(role) })}</small>;
  const query = text.trim().toLocaleLowerCase();
  const matches = entries.filter(entry => entry.name.toLocaleLowerCase().includes(query));
  return <>
    {onReview && <small>{t("pickHolder", { role: index.roleLabel(role) })}</small>}
    <h3>{t("holders")}</h3>
    {entries.length > 4 && <label>{t("findHolder")}
      <input type="search" value={text} placeholder={t("byName")}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Escape" && text) {
            event.preventDefault();
            event.stopPropagation();
            setText("");
          }
        }} />
    </label>}
    {entries.length > 4 && <small role="status">{query
      ? t("showing", { matches: matches.length, total: entries.length })
      : t("visible", { count: entries.length })}</small>}
    <Rows key={query} entries={matches} size={4} go={(_, id) => {
      if (!id) return;
      onReview?.();
      contactHolder(role, id);
    }}
      empty={<small>{t(query ? "noHolder" : "noHolders")}</small>} />
  </>;
}

function Start({ data, index, go, base, focusEnabled, returnOffer }: Props) {
  const t = useTranslations("worldWork");
  const locale = useLocale();
  const questions = index.directory.filter(e => e.question);
  const holds = index.batches.filter(e => e.question);
  const attention = [
    ...incomingHandoffs(data, index, locale, t),
    ...questions.map(e => ({ ...e, name: e.name + " has a question" })),
    ...holds.map(e => ({ ...e, detail: "On hold · " + e.detail.split(" · ")[0] })),
  ];
  const recent = data.inbox.items.at(-1);
  return <>
    <div className={s.stack}>
      <small className={s.eyebrow}>{t("home")}</small>
      <h2>{t(attention.length ? "attention" : "myWork")}</h2>
      {attention.length > 0 && <Rows entries={attention} go={go} size={4} revealOffer={returnOffer} />}
    </div>
    <InTransit index={index} go={go} />
    <div className={s.divider}>
      <div className={s.row}><h3 className={s.grow}>{t("myTasks")} · {index.mine.length}</h3>
        {focusEnabled && <RecordLink base={base} path="/today?focus=1" name="Focus" />}</div>
      <Rows go={go} entries={index.mine} size={3}
        empty={<p className={s.muted}>{t("emptyTasks")}</p>} />
    </div>
    {recent && <div className={s.divider}>
      <button className={s.item} onClick={() => go("person", personId(recent, data))}>
        <MessageCircle size={18} />
        <span className={s.grow}>{index.people.get(personId(recent, data))}
          <small className={s.truncate} style={{ display: "block" }}>{chatContent(recent).text || recent.actionTitle || t("conversation")}</small>
        </span>
        <ChevronRight size={15} />
      </button>
    </div>}
    <div className={s.divider}>
      <small>{t("people", { count: data.people.length })} · {t("agents", { count: data.agents.length })} · {t("tasks", { count: data.actions.length })}</small>
      <div className={s.row}>
        {data.canCreate && <button className={s.link} onClick={() => go("create")}><Plus size={15} />New flow</button>}
        {data.canManageAgents && <RecordLink base={base} path="/agents?tab=access" name="Connect agent" />}
      </div>
      <details><summary><CircleHelp size={14} /> {t("explore")}</summary>
        <p className={s.muted}>{t("help")}</p>
        <p className={s.muted}>{t("controls")}</p>
      </details>
    </div>
  </>;
}

function Message(props: Props & { item: Item; review?: ReturnType<typeof useTaskDetail> }) {
  const { item, data, index, send, busy, go, base, review } = props;
  const selected = !!review;
  const t = useTranslations("worldWork");
  const locale = useLocale();
  const day = useTranslations("memberDay");
  const world = useTranslations("world");
  const card = useRef<HTMLDivElement>(null);
  const changed = item.status === "pending" && props.reviewNotice?.id === item.id;
  useEffect(() => {
    if (selected && document.activeElement === document.body) {
      card.current?.focus({ preventScroll: true });
      card.current?.scrollIntoView({ block: "center" });
    }
  }, [selected, changed]);
  const content = chatContent(item);
  const sent = item.senderId === data.viewer.id;
  const accepted = item.kind === "ACCEPT" || item.status === "accepted";
  const task = index.handoffTask(item);
  const circle = task?.circleId && index.circleNames.get(task.circleId);
  const due = item.actionDue && taskDate(item.actionDue, locale);
  const dateLabel = t(item.status === "pending" ? "taskDue" : "currentDue");
  const owner = task && task.assigneeId && index.people.get(task.assigneeId);
  const result = item.status ?? ({ ACCEPT: "accepted", DECLINE: "declined", WITHDRAW: "withdrawn",
    CHAT: null, OFFER: "handoff" } as const)[item.kind];
  const answer = (kind: "DECLINE" | "WITHDRAW") => send({ kind, offerId: item.id },
    t(kind === "DECLINE" ? "declinedNotice" : "withdrawnNotice"));
  const accept = () => review?.current && send({
    kind: "ACCEPT", offerId: item.id, ...resultSources(review.current),
  }, t("acceptedNotice"));
  const noteWarning = accepted && (item.acceptedNote || item.body) && (review?.current
    ? <HandoffReplyNotice batches={review.current.batches} createdAt={item.acceptedNote?.createdAt ?? item.createdAt} />
    : <small>{t("originalNote")}</small>);
  return <div className={sent ? s.outgoing : s.bubble} data-handoff={item.offerId ?? item.id}
    ref={card} tabIndex={selected ? -1 : undefined} data-selected={selected || undefined}
    role={item.actionTitle ? "group" : undefined}
    aria-label={item.actionTitle && due ? `${item.actionTitle} · ${dateLabel} ${due}` : item.actionTitle ?? undefined}>
    <small>{sent ? t("you") : index.people.get(item.senderId)} · <time dateTime={item.createdAt}>
      {messageTime(item.createdAt, locale)}</time></small>
    {result && <strong>{t(result)}</strong>}
    {changed && <strong role="alert" className={s.warning}>{props.reviewNotice?.text}</strong>}
    {accepted && item.actionId && item.actionStatus === "COMPLETED" ? <>
      <span>{item.actionTitle}</span>
      <strong className={s.finished}><Check size={15} aria-hidden /> {day("taskCompleted")}</strong>
      {base && <a href={base + "/actions/" + encodeURIComponent(item.actionId) + "#completion"}
        aria-label={t("outcomeFor", { title: item.actionTitle ?? "" })}>{world("outcome")} <ArrowUpRight size={14} aria-hidden /></a>}
    </> : task
      ? <button className={s.link} onClick={() => go("task", task.id)}>{item.actionTitle}<ChevronRight size={14} /></button>
      : item.actionTitle && <span>{item.actionTitle}</span>}
    {owner && item.status !== "pending" && <small>{task.assigneeId === data.viewer.id ? day("assignedToYou") : day("assignedTo", { owner })}</small>}
    {(circle || due) && <small>
      {circle}{circle && due && " · "}
      {due && item.actionDue && <strong>{dateLabel} <time dateTime={item.actionDue}>{due}</time></strong>}
    </small>}
    {review && item.actionId && item.status === "pending" && <TaskPreview taskId={item.actionId} base={base} detail={review}
      noteAt={item.body ? item.createdAt : undefined} />}
    {item.body && item.kind === "OFFER" && <small>{t("privateNote")}</small>}
    {item.body && item.taskEdited && <strong>{t("editedAfterHandoff")}</strong>}
    {item.kind === "OFFER" && noteWarning}
    {content.text && <span className={s.copy} dir="auto">{content.text}</span>}
    {base && content.path && <a className={s.requestLink} href={base + content.path} target="_blank" rel="noopener noreferrer">
      {t("openRequest", { version: content.version })} <ArrowUpRight size={15} aria-hidden />
    </a>}
    {item.acceptedNote && <div className={s.preview}>
      <small>{t("privateNote")} · {sent ? index.people.get(item.recipientId) : t("you")} ·{" "}
        <time dateTime={item.acceptedNote.createdAt}>{messageTime(item.acceptedNote.createdAt, locale)}</time>
      </small>
      {item.taskEdited && <strong>{t("editedAfterHandoff")}</strong>}
      {noteWarning}
      <span className={s.copy} dir="auto">{item.acceptedNote.body}</span>
    </div>}
    {item.status === "pending" && (sent ?
      <button disabled={busy} onClick={() => answer("WITHDRAW")}>{t("withdraw")}</button> :
      <div className={s.row} data-offer-actions>
        {selected
          ? <button className={s.primary} disabled={busy || !review.current} onClick={accept}>{t("accept")}</button>
          : <button className={s.primary} disabled={busy || props.loadingInbox}
            onClick={() => go("handoff", item.id)}>{t("reviewOffer")}</button>}
        <button disabled={busy} onClick={() => answer("DECLINE")}>{t("decline")}</button>
      </div>)}
  </div>;
}

function History({ data, older, history, latest }: Props) {
  const t = useTranslations("worldWork");
  return <div className={s.row}>
    {history && <button className={s.link} onClick={latest}>{t("latest")}</button>}
    {data.inbox.nextBefore && <button className={s.link} onClick={older}>{t("earlier")}</button>}
  </div>;
}

function Conversation(props: Props) {
  const t = useTranslations("worldWork");
  const locale = useLocale();
  const world = useTranslations("world");
  const { data, index, focus, send, busy, offer } = props;
  const peer = focus.id;
  const via = focus.viaRole;
  const role = via && data.roles.find(r => r.id === via.roleId && r.circleId === via.circleId);
  const changed = !!via && !role?.memberIds.includes(peer);
  const warning = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // A failed submission removes the focused Send button. Do not steal
    // focus from somebody still editing when a background check finishes.
    if (changed && document.activeElement === document.body) warning.current?.focus();
  }, [changed, props.directoryStatus]);
  // A refresh must not silently move a drafted note to a revised assignment.
  function selectTask(id: string) {
    const task = data.actions.find(a => a.id === id && a.canComplete);
    return { id, version: task?.version, updatedAt: task?.updatedAt };
  }
  const [selection, setSelection] = useState(() => offer ? selectTask(offer) : null);
  const [draft, setDraft] = useState("");
  const [include, setInclude] = useState(true);
  const source = !selection && props.base && via ? focus.clientRequest : undefined;
  const request = source && index.company.records.get(source.id);
  const body = draft.trim() + (include && request && source ? "\n" + requestPath(source.id, source.version) : "");
  const overLimit = body.length > 2000;
  const [more, setMore] = useState(false);
  const action = selection && data.actions.find(a => a.id === selection.id && a.canComplete
    && a.version === selection.version && a.updatedAt === selection.updatedAt);
  const labels = useMemo(() => selection && handoffChoices(index.mine, locale, t("taskDue"), values => t("choice", values)),
    [index.mine, locale, selection, t]);
  const handoffId = focus.handoffId;
  const { selected, pending, regular } = conversationItems(data, peer, handoffId);
  const review = useTaskDetail(handoffPreview(selected, index), props);
  const composing = useTaskDetail(action || undefined, props);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (changed || props.loadingInbox || overLimit || (selection ? !action : !draft.trim())) return;
    const text = { recipientId: peer, viaRole: via, body };
    const result = await send(action ? { kind: "OFFER", ...text, ...actionRevision(action) } : { kind: "CHAT", ...text },
      t(action ? "offerSent" : "sent"));
    if (result) { setDraft(""); setSelection(null); setInclude(false); }
  }
  return <>
    {selected ? <Message key={selected.id} {...props} item={selected} review={review} /> :
      handoffId && !props.history && !props.loadingInbox && <p role="status">{t("gone")}</p>}
    {selected && pending.length > 0 && <h3>{t("other")}</h3>}
    {pending.map(m => <Message key={m.id} {...props} item={m} />)}
    {regular.slice(0, 1).map(m => <Message key={m.id} {...props} item={m} />)}
    <form onSubmit={submit}>
      {role && !changed && <small>{t("privateTo", { name: index.people.get(peer) ?? "", role: index.roleLabel(role) })}</small>}
      {selection && <>
        <label>{t("offerOne")}
          <select value={action?.id ?? ""} onChange={e => setSelection(selectTask(e.target.value))} required disabled={changed}>
            <option value="">{t("pickTask")}</option>
            {index.mine.map(task => <option key={task.id} value={task.id}>{labels?.get(task.id)}</option>)}
          </select>
        </label>
        {selection.id && !action && <p role="alert">{t("taskChanged")}</p>}
        {action && <>
          <strong>{labels?.get(action.id)}</strong>
          <TaskPreview key={action.id} taskId={action.id} base={props.base} detail={composing} composing />
        </>}
        <small>{t("until")}</small>
      </>}
      {request && source && <label className={s.includeRequest}>
        <input type="checkbox" checked={include} disabled={busy || changed} onChange={e => setInclude(e.target.checked)} />
        <span>{t("includeRequest", { version: source.version })}<small dir="auto">{request.label} · {request.supplier}</small></span>
      </label>}
      <textarea value={draft} onChange={e => setDraft(e.target.value)} aria-label={t("privateMessage")} maxLength={2000} readOnly={changed}
        placeholder={t(selection ? "addNote" : "write")} required={!selection} />
      {overLimit && <small role="alert">{t("shorten", { count: body.length - 2000 })}</small>}
      {!changed && <div className={s.row}>
        <button className={s.primary} disabled={busy || props.loadingInbox || overLimit || (selection ? !action : !draft.trim())}>
          <Send size={15} />{t(selection ? "offer" : "send")}
        </button>
        {selection ? <button type="button" onClick={() => setSelection(null)}>{world("cancel")}</button> :
          !!index.mine.length && <button type="button" onClick={() => setSelection(selectTask(""))}><ArrowRightLeft size={15} />{t("handOver")}</button>}
      </div>}
    </form>
    {changed && <div className={s.stack} data-role-changed>
      <p role="alert" ref={warning} tabIndex={-1} className={s.warning}>{t("roleChanged")}</p>
      {role ? <RoleHolders key={role.revision} role={role} {...props} onReview={() => setMore(false)} /> :
        props.directoryStatus === "checking" ? <small role="status">{t("checkingRole")}</small> :
        <button disabled={busy} onClick={props.retryRole}>{t("checkRole")}</button>}
    </div>}
    {!props.loadingInbox && (regular.length > 1 || data.inbox.nextBefore || props.history) && <>
      {regular.length > 1 && <button className={s.link} onClick={() => setMore(!more)}>{t(more ? "hideHistory" : "history")}</button>}
      {more && regular.slice(1).map(m => <Message key={m.id} {...props} item={m} />)}
      <History {...props} />
    </>}
  </>;
}

function Person(props: Props) {
  const t = useTranslations("worldWork");
  const { data, index, focus, go, base } = props;
  const me = focus.id === data.viewer.id;
  const name = index.people.get(focus.id);
  const roles = index.roles.get(focus.id) ?? [];
  const work = data.actions.filter(a => a.assigneeId === focus.id).map(a => index.byKey.get("task/" + a.id + "/")!).sort(dueFirst);
  if (!name) return <p>{t("memberGone")}</p>;
  return <>
    <div className={s.stack}>
      <small className={s.eyebrow}>{t(me ? "you" : "colleague")}</small><h2 tabIndex={-1}>{name}</h2>
      <div className={s.row}>{roles.map(r => <button className={s.link} key={r.id} onClick={() => go("role", r.id)}>{index.roleLabel(r)}</button>)}</div>
    </div>
    {!me && <Conversation {...props} />}
    <div className={s.divider}><h3>{t("openTasks")}</h3>
      <Rows entries={work} go={go} empty={<small>{t("noShared")}</small>} />
      <RecordLink base={base} path={"/members/" + encodeURIComponent(focus.id)} name={t("profile")} />
    </div>
  </>;
}

function RecipientPicker({ index, viewerId, status, choose, retry, cancel }: {
  index: WorldIndex; viewerId: string; status: Props["directoryStatus"];
  choose: (id: string) => void; retry: () => void; cancel: () => void;
}) {
  const t = useTranslations("worldWork");
  const world = useTranslations("world");
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const find = useMemo(() => handoffDirectory(index, viewerId, t("member")), [index, viewerId, t]);
  const matches = find(text);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.scrollIntoView({ block: "center" });
  }, []);
  return <div className={s.recipients} role="group" aria-label={t("choose")}>
    <label>{world("find")}
      <input ref={input} type="search" placeholder={t("byRole")} value={text}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (text) setText("");
            else cancel();
          }
          if (event.key === "Enter" && text.trim() && status === "ready" && matches.length === 1) {
            event.preventDefault();
            choose(matches[0].id);
          }
        }} />
    </label>
    {status === "checking" ? <small role="status">{t("checking")}</small> :
      status === "failed" ? <>
        <small role="status">{t("failed")}</small>
        <button onClick={() => { input.current?.focus(); retry(); }}>{t("refreshPeople")}</button>
      </> : <>
        <small role="status">{matches.length ? t("matches", { count: matches.length }) :
          t(text.trim() ? "noMatches" : "nobody")}</small>
        <Rows key={text} entries={matches} size={5} go={(_, id) => { if (id) choose(id); }} />
      </>}
  </div>;
}

function TaskCompletion({ current, stale, busy, finish, children }: {
  stale?: boolean;
  current?: WorldTask; busy: boolean; finish: (outcome: string, discussionRevision: string, sources: ResultSources) => Promise<void>; children: ReactNode;
}) {
  const t = useTranslations("worldWork");
  const world = useTranslations("world");
  const [draft, setDraft] = useState<{ text: string; revision: string; updatedAt: string; sources: ResultSources }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const revision = current?.discussionRevision;
  const latest = current?.discussion?.at(-1);
  // Keep the in-memory result through a reread, but hide it until the
  // assignment and discussion have both been confirmed again.
  if (stale || (draft && !revision)) return null;
  const changedTask = !!draft && draft.updatedAt !== current?.updatedAt;
  const sourceChange = draft?.text.trim() ? sourceChangeMessage(draft.sources, current) : undefined;
  const review = !!sourceChange || changedTask || (!!draft && draft.revision !== revision);
  const discussion = current && latest && <details key={revision} className={s.block} open={review}>
    <summary>{t("discussion")}{!review && latest.body && " · " + (latest.body.length > 120 ? latest.body.slice(0, 120) + "…" : latest.body)}</summary>
    {current.discussion.map(entry => <p key={entry.id} className={s.copy}>
      <strong>{t(entry.mine ? "you" : "teamMember")}{entry.resolved && " · " + t("resolved")}</strong> · {entry.body}
    </p>)}
  </details>;
  function edit(text: string) {
    if (!current || !revision || busy) return;
    setDraft({ text, revision, updatedAt: current.updatedAt, sources: resultSources(current) });
    requestAnimationFrame(() => {
      field.current?.focus({ preventScroll: true });
      field.current?.scrollIntoView({ block: "center" });
    });
  }
  function cancel() {
    if (busy) return;
    setDraft(undefined);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  if (draft === undefined) return <>
    {discussion}
    <button ref={trigger} className={current?.next ? undefined : s.primary} disabled={busy || !revision}
      onClick={() => edit("")}><Check size={17} />{t("mark")}</button>
    {children}
  </>;
  const outcome = draft.text.trim();
  const disabled = busy || !revision || review || !outcome;
  return <form autoComplete="off" onSubmit={event => {
    event.preventDefault();
    if (!disabled) void finish(outcome, draft.revision, draft.sources);
  }} onKeyDown={event => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      cancel();
    }
  }}>
    {discussion}
    <label>{t("question")}
      <textarea ref={field} required rows={3} maxLength={2000} value={draft.text} readOnly={busy || review || !revision}
        aria-describedby="world-result-info" onChange={event => setDraft({ ...draft, text: event.target.value, sources: resultSources(current) })} />
    </label>
    <div id="world-result-info" className={s.stack}>
      {review && <small className={s.warning} role="status">{t(sourceChange ?? (changedTask ? "resultTaskChanged" : "changed"))}</small>}
      {current?.next && <small className={s.warning}>{t("unfinished")}</small>}
      <small>{t("visibleResult")}</small>
    </div>
    <div className={s.row}>
      {review ? <button key="review" type="button" className={s.primary} data-review-result disabled={busy}
        onClick={() => edit(draft.text)}>{t("reviewResult")}</button> :
        <button key="save" type="submit" className={s.primary} disabled={disabled}
          onClick={event => { if (event.detail > 1) event.preventDefault(); }}><Check size={16} />{t("save")}</button>}
      <button type="button" disabled={busy} onClick={cancel}>{world("cancel")}</button>
    </div>
  </form>;
}

function Task({ data, index, focus, go, send, busy, base, focusEnabled, api, taskRefresh, invalidateTask,
  handOver, offer, chooseColleague, directoryStatus }: Props) {
  const t = useTranslations("worldWork");
  const locale = useLocale();
  const day = useTranslations("memberDay");
  const world = useTranslations("world");
  const choosing = offer === focus.id;
  const toggle = useRef<HTMLButtonElement>(null);
  const task = data.actions.find(a => a.id === focus.id);
  const [saved, setSaved] = useState(false);
  const receipt = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (saved) {
      receipt.current?.focus({ preventScroll: true });
      receipt.current?.scrollIntoView({ block: "center" });
    }
  }, [saved]);
  const { current, stale, failed } = useTaskDetail(task, { api, data, taskRefresh, invalidateTask });
  if (!task && saved) return <>
    <h2 ref={receipt} tabIndex={-1}>{day("taskCompleted")}</h2>
    <RecordLink base={base} path={"/actions/" + encodeURIComponent(focus.id) + "#completion"} name={world("outcome")} />
    <button onClick={() => go("home")}>{t("myTasks")}</button>
  </>;
  if (!task) return <>
    <p>{t("missing")}</p>
    {/* A reload keeps the task URL but loses the acknowledgement. Only the
        Action itself can confirm access and whether a result was recorded. */}
    {/^[a-zA-Z0-9_-]{1,191}$/.test(focus.id) &&
      <RecordLink base={base} path={"/actions/" + encodeURIComponent(focus.id) + "#completion"} name={t("checkTask")} />}
  </>;
  const owner = task.assigneeId && index.people.get(task.assigneeId);
  const circle = index.circles.find(c => c.id === task.circleId);
  return <>
    {stale ? <p role="status">{t("staleTask")}</p> : <>
      <small className={s.eyebrow}>{t(task.status === "OPEN" ? "open" : "progress")}</small>
      <h2>{task.title}</h2>
      {current?.agreement && <TaskAgreement agreement={current.agreement}
        historyHref={base && task.version > 1 ? taskHistoryHref(base, task.id) : undefined} />}
      {base && current?.proposal && <TaskProposal base={base} proposal={current.proposal} newTab />}
      {base && current && <TaskSources base={base} batches={current.batches} practices={current.practices} reviews={current.reviews} newTab />}
      {current?.hasPrivateNote && <TaskHandoff batches={current.batches} workspaceId={data.workspace.id} actionId={current.id}
        version={current.version} updatedAt={current.updatedAt} />}
      {current?.body && <p className={s.copy}>{current.body}</p>}
      {base && current && <TaskInvitations base={base} task={current} />}
      {!current && <small>{t(failed ? "failedTask" : "loadingTask")}</small>}
      {!!current?.total && <div className={s.block}>
        <small>{t("steps", { done: current.done, total: current.total })}</small>
        {current.next && <h3>{current.next.title}</h3>}
        {task.canComplete && current.next && current.stepsEnabled &&
          <button className={s.primary} disabled={busy} onClick={() => send({ kind: "STEP", ...actionRevision(task),
            checklistItemId: current.next!.id, ...resultSources(current) }, t("stepDone"))}><Check size={16} />{t("step")}</button>}
      </div>}
      {task.due && <p>{t("taskDue")} <time dateTime={task.due}>{taskDate(task.due, locale)}</time></p>}
      <div className={s.row}>
        {owner && <button onClick={() => go("person", task.assigneeId!)}>{day("assignedTo", { owner })}</button>}
        {circle && <button className={s.link} onClick={() => go("circle", circle.id)}>{circle.name}<ArrowRight size={14} /></button>}
      </div>
    </>}
    {task.canComplete && <TaskCompletion key={[task.id, task.version, data.accessRevision].join("/")}
      current={current} stale={stale} busy={busy} finish={async (completedVia, expectedDiscussionRevision, sources) => {
        setSaved(false);
        if (await send({ kind: "COMPLETE", ...actionRevision(task), completedVia,
          expectedDiscussionRevision, ...sources }, day("taskCompleted"))) setSaved(true);
      }}>
      <button ref={toggle} aria-expanded={choosing} onClick={() => chooseColleague(!choosing)}>
        <ArrowRightLeft size={15} />{choosing ? world("cancel") : t("handOver")}
      </button>
      {choosing && <RecipientPicker index={index} viewerId={data.viewer.id} status={directoryStatus}
        choose={handOver} retry={() => chooseColleague(true)}
        cancel={() => { chooseColleague(false); toggle.current?.focus(); }} />}
      {focusEnabled && <RecordLink base={base} path={"/today?action=" + encodeURIComponent(task.id)} name={t("focus")} />}
    </TaskCompletion>}
    {!stale && <RecordLink base={base} path={"/actions/" + encodeURIComponent(task.id)} name={t("full")} />}
  </>;
}

type Colleague = Data["agents"][number];
type Review = NonNullable<Colleague["otherReviews"]>[number];
const reviewTime = new Intl.DateTimeFormat("en", {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: "UTC",
});

function AgentEditor({ agent, review, text, busy, send, edit, submitted }: {
  agent: Colleague; review?: Review; text: string; busy: boolean; send: Props["send"];
  edit: (value: string) => void; submitted: () => void;
}) {
  const disabled = busy || !text.trim() || !(review ? agent.canReply : agent.canAsk);
  return <>
    {review && <>
      <div className={s.warning}>{review.question}</div>
      <details><summary>Read draft and context</summary><div className={s.copy}>{review.review}</div></details>
    </>}
    {(!review || agent.canReply) && <form onSubmit={async e => {
      e.preventDefault();
      if (disabled) return;
      const result = await send(review ? { kind: "AGENT_REPLY", agentId: agent.id, runId: review.runId, stepId: review.stepId, text }
        : { kind: "AGENT_ASK", agentId: agent.id, text }, review ? "Review sent for revision" : "Draft queued");
      if (result) submitted();
    }}>
      <label>{review ? "Your guidance" : "Request a proposal draft"}
        <textarea rows={4} required readOnly={busy} value={text} onChange={e => edit(e.target.value)}
          placeholder={review ? "What should change?" : "What should the proposal address?"} maxLength={review ? 4000 : 8000} />
      </label>
      <small>Queues an agent run for review. Nothing is approved or published.</small>
      <button className={s.primary} disabled={disabled}><Send size={15} />{review ? "Send feedback" : "Queue draft"}</button>
    </form>}
  </>;
}

function RevisionLinks({ agent, base, newTab }: { agent: Colleague; base: string; newTab: boolean }) {
  const t = useTranslations("agentReview");
  const day = useTranslations("memberDay");
  const history = agent.revisions?.filter(item => !item.nextStepId) ?? [];
  if (!history.length && !agent.moreRevisions) return null;
  return <div className={s.reviews} data-agent-revisions role="group" aria-label={t("history")}>
    <h3>{t(agent.moreRevisions ? "archive" : "history")}</h3>
    {history.map((item, i) => (
      <a key={item.stepId} className={s.item} data-revision={item.stepId} data-revision-status={item.status} {...(newTab && separateTab)}
        href={base + "/today?focus=1&question=" + encodeURIComponent(item.stepId)}>
        <span className={s.grow}><bdi>{item.title}</bdi>{newTab && ` (${t("newTab")})`}
          <small>{t("submission", { number: i + 1 })} · {t(`revision.${item.status}`)} · <time dateTime={item.submittedAt}>{reviewTime.format(new Date(item.submittedAt))} UTC</time></small>
        </span>
        <ArrowRight size={16} aria-hidden />
      </a>
    ))}
    {agent.moreRevisions && <a className={s.item} {...(newTab && separateTab)}
      href={base + "/today?reviews=2#reviews"}>
      <span className={s.grow}>{day("olderFeedback")}{newTab && ` (${t("newTab")})`}</span>
      <ArrowRight size={16} aria-hidden />
    </a>}
  </div>;
}

function Agent({ agent, data, base, send, busy, focusEnabled }: Props & { agent: Colleague }) {
  const t = useTranslations("agentReview");
  const paired = focusEnabled && base ? agent.revisions?.filter(item => item.nextStepId) : undefined;
  const [selection, select] = useState<string | null>(agent.stepId);
  const [notes, setNotes] = useState(() => new Map<string, string>());
  // Looking up earlier guidance must not unmount another draft's local reply.
  const newTab = notes.size > 0;
  const { reviews, canCompose, asking, expired, displaced, chosen, editor, inspect } = agentPanel(agent, selection, notes);
  if (expired.length) {
    const next = new Map(notes);
    for (const key of expired) next.delete(key);
    setNotes(next);
  }
  function save(key: string, value: string) {
    setNotes(previous => {
      const next = new Map(previous);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  }
  // Pin the first question that arrives while this panel is already open.
  if (chosen && chosen.stepId !== selection) select(chosen.stepId);
  return <>
    <small className={s.eyebrow}>{agent.external ? "External agent" : "AI colleague"}</small>
    <h2><Bot size={23} /> {agent.name}</h2>
    <p className={s.muted}>{agent.key.replaceAll("-", " ")} · {agentStatus[agent.status]}</p>
    {reviews.length > 0 && (reviews.length > 1 || canCompose || !!paired?.length) && <div className={s.reviews} role="group" aria-label="Choose a draft">
      {reviews.map((item, index) => {
        const original = paired?.find(r => r.nextStepId === item.stepId)?.stepId;
        return <AgentReviewPair key={item.stepId} base={base} stepId={item.stepId} original={original}
          number={index + 1} className={s.reviewPair} newTab={newTab}>
          <button className={s.item} disabled={busy} aria-pressed={item === chosen} onClick={() => select(item.stepId)}>
            <span className={s.grow}>{item.review.split("\n", 1)[0].slice(0, 110)}
              <small>{t(original ? "revised" : "draft", { number: index + 1 })} · <time dateTime={item.askedAt}>{reviewTime.format(new Date(item.askedAt))} UTC</time></small>
            </span>
            {item === chosen && <Check size={16} aria-hidden />}
          </button>
        </AgentReviewPair>;
      })}
      {agent.moreReviews && <small>Showing the latest {reviews.length} drafts. Earlier drafts appear as you finish reviews.</small>}
      {canCompose && <button className={s.link} disabled={busy} aria-pressed={asking} onClick={() => select("request")}>
        <Plus size={16} />New request
      </button>}
    </div>}
    {displaced && <small role="status">Your draft is outside this list. Your note will return if the draft reappears while this panel is open.</small>}
    {editor && <AgentEditor key={editor} agent={agent} review={chosen} text={notes.get(editor) ?? ""} send={send} busy={busy}
      edit={value => { select(editor); save(editor, value); }}
      submitted={() => { save(editor, ""); select(null); }} />}
    {agent.working && (asking || reviews.length > 0) && <small role="status">Another draft is being prepared.</small>}
    {!asking && !agent.canReply && <small>{agent.external ? "Activity is managed by the connected service." :
      agent.status === "RUNNING" || agent.status === "PENDING" ? "The worker is preparing the next step." : "This agent has no request for you right now."}</small>}
    {focusEnabled && base && chosen && <a href={base + "/today?focus=1&question=" + encodeURIComponent(chosen.stepId)}
      {...(newTab && separateTab)}>
      {t("inFocus")}{newTab && ` (${t("newTab")})`}<ArrowUpRight size={14} aria-hidden />
    </a>}
    {focusEnabled && base && <RevisionLinks agent={agent} base={base} newTab={newTab} />}
    {data.canManageAgents && <RecordLink base={base} path={inspect ? "/agents?tab=observability&agentRunId=" + encodeURIComponent(inspect)
      : "/agents?tab=registry"} name={inspect ? "Inspect run" : "Agent settings"} />}
  </>;
}

export function Inspector(props: Props) {
  const t = useTranslations("worldWork");
  const locale = useLocale();
  const world = useTranslations("world");
  const { data, index, focus, go, base } = props;
  switch (focus.kind) {
    case "supplier": case "customer": case "network": case "district": return <CompanyPanel {...props} />;
    case "home": return <Start {...props} />;
    case "task": return <Task {...props} />;
    case "person": return <Person {...props} />;
    case "agent": {
      const agent = data.agents.find(a => a.id === focus.id);
      if (!agent) return <p>Agent unavailable.</p>;
      return <Agent key={agent.id} agent={agent} {...props} />;
    }
    case "inbox": {
      const offers = incomingHandoffs(data, index, locale, t);
      const latest = new Map<string, Entry>();
      for (const m of data.inbox.items.slice().reverse()) {
        const id = personId(m, data);
        const entry = index.byKey.get(entryKey({ kind: "person", id }));
        if (entry && !latest.has(id)) latest.set(id, { ...entry, detail: (chatContent(m).text || m.actionTitle || t("handoff")).slice(0, 85) });
      }
      return <><h2>{world("messages")}</h2>
        {offers.length > 0 && <><h3>{t("forYou")}</h3>
          <Rows entries={offers} go={go} size={4} revealOffer={props.returnOffer} /><h3>{t("chats")}</h3></>}
        {!props.loadingInbox && <><Rows entries={[...latest.values()]} go={go} empty={<p>{t("noChats")}</p>} />
          <History {...props} /></>}
        <div className={s.divider}><h3>{t("newChat")}</h3>
          <Rows entries={index.directory.filter(e => e.kind === "person" && e.id !== data.viewer.id)} go={go} size={6} />
        </div></>;
    }
    case "circle": {
      const place = index.circles.find(c => c.id === focus.id);
      if (!place) return <p>Circle unavailable.</p>;
      const circle = data.circles.find(c => c.id === place.id);
      const children = index.circles.filter(e => data.circles.some(c => c.id === e.id && c.parentId === place.id));
      const parent = index.circles.find(e => e.id === circle?.parentId);
      const work = [...(index.byCircle.get(place.id)?.values() ?? [])];
      const tasks = work.filter(e => e.kind === "task").sort(dueFirst);
      const colleagues = work.filter(e => e.kind !== "task");
      const roles = index.responsibilities.get(place.id) ?? [];
      const routes = data.flows.flatMap(f => f.stages.flatMap((stage, i) => stage.circleId === place.id ?
        [{ kind: "stage", id: f.id, stage: i, name: f.title, detail: stage.name }] : []));
      return <>
        <small className={s.eyebrow}>{circle ? "Circle" : "Shared space"}</small>
        <h2>{place.name}</h2>
        {circle?.purpose && <p>{circle.purpose}</p>}
        {parent && <button className={s.link} onClick={() => go("circle", parent.id)}>Part of {parent.name}</button>}
        {!!tasks.length && <div className={s.divider}><h3>{t("openTasks")} · {tasks.length}</h3>
          <Rows entries={tasks} go={go} size={3} /></div>}
        {!!roles.length && <div className={s.divider}><h3>Roles · {roles.length}</h3>
          <Rows entries={roles} go={go} size={4} /></div>}
        {!!colleagues.length && <div className={s.divider}><h3>People and agents</h3>
          <Rows entries={colleagues} go={go} size={6} /></div>}
        {!work.length && !roles.length && <small>No people or shared tasks here yet.</small>}
        {!!routes.length && <div className={s.divider}><h3>Responsible for</h3><Rows entries={routes} go={go} /></div>}
        {!!children.length && <div className={s.divider}><h3>Circles</h3><Rows entries={children} go={go} /></div>}
        {circle && <RecordLink base={base} path={"/circles/" + encodeURIComponent(circle.id)} name="Open circle" />}
      </>;
    }
    case "role": {
      const role = data.roles.find(r => r.id === focus.id);
      if (!role) return <p>Role unavailable.</p>;
      const place = index.circles.find(c => c.id === role.circleId);
      const stages = roleStages(data.flows, role, place?.name ?? "this circle");
      const pagedFlows = data.hasMoreFlows || (props.flowPage ?? 1) > 1;
      return <><small className={s.eyebrow}>Role</small><h2>{role.name}</h2>
        {role.purpose && <p>{role.purpose}</p>}
        {!!role.accountabilities.length && <div className={s.block}><h3>Responsible for</h3>
          <ul className={s.remit}>{role.accountabilities.map((item, i) => <li key={i}>{item}</li>)}</ul>
        </div>}
        {(stages.length > 0 || pagedFlows) && <section className={s.divider} aria-label="Role stages">
          <h3>Work stages</h3>
          <Rows entries={stages} go={go} size={4} empty={<small>No stages for this role on this page.</small>} />
          {pagedFlows && <small>Showing this page of flows. Use the flow pages to find more stages.</small>}
        </section>}
        <RoleHolders key={role.revision} role={role} {...props} />
        {place && <Line entry={place} go={go} />}
        <RecordLink base={base} path={"/roles/" + encodeURIComponent(role.id)} name="Open role" /></>;
    }
    default: return <Operations {...props} />;
  }
}
