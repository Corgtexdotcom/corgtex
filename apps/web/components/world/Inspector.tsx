import type { WorldTask } from "@corgtex/domain";
import { useTranslations } from "next-intl";
import { AgentReviewPair, separateTab } from "../AgentReviewPair";
import { TaskProposal } from "../TaskProposal";
import { TaskSources } from "../TaskSources";
import { TaskAgreement, taskHistoryHref } from "../TaskAgreement";
import { TaskInvitations } from "../TaskInvitations";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRight, ArrowRightLeft, ArrowUpRight, Bot, Check, ChevronRight, CircleHelp, MessageCircle, Plus, Send } from "lucide-react";
import { agentPanel, agentStatus, conversationItems, count, dueFirst, entryKey, handoffDirectory, handoffLabel, incomingHandoffs, personId, roleStages, taskDate, type Data, type Entry, type PanelProps, type WorldIndex } from "./model";
import { CompanyPanel, InTransit } from "./CompanyPanel";
import { Operations } from "./Operations";
import { watchVisiblePage } from "./revalidate";
import { Line, Rows } from "./View";
import s from "./world.module.css";

type Props = PanelProps & {
  api: string; index: WorldIndex; older: () => void; history: boolean; latest: () => void;
  offer?: string; handOver: (memberId: string) => void; taskRefresh: number;
  chooseColleague: (open: boolean) => void;
  retryRole: () => void;
  loadingInbox: boolean;
  returnOffer?: string;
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
  const [text, setText] = useState("");
  const members = new Set(role.memberIds);
  const entries = index.directory.filter(e => e.kind === "person" && members.has(e.id) && (!onReview || e.id !== data.viewer.id));
  if (onReview && !entries.length) return <small>No other visible holders for {index.roleLabel(role)}.</small>;
  const query = text.trim().toLocaleLowerCase();
  const matches = entries.filter(entry => entry.name.toLocaleLowerCase().includes(query));
  return <>
    {onReview && <small>Choose a holder of {index.roleLabel(role)} to review your draft. Your message history stays private.</small>}
    <h3>Current role holders</h3>
    {entries.length > 4 && <label>Find a role holder
      <input type="search" value={text} placeholder="Search by name"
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
      ? `Showing ${matches.length} of ${entries.length} visible role holders`
      : count(entries.length, "visible role holder")}</small>}
    <Rows key={query} entries={matches} size={4} go={(_, id) => {
      if (!id) return;
      onReview?.();
      contactHolder(role, id);
    }}
      empty={<small>{query ? "No role holders match your search. Try another name or clear the search." : "No visible role holders."}</small>} />
  </>;
}

function Start({ data, index, go, base, focusEnabled, returnOffer }: Props) {
  const questions = index.directory.filter(e => e.question);
  const holds = index.batches.filter(e => e.question);
  const attention = [
    ...incomingHandoffs(data, index),
    ...questions.map(e => ({ ...e, name: e.name + " has a question" })),
    ...holds.map(e => ({ ...e, detail: "On hold · " + e.detail.split(" · ")[0] })),
  ];
  const recent = data.inbox.items.at(-1);
  return <>
    <div className={s.stack}>
      <small className={s.eyebrow}>Your workspace</small>
      <h2>{attention.length ? "Needs your attention" : "Your work"}</h2>
      {attention.length > 0 && <Rows entries={attention} go={go} size={4} revealOffer={returnOffer} />}
    </div>
    <InTransit index={index} go={go} />
    <div className={s.divider}>
      <div className={s.row}><h3 className={s.grow}>My tasks · {index.mine.length}</h3>
        {focusEnabled && <RecordLink base={base} path="/today?focus=1" name="Focus" />}</div>
      <Rows go={go} entries={index.mine} size={3}
        empty={<p className={s.muted}>No open shared tasks assigned to you.</p>} />
    </div>
    {recent && <div className={s.divider}>
      <button className={s.item} onClick={() => go("person", personId(recent, data))}>
        <MessageCircle size={18} />
        <span className={s.grow}>{index.people.get(personId(recent, data))}
          <small className={s.truncate} style={{ display: "block" }}>{recent.body || recent.actionTitle || "View conversation"}</small>
        </span>
        <ChevronRight size={15} />
      </button>
    </div>}
    <div className={s.divider}>
      <small>{count(data.people.length, "member")} · {count(data.agents.length, "agent")} · {count(data.actions.length, "task")}</small>
      <div className={s.row}>
        {data.canCreate && <button className={s.link} onClick={() => go("create")}><Plus size={15} />New flow</button>}
        {data.canManageAgents && <RecordLink base={base} path="/agents?tab=access" name="Connect agent" />}
      </div>
      <details><summary><CircleHelp size={14} /> Exploring the map</summary>
        <p className={s.muted}>Open a building, then select a colleague, agent or task. A question marks a decision. Desks show role assignments. Follow a truck to see its estimated route. Vehicle locations use departure time and ETA. Office seats do not show attendance.</p>
        <p className={s.muted}>Drag to turn, scroll or pinch to zoom. Shift-drag to pan. List opens the same records with a keyboard.</p>
      </details>
    </div>
  </>;
}

function Message({ item, data, index, send, busy, go, base, selected }: Props & { item: Item; selected?: boolean }) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected && document.activeElement === document.body) {
      card.current?.focus({ preventScroll: true });
      card.current?.scrollIntoView({ block: "center" });
    }
  }, [selected]);
  const sent = item.senderId === data.viewer.id;
  const accepted = item.kind === "ACCEPT" || item.status === "accepted";
  const task = index.handoffTask(item);
  const circle = task?.circleId && index.circleNames.get(task.circleId);
  const due = item.actionDue && taskDate(item.actionDue);
  const dateLabel = item.status === "pending" ? "Due" : "Current due date";
  const owner = task && task.assigneeId && index.people.get(task.assigneeId);
  const result = { ACCEPT: "Accepted", DECLINE: "Declined", WITHDRAW: "Withdrawn", CHAT: "", OFFER: "Handoff" }[item.kind];
  const answer = (kind: string) => send({ kind, offerId: item.id },
    kind === "ACCEPT" ? "Handoff accepted" : kind === "DECLINE" ? "Handoff declined" : "Offer withdrawn");
  return <div className={sent ? s.outgoing : s.bubble} data-handoff={item.offerId ?? item.id}
    ref={card} tabIndex={selected ? -1 : undefined} data-selected={selected || undefined}
    role={item.actionTitle ? "group" : undefined}
    aria-label={item.actionTitle && due ? `${item.actionTitle} · ${dateLabel} ${due}` : item.actionTitle ?? undefined}>
    <small>{sent ? "You" : data.people.find(p => p.id === item.senderId)?.name} · <time dateTime={item.createdAt}>
      {new Date(item.createdAt).toLocaleString("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" })} UTC</time></small>
    {result && <strong>{result}{item.status && " · " + item.status}</strong>}
    {accepted && item.actionId && item.actionStatus === "COMPLETED" ? <>
      <span>{item.actionTitle}</span>
      <strong className={s.finished}><Check size={15} aria-hidden /> Task completed</strong>
      {base && <a href={base + "/actions/" + encodeURIComponent(item.actionId) + "#completion"}
        aria-label={`View outcome for ${item.actionTitle}`}>View outcome <ArrowUpRight size={14} aria-hidden /></a>}
    </> : task
      ? <button className={s.link} onClick={() => go("task", task.id)}>{item.actionTitle}<ChevronRight size={14} /></button>
      : item.actionTitle && <span>{item.actionTitle}</span>}
    {owner && item.status !== "pending" && <small>{task.assigneeId === data.viewer.id ? "Assigned to you" : "Assigned to " + owner}</small>}
    {(circle || due) && <small>
      {circle}{circle && due && " · "}
      {due && item.actionDue && <strong>{dateLabel} <time dateTime={item.actionDue}>{due}</time></strong>}
    </small>}
    {item.body && <span className={s.copy}>{item.body}</span>}
    {item.status === "pending" && (sent ?
      <button disabled={busy} onClick={() => answer("WITHDRAW")}>Withdraw offer</button> :
      <div className={s.row}>
        <button className={s.primary} disabled={busy} onClick={() => answer("ACCEPT")}>Accept task</button>
        <button disabled={busy} onClick={() => answer("DECLINE")}>Decline</button>
      </div>)}
  </div>;
}

function History({ data, older, history, latest }: Props) {
  return <div className={s.row}>
    {history && <button className={s.link} onClick={latest}>Latest messages</button>}
    {data.inbox.nextBefore && <button className={s.link} onClick={older}>Earlier messages</button>}
  </div>;
}

function Conversation(props: Props) {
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
  const [more, setMore] = useState(false);
  const action = selection && data.actions.find(a => a.id === selection.id && a.canComplete
    && a.version === selection.version && a.updatedAt === selection.updatedAt);
  const selectedTask = action && index.mine.find(t => t.id === action.id);
  const handoffId = props.history ? undefined : focus.handoffId;
  const { selected, pending, regular } = conversationItems(data, peer, handoffId);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (changed || props.loadingInbox || (selection && !action)) return;
    const text = { recipientId: peer, viaRole: via, body: draft.trim() };
    const result = await send(action ? { kind: "OFFER", ...text, ...actionRevision(action) } : { kind: "CHAT", ...text },
      action ? "Handoff offered. You own it until accepted." : "Message sent");
    if (result) { setDraft(""); setSelection(null); }
  }
  return <>
    {selected ? <Message key={selected.id} {...props} item={selected} selected /> :
      handoffId && !props.loadingInbox && <p role="status">The selected handoff is no longer in this view.</p>}
    {handoffId && pending.length > 0 && <h3>Other handoffs</h3>}
    {pending.map(m => <Message key={m.id} {...props} item={m} />)}
    {regular.slice(0, 1).map(m => <Message key={m.id} {...props} item={m} />)}
    <form onSubmit={submit}>
      {role && !changed && <small>Private to <strong>{index.people.get(peer)}</strong> via {index.roleLabel(role)}</small>}
      {selection && <>
        <label>Offer one of your tasks
          <select value={action?.id ?? ""} onChange={e => setSelection(selectTask(e.target.value))} required disabled={changed}>
            <option value="">Select a task</option>
            {index.mine.map(t => <option key={t.id} value={t.id}>{handoffLabel(t)}</option>)}
          </select>
        </label>
        {selection.id && !action && <p role="alert">The task changed or is unavailable. Choose a task again before sending.</p>}
        {selectedTask && <p role="status"><strong>{handoffLabel(selectedTask)}</strong></p>}
        <small>You stay responsible until they accept.</small>
      </>}
      <textarea value={draft} onChange={e => setDraft(e.target.value)} aria-label="Private message" maxLength={2000} readOnly={changed}
        placeholder={selection ? "Add a handoff note…" : "Write a private message…"} required={!selection} />
      {!changed && <div className={s.row}>
        <button className={s.primary} disabled={busy || props.loadingInbox || (selection ? !action : !draft.trim())}>
          <Send size={15} />{selection ? "Offer task" : "Send"}
        </button>
        {selection ? <button type="button" onClick={() => setSelection(null)}>Cancel</button> :
          !!index.mine.length && <button type="button" onClick={() => setSelection(selectTask(""))}><ArrowRightLeft size={15} />Hand over</button>}
      </div>}
    </form>
    {changed && <div className={s.stack} data-role-changed>
      <p role="alert" ref={warning} tabIndex={-1} className={s.warning}>The role changed. Sending to this person is paused.</p>
      {role ? <RoleHolders key={role.revision} role={role} {...props} onReview={() => setMore(false)} /> :
        props.directoryStatus === "checking" ? <small role="status">Checking current holders…</small> :
        <button disabled={busy} onClick={props.retryRole}>Check role again</button>}
    </div>}
    {!props.loadingInbox && (regular.length > 1 || data.inbox.nextBefore || props.history) && <>
      {regular.length > 1 && <button className={s.link} onClick={() => setMore(!more)}>{more ? "Hide history" : "Conversation history"}</button>}
      {more && regular.slice(1).map(m => <Message key={m.id} {...props} item={m} />)}
      <History {...props} />
    </>}
  </>;
}

function Person(props: Props) {
  const { data, index, focus, go, base } = props;
  const me = focus.id === data.viewer.id;
  const name = index.people.get(focus.id);
  const roles = index.roles.get(focus.id) ?? [];
  const work = data.actions.filter(a => a.assigneeId === focus.id).map(a => index.byKey.get("task/" + a.id + "/")!).sort(dueFirst);
  if (!name) return <p>Member unavailable.</p>;
  return <>
    <div className={s.stack}>
      <small className={s.eyebrow}>{me ? "You" : "Colleague"}</small><h2 tabIndex={-1}>{name}</h2>
      <div className={s.row}>{roles.map(r => <button className={s.link} key={r.id} onClick={() => go("role", r.id)}>{index.roleLabel(r)}</button>)}</div>
    </div>
    {!me && <Conversation {...props} />}
    <div className={s.divider}><h3>Open tasks</h3>
      <Rows entries={work} go={go} empty={<small>No shared tasks assigned.</small>} />
      <RecordLink base={base} path={"/members/" + encodeURIComponent(focus.id)} name="Member profile" />
    </div>
  </>;
}

function RecipientPicker({ index, viewerId, status, choose, retry, cancel }: {
  index: WorldIndex; viewerId: string; status: Props["directoryStatus"];
  choose: (id: string) => void; retry: () => void; cancel: () => void;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const find = useMemo(() => handoffDirectory(index, viewerId), [index, viewerId]);
  const matches = find(text);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.scrollIntoView({ block: "center" });
  }, []);
  return <div className={s.recipients} role="group" aria-label="Choose a colleague">
    <label>Find a colleague
      <input ref={input} type="search" placeholder="Name, role or circle" value={text}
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
    {status === "checking" ? <small role="status">Checking colleagues…</small> :
      status === "failed" ? <>
        <small role="status">Couldn’t check current roles.</small>
        <button onClick={() => { input.current?.focus(); retry(); }}>Refresh colleagues</button>
      </> : <>
        <small role="status">{matches.length ? count(matches.length, "colleague") :
          text.trim() ? "No matches. Try another name, role or circle." : "No other colleagues are visible."}</small>
        <Rows key={text} entries={matches} size={5} go={(_, id) => { if (id) choose(id); }} />
      </>}
  </div>;
}

function TaskCompletion({ current, busy, finish, children }: {
  current?: WorldTask; busy: boolean; finish: (outcome: string, discussionRevision: string) => Promise<void>; children: ReactNode;
}) {
  const [draft, setDraft] = useState<{ text: string; revision: string }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const revision = current?.discussionRevision;
  const latest = current?.discussion?.at(-1);
  const review = !!draft && !!revision && draft.revision !== revision;
  const discussion = current && latest && <details key={revision} className={s.block} open={review}>
    <summary>Recent discussion{!review && latest.body && " · " + (latest.body.length > 120 ? latest.body.slice(0, 120) + "…" : latest.body)}</summary>
    {current.discussion.map(entry => <p key={entry.id} className={s.copy}>
      <strong>{entry.mine ? "You" : "Team member"}{entry.resolved && " · Resolved"}</strong> · {entry.body}
    </p>)}
  </details>;
  function edit(text: string) {
    if (!revision || busy) return;
    setDraft({ text, revision });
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
      onClick={() => edit("")}><Check size={17} />Mark complete</button>
    {children}
  </>;
  const outcome = draft.text.trim();
  const disabled = busy || !revision || review || !outcome;
  return <form autoComplete="off" onSubmit={event => {
    event.preventDefault();
    if (!disabled) void finish(outcome, draft.revision);
  }} onKeyDown={event => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      cancel();
    }
  }}>
    {discussion}
    <label>What did you finish?
      <textarea ref={field} required rows={3} maxLength={2000} value={draft.text} readOnly={busy || review || !revision}
        aria-describedby="world-result-info" onChange={event => setDraft({ ...draft, text: event.target.value })} />
    </label>
    <div id="world-result-info" className={s.stack}>
      {review && <small className={s.warning} role="status">The discussion changed. Check your result before completing the task.</small>}
      {current?.next && <small className={s.warning}>Some steps are still open. Check them before closing this task.</small>}
      <small>Anyone who can open this task can read the result.</small>
    </div>
    <div className={s.row}>
      {review ? <button key="review" type="button" className={s.primary} data-review-result disabled={busy}
        onClick={() => edit(draft.text)}>Review my result</button> :
        <button key="save" type="submit" className={s.primary} disabled={disabled}
          onClick={event => { if (event.detail > 1) event.preventDefault(); }}><Check size={16} />Save and complete</button>}
      <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
    </div>
  </form>;
}

function Task({ data, index, focus, go, send, busy, base, focusEnabled, api, taskRefresh, invalidateTask,
  handOver, offer, chooseColleague, directoryStatus }: Props) {
  const choosing = offer === focus.id;
  const toggle = useRef<HTMLButtonElement>(null);
  const task = data.actions.find(a => a.id === focus.id);
  const [completion, setCompletion] = useState<"attempted" | "saved">();
  const receipt = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (completion === "saved") {
      receipt.current?.focus({ preventScroll: true });
      receipt.current?.scrollIntoView({ block: "center" });
    }
  }, [completion]);
  const [result, setResult] = useState<{ refresh: number; revision: string; detail: WorldTask | null; stale?: boolean }>();
  const revision = task?.updatedAt;
  const version = task?.version;
  const memberId = data.viewer.id;
  const workspaceId = data.workspace.id;
  const access = data.accessRevision;
  useEffect(() => {
    if (!revision) return;
    const url = api + "?task=" + encodeURIComponent(focus.id);
    const stale = () => {
      setResult({ refresh: taskRefresh, revision, detail: null, stale: true });
      invalidateTask("task");
    };
    const read = async (signal: AbortSignal) => {
      try {
        const response = await fetch(url, { cache: "no-store", signal });
        if (signal.aborted) return;
        if (response.status === 401) return invalidateTask("access");
        if ([403, 404, 409].includes(response.status)) return stale();
        if (!response.ok) throw Error();
        const record: WorldTask = await response.json();
        if (signal.aborted) return;
        if (record.memberId !== memberId || record.workspaceId !== workspaceId || record.accessRevision !== access) {
          return invalidateTask("access");
        }
        if (record.id !== focus.id || record.version !== version || record.updatedAt !== revision) return stale();
        setResult({ refresh: taskRefresh, revision, detail: record });
      } catch {
        if (!signal.aborted) setResult({ refresh: taskRefresh, revision, detail: null });
      }
    };
    return watchVisiblePage(read, 12000, true);
  }, [api, memberId, workspaceId, access, focus.id, revision, version, taskRefresh, invalidateTask]);
  const latest = result?.refresh === taskRefresh && result?.revision === revision ? result : undefined;
  const detail = latest?.detail;
  const current = detail?.memberId === memberId && detail?.id === focus.id && detail.version === version ? detail : undefined;
  if (!task && completion === "saved") return <>
    <h2 ref={receipt} tabIndex={-1}>Task completed</h2>
    <RecordLink base={base} path={"/actions/" + encodeURIComponent(focus.id) + "#completion"} name="View outcome" />
    <button onClick={() => go("home")}>My tasks</button>
  </>;
  if (!task) return <>
    <p>This task is no longer open or visible.</p>
    {completion && <RecordLink base={base} path={"/actions/" + encodeURIComponent(focus.id)} name="Check full task" />}
  </>;
  if (latest?.stale) return <p role="status">This task changed. Refresh to see its current details.</p>;
  const owner = task.assigneeId && index.people.get(task.assigneeId);
  const circle = index.circles.find(c => c.id === task.circleId);
  return <>
    <small className={s.eyebrow}>{task.status === "OPEN" ? "Open task" : "In progress"}</small>
    <h2>{task.title}</h2>
    {current?.agreement && <TaskAgreement agreement={current.agreement}
      historyHref={base && task.version > 1 ? taskHistoryHref(base, task.id) : undefined} />}
    {base && current?.proposal && <TaskProposal base={base} proposal={current.proposal} />}
    {base && current && <TaskSources base={base} batches={current.batches} practices={current.practices} reviews={current.reviews} newTab />}
    {current?.body && <p className={s.copy}>{current.body}</p>}
    {base && current && <TaskInvitations base={base} task={current} />}
    {!current && <small>{detail === null ? "Details unavailable. Refresh to try again." : "Loading details…"}</small>}
    {!!current?.total && <div className={s.block}>
      <small>{current.done} of {current.total} steps complete</small>
      {current.next && <h3>{current.next.title}</h3>}
      {task.canComplete && current.next && current.stepsEnabled &&
        <button className={s.primary} disabled={busy} onClick={() => send({ kind: "STEP", ...actionRevision(task),
          checklistItemId: current.next!.id }, "Step completed")}><Check size={16} />Finish step</button>}
    </div>}
    {task.due && <p>Due <time dateTime={task.due}>{taskDate(task.due)}</time></p>}
    <div className={s.row}>
      {owner && <button onClick={() => go("person", task.assigneeId!)}>Assigned to {owner}</button>}
      {circle && <button className={s.link} onClick={() => go("circle", circle.id)}>{circle.name}<ArrowRight size={14} /></button>}
    </div>
    {task.canComplete && <>
      <TaskCompletion key={task.version + "/" + task.updatedAt} current={current} busy={busy} finish={async (completedVia, expectedDiscussionRevision) => {
        setCompletion("attempted");
        if (await send({ kind: "COMPLETE", ...actionRevision(task), completedVia, expectedDiscussionRevision }, "Task completed")) setCompletion("saved");
      }}>
        <button ref={toggle} aria-expanded={choosing} onClick={() => chooseColleague(!choosing)}>
          <ArrowRightLeft size={15} />{choosing ? "Cancel" : "Hand over"}
        </button>
        {choosing && <RecipientPicker index={index} viewerId={data.viewer.id} status={directoryStatus}
          choose={handOver} retry={() => chooseColleague(true)}
          cancel={() => { chooseColleague(false); toggle.current?.focus(); }} />}
        {focusEnabled && <RecordLink base={base} path={"/today?action=" + encodeURIComponent(task.id)} name="Work through in Focus" />}
      </TaskCompletion>
    </>}
    <RecordLink base={base} path={"/actions/" + encodeURIComponent(task.id)} name="Open full task" />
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
  const history = agent.revisions?.filter(item => !item.nextStepId);
  if (!history?.length) return null;
  return <div className={s.reviews} data-agent-revisions role="group" aria-label={t("history")}>
    <h3>{t("history")}</h3>
    {history.map((item, i) => (
      <a key={item.stepId} className={s.item} data-revision={item.stepId} data-revision-status={item.status} {...(newTab && separateTab)}
        href={base + "/today?focus=1&question=" + encodeURIComponent(item.stepId)}>
        <span className={s.grow}><bdi>{item.title}</bdi>{newTab && ` (${t("newTab")})`}
          <small>{t("submission", { number: i + 1 })} · {t(`revision.${item.status}`)} · <time dateTime={item.submittedAt}>{reviewTime.format(new Date(item.submittedAt))} UTC</time></small>
        </span>
        <ArrowRight size={16} aria-hidden />
      </a>
    ))}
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
    {focusEnabled && base && !!agent.revisions?.length && <RevisionLinks agent={agent} base={base} newTab={newTab} />}
    {data.canManageAgents && <RecordLink base={base} path={inspect ? "/agents?tab=observability&agentRunId=" + encodeURIComponent(inspect)
      : "/agents?tab=registry"} name={inspect ? "Inspect run" : "Agent settings"} />}
  </>;
}

export function Inspector(props: Props) {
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
      const offers = incomingHandoffs(data, index);
      const latest = new Map<string, Entry>();
      for (const m of data.inbox.items.slice().reverse()) {
        const id = personId(m, data);
        const entry = index.byKey.get(entryKey({ kind: "person", id }));
        if (entry && !latest.has(id)) latest.set(id, { ...entry, detail: (m.body || m.actionTitle || "Handoff").slice(0, 85) });
      }
      return <><h2>Messages</h2>
        {offers.length > 0 && <><h3>Handoffs for you</h3>
          <Rows entries={offers} go={go} size={4} revealOffer={props.returnOffer} /><h3>Conversations</h3></>}
        {!props.loadingInbox && <><Rows entries={[...latest.values()]} go={go} empty={<p>No conversations yet.</p>} />
          <History {...props} /></>}
        <div className={s.divider}><h3>New conversation</h3>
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
        {!!tasks.length && <div className={s.divider}><h3>Open tasks · {tasks.length}</h3>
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
