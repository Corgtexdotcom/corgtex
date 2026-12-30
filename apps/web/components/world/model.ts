import type { readWorldUpdate, WorldSnapshot } from "@corgtex/domain";
import { lotReference } from "./lot-reference";
import { companyIndex, outboundSummary, untrackedStatus, type CompanyScene } from "./company";
import type { Seat, Site } from "./campus";
import type { FactoryLot, FactoryStage } from "./factory";

export type Data = WorldSnapshot;
export type WorldUpdate = Awaited<ReturnType<typeof readWorldUpdate>>;

export function stageResponsibility(roles: Data["roles"], stage: { circleId?: string; roleId?: string }) {
  const responsible = roles.filter(r => r.circleId === stage.circleId && (!stage.roleId || r.id === stage.roleId));
  // A shared stage does not designate a role, even when only one is visible.
  return { role: stage.roleId ? responsible[0] : undefined, members: new Set(responsible.flatMap(r => r.memberIds)) };
}

export function roleStages(flows: Data["flows"], role: Pick<Data["roles"][number], "id" | "circleId">, circleName: string): Entry[] {
  return flows.flatMap(flow => flow.stages.flatMap((stage, i) => {
    if (stage.circleId !== role.circleId || (stage.roleId && stage.roleId !== role.id)) return [];
    const held = flow.totals.stages[i].held;
    return [{ held, entry: {
      kind: "stage", id: flow.id, stage: i, name: flow.title, question: held > 0,
      detail: [stage.name, held > 0 ? `${held} held` : "", !stage.roleId ? `Shared by ${circleName} · any role` : ""].filter(Boolean).join(" · "),
    } }];
  })).sort((a, b) => b.held - a.held).map(row => row.entry);
}

export function ownersChanged(roles: Data["roles"], owners: WorldUpdate["owners"]) {
  if (!owners) return false;
  const { members: known } = stageResponsibility(roles, owners);
  return known.size !== owners.memberIds.length || owners.memberIds.some(id => !known.has(id));
}

export type BatchCheck = { id: string; version: number; requestId: string; success: string };

export function batchOutcome(check: BatchCheck, batch: Data["selectedBatch"],
  t: (key: "missingBatch" | "savedChanged" | "changedBatch" | "verifyBatch") => string) {
  if (!batch || batch.id !== check.id) return { error: true, text: t("missingBatch") };
  if (batch.confirmedVersion === check.version + 1 && batch.version >= batch.confirmedVersion) {
    return { text: batch.version === batch.confirmedVersion ? check.success : t("savedChanged") };
  }
  return { error: true, text: batch.version > check.version
    ? t("changedBatch")
    : t("verifyBatch") };
}

// The same batch can appear on the factory floor, on a truck and in an
// off-page selection. A write receipt cannot replace any of those records.
export function retireBatch(data: Data, id: string): Data {
  return {
    ...data,
    batches: data.batches.filter(batch => batch.id !== id),
    deliveries: data.deliveries?.filter(batch => batch.id !== id),
    selectedBatch: data.selectedBatch?.id === id ? null : data.selectedBatch,
  };
}

type Message = Data["inbox"]["items"][number];
export type Acceptance = { offerId: string; receiptId: string; task: Data["actions"][number] };

// A retry can replay an old acceptance after someone has reassigned the work.
// Use the small update only for the exact transfer and no other changed tasks.
export function acceptedTask(expected: Acceptance, viewer: string, items: Message[], changed: Set<string>, task?: WorldUpdate["assignment"]) {
  if (!task || task.id !== expected.task.id || task.version !== expected.task.version + 1 ||
    task.circleId !== expected.task.circleId || task.assigneeId !== viewer || !task.canComplete) return;
  if ([...changed].some(id => id !== task.id)) return;
  const matches = items.some(item => item.id === expected.receiptId && item.offerId === expected.offerId &&
    item.kind === "ACCEPT" && item.senderId === viewer && item.actionId === task.id && item.actionUpdatedAt === task.updatedAt);
  return matches ? task : undefined;
}

type Handoff = Pick<Message, "id" | "actionId" | "actionStatus" | "actionUpdatedAt"> & { status?: Message["status"] };
export function changedHandoffs(previous: Handoff[], current: Handoff[], sameLatestPage = false) {
  const known = new Map(previous.map(item => [item.id, item]));
  const changed = new Set<string>();
  for (const item of current) {
    const prior = known.get(item.id);
    known.delete(item.id);
    if (!prior || (prior.actionId === item.actionId && prior.actionStatus === item.actionStatus
      && prior.actionUpdatedAt === item.actionUpdatedAt)) continue;
    if (prior.actionId) changed.add(prior.actionId);
    if (item.actionId) changed.add(item.actionId);
  }
  // A pinned offer can disappear when its action changes without a chat event.
  // Recheck the task, but never infer a decision from changing history pages.
  if (sameLatestPage) {
    for (const prior of known.values()) {
      if (prior.status === "pending" && prior.actionId) changed.add(prior.actionId);
    }
  }
  return changed;
}

export function incomingHandoffs(data: Data, { people, handoffTask, circleNames }: WorldIndex, locale: string,
  t: (key: "handoff" | "offered" | "offerNumber", values?: Record<string, string | number>) => string): Entry[] {
  const offers = data.inbox.items.filter(m => m.status === "pending" && m.recipientId === data.viewer.id);
  const label = (m: Message) => JSON.stringify([people.get(m.senderId), m.actionTitle]);
  const counts = new Map<string, number>();
  for (const item of offers) {
    const key = label(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return offers.map((m, i) => {
    let detail = t("offered", { name: people.get(m.senderId) ?? "" });
    if ((counts.get(label(m)) ?? 0) > 1) {
      const note = m.body.trim();
      const preview = note.length > 80 ? note.slice(0, 80) + "…" : note;
      detail = [people.get(m.senderId), t("offerNumber", { number: i + 1 }), messageTime(m.createdAt, locale), preview].filter(Boolean).join(" · ");
    }
    const circleId = handoffTask(m)?.circleId;
    const circle = circleId && circleNames.get(circleId);
    return { kind: "handoff", id: m.id, name: m.actionTitle ?? t("handoff"), due: m.actionDue,
      detail: circle ? circle + " · " + detail : detail };
  });
}

// The inbox can receive an offer before the full directory has caught up.
// Admit only the offered revision, and only for the card being reviewed.
export function handoffPreview(item: Message | undefined, index: WorldIndex) {
  if (!item) return;
  if (item.status === "pending" && item.actionId && item.actionUpdatedAt && item.actionVersion) {
    return { id: item.actionId, version: item.actionVersion, updatedAt: item.actionUpdatedAt };
  }
  if (item.status === "pending" || item.acceptedNote || (item.status === "accepted" && item.body)) {
    return index.handoffTask(item);
  }
}

// Show the note once, with its acceptance, even when both events share a page.
export function conversationItems(data: Data, peer: string, handoffId?: string) {
  const messages = data.inbox.items.filter(m => personId(m, data) === peer).reverse();
  const quoted = new Set(messages.flatMap(m => m.acceptedNote && m.offerId ? [m.offerId] : []));
  const selected = handoffId ? messages.find(m => m.offerId === handoffId) ?? messages.find(m => m.id === handoffId) : undefined;
  const pending = messages.filter(m => m !== selected && m.status === "pending");
  const regular = messages.filter(m => m !== selected && m.status !== "pending" && !quoted.has(m.id));
  return { selected, pending, regular };
}

// A decision receipt settles the invitation, but it isn't a fresh assignment.
// A change of membership also invalidates the old private conversation.
export type HandoffScope = "offer" | "assignment" | "task";
export function retireOffer(data: Data, offerId: string, scope: HandoffScope): Data {
  const offer = data.inbox.items.find(item => item.id === offerId && item.status === "pending");
  if (!offer) return data;
  const items = data.inbox.items.filter(item => scope === "task" ? item.actionId !== offer.actionId : item.id !== offerId);
  return {
    ...data,
    inbox: { ...data.inbox, items },
    actions: scope === "offer" ? data.actions : data.actions.filter(action => action.id !== offer.actionId),
  };
}

export function forgetConversation(data: Data, peer: string): Data {
  const items = data.inbox.items.filter(item => personId(item, data) !== peer);
  return { ...data, inbox: { items, peerId: null, nextBefore: null } };
}

export type Focus = {
  kind: string; id: string; stage?: number; handoffId?: string;
  viaRole?: { roleId: string; circleId: string };
  clientRequest?: { id: string; version: number };
};
export const home: Focus = { kind: "home", id: "" };
export type PanelProps = {
  base?: string;
  focusEnabled?: boolean;
  flowPage?: number;
  receiptPage?: number;
  changeReceipts?: (page?: number, holdPage?: number) => Promise<boolean>;
  data: Data;
  focus: Focus;
  go: (kind: string, id?: string, stage?: number, clientRequest?: Focus["clientRequest"]) => void;
  contactHolder: (role: Data["roles"][number], memberId: string, clientRequest?: Focus["clientRequest"]) => void;
  busy: boolean;
  send: (command: Record<string, unknown>, success: string) => Promise<{flowId?: string; batchId?: string | null} | null>;
};
export type Entry = Focus & {
  name: string; detail: string; question?: boolean; handoff?: boolean; working?: boolean;
  due?: string | null; lotRef?: string;
};
export type Scene = CompanyScene | { type: "campus"; sites: Site[] } | { type: "room"; site: Site; seats: Seat[] }
  | { type: "factory"; stages: FactoryStage[] };
export type Location = { kind: "campus" | "room" | "studio" | "factory"; id: string; name: string; entries: Entry[]; page: number };
export const roomSize = 6;
export const agentStatus = {
  RUNNING: "Working", WAITING_APPROVAL: "Awaiting review", PENDING: "Queued",
  EXTERNAL: "External agent", AVAILABLE: "Available", DISCONNECTED: "Disconnected", PAUSED: "Paused",
};

export function watchAgents(agents: Data["agents"], focus: Focus) {
  // A second device can start or answer a question without a local job.
  return agents.some(a => a.working || a.status === "RUNNING" || a.status === "PENDING" ||
    (focus.kind === "agent" && a.id === focus.id && a.status === "WAITING_APPROVAL"));
}

export function agentPanel(agent: Data["agents"][number], selection: string | null, notes: ReadonlyMap<string, string>) {
  const { runId, stepId, question, review, askedAt } = agent;
  const reviews = runId && stepId && question && review && askedAt
    ? [{ runId, stepId, question, review, askedAt }, ...(agent.otherReviews ?? [])] : [];
  // A job on another device temporarily prevents queueing. Keep the
  // author's local request intact while that revision is being prepared.
  const canCompose = agent.canAsk || (!!agent.working && agent.key === "proposal-drafting");
  const asking = canCompose && (selection === "request" || agent.status === "AVAILABLE");
  // Keep only unsent text in this panel, never a cached copy of review data.
  // A step missing from a truncated page may still be open on another device.
  const expired = [...notes.keys()].filter(key => key === "request" ? !canCompose :
    !agent.moreReviews && !reviews.some(r => r.stepId === key));
  const selected = reviews.find(r => r.stepId === selection);
  const displaced = !selected && !!agent.moreReviews && selection !== null && selection !== "request" && notes.has(selection);
  const chosen = asking || displaced ? undefined : selected ?? reviews[0];
  const editor = asking ? "request" : chosen?.stepId;
  const inspect = chosen?.runId ?? (!asking && !displaced ? runId : null);
  return { reviews, canCompose, asking, expired, displaced, chosen, editor, inspect };
}

export function matches(entry: Focus, target: Focus) {
  return entry.kind === target.kind && entry.id === target.id && entry.stage === target.stage;
}

// Many requests share one desk. A fresh visit must use the selected
// request, and an independent directory lookup must carry no request.
export function navigationPath(path: Focus[], next: Focus) {
  if (next.kind === "home") return [home];
  const prior = next.clientRequest ? -1 : path.findIndex(f => !f.viaRole && !f.clientRequest && matches(f, next));
  if (prior !== -1) return path.slice(0, prior + 1);
  const focus = path.at(-1);
  const trail = focus?.kind === "receive" || focus?.kind === "create" ? path.slice(0, -1) : path;
  return [...trail, next];
}

export function personId(item: Data["inbox"]["items"][number], data: Data) {
  return item.senderId === data.viewer.id ? item.recipientId : item.senderId;
}

export function entryKey(entry: Focus) {
  return [entry.kind, entry.id, entry.stage].join("/");
}

export function count(n: number, unit: string) {
  return n + " " + unit + (n === 1 ? "" : "s");
}

// Use the same calendar day as Today and Focus on both sides of a handoff.
const dates = (locale: string) => ({
  day: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }),
  sent: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" }),
});
const english = dates("en");
const spanish = dates("es");

export function taskDate(value: string, locale: string) {
  return (locale === "es" ? spanish : english).day.format(new Date(value));
}

export function messageTime(value: string, locale: string) {
  return (locale === "es" ? spanish : english).sent.format(new Date(value)) + " UTC";
}

// Number only indistinguishable choices. The task id, never the number, binds
// the selected revision and private note when the directory changes.
export function handoffChoices(tasks: Entry[], locale: string, due: string,
  distinguish: (values: { number: number; total: number; label: string }) => string) {
  const groups = new Map<string, string[]>();
  for (const task of tasks) {
    const label = [task.due && due + " " + taskDate(task.due, locale), task.detail, task.name].filter(Boolean).join(" · ");
    const group = groups.get(label);
    if (group) group.push(task.id);
    else groups.set(label, [task.id]);
  }
  const labels = new Map<string, string>();
  for (const [label, ids] of groups) {
    ids.forEach((id, i) => labels.set(id, ids.length === 1 ? label : distinguish({ number: i + 1, total: ids.length, label })));
  }
  return labels;
}

export function dueFirst(a: Entry, b: Entry) {
  if (!a.due || !b.due) return Number(!!b.due) - Number(!!a.due);
  return a.due.localeCompare(b.due);
}

function normalize(value: string) {
  return value.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/\s+/g, " ").trim();
}

export function keyboardMatch(results: Entry[], term: string) {
  if (results.length === 1) return results[0];
  // Exact names sort first. Never guess between two equally named records.
  const q = normalize(term);
  const reference = q.replace(/[ -]/g, "").toUpperCase();
  const exact = (entry: Entry) => normalize(entry.name) === q || entry.lotRef?.replaceAll("-", "") === reference;
  if (results.length > 1 && exact(results[0]) && !exact(results[1])) return results[0];
}

// Each hit must be explainable by one visible record. A role's remit is
// not a property of every colleague or task in the same room.
function directorySearch(entries: Entry[], descriptions: Map<string, string[]>) {
  const rows = entries.map(entry => {
    const name = normalize(entry.name);
    const summary = normalize([name, entry.detail, entry.kind, entry.lotRef].join(" "));
    const reference = entry.lotRef?.toLowerCase().replaceAll("-", "");
    const context = (descriptions.get(entryKey(entry)) ?? []).filter(Boolean).map(text => ({ text, value: normalize(text) }));
    return { entry, name, summary, context, reference };
  });
  return (query: string): Entry[] => {
    const q = normalize(query);
    if (!q) return [];
    const terms = q.split(" ");
    const compact = q.replace(/[ -]/g, "");
    const exact: Entry[] = [], direct: Entry[] = [], related: Entry[] = [];
    for (const { entry, name, summary, context, reference } of rows) {
      if (name === q || reference === compact) exact.push(entry);
      else if (terms.every(term => summary.includes(term))) direct.push(entry);
      else {
        const match = context.find(line => terms.every(term => summary.includes(term) || line.value.includes(term)));
        if (match) related.push({ ...entry, detail: match.text });
      }
    }
    return [...exact, ...direct, ...related];
  };
}

export function makeIndex(data: Data, mapOnly = false) {
  const pending = new Set(data.inbox.items.filter(i => i.status === "pending").map(i => personId(i, data)));
  const byCircle = new Map<string, Map<string, Entry>>();
  const roles = new Map<string, Data["roles"]>();
  for (const r of data.roles) {
    for (const id of r.memberIds) {
      if (!roles.has(id)) roles.set(id, []);
      roles.get(id)!.push(r);
    }
  }
  const directory: Entry[] = [];
  const locations = new Map<string, string[]>();
  function locate(entry: Entry, ids: string[]) {
    directory.push(entry);
    if (!ids.length) ids = [""];
    locations.set(entryKey(entry), ids);
    for (const id of ids) {
      if (!byCircle.has(id)) byCircle.set(id, new Map());
      byCircle.get(id)!.set(entryKey(entry), entry);
    }
  }
  for (const a of data.agents) {
    const detail = a.otherReviews?.length
      ? (a.otherReviews.length + 1) + (a.moreReviews ? "+" : "") + " drafts to review" : agentStatus[a.status];
    locate({ kind: "agent", id: a.id, name: a.name, detail, question: !!a.question,
      working: !!a.working || a.status === "RUNNING" }, a.circleIds);
  }
  const people = new Map(data.people.map(p => [p.id, p.name]));
  for (const p of data.people) {
    const assigned = roles.get(p.id) ?? [];
    locate({ kind: "person", id: p.id, name: p.name, handoff: pending.has(p.id),
      detail: assigned.map(r => r.name).join(" · ") || "Member" }, assigned.map(r => r.circleId));
  }
  const circleNames = new Map(data.circles.map(c => [c.id, c.name]));
  const tasks = new Map(data.actions.map(action => [action.id, action]));
  function handoffTask(message: Message) {
    const task = message.actionId && tasks.get(message.actionId);
    return task && task.updatedAt === message.actionUpdatedAt ? task : undefined;
  }
  const mine: Entry[] = [];
  for (const a of data.actions) {
    const circle = a.circleId && circleNames.get(a.circleId);
    const owner = people.get(a.assigneeId ?? "") ?? "Shared action";
    const entry = { kind: "task", id: a.id, name: a.title, due: a.due, detail: circle ? circle + " · " + owner : owner };
    locate(entry, a.circleId ? [a.circleId] : []);
    if (a.canComplete) mine.push({ ...entry, detail: circle ?? "" });
  }
  mine.sort(dueFirst);
  const circles: Entry[] = data.circles.map(c => {
    const here = [...(byCircle.get(c.id)?.values() ?? [])];
    return { kind: "circle", id: c.id, name: c.name, detail: mapOnly ? "Team" : count(here.filter(a => a.kind === "task").length, "task"),
      question: here.some(a => a.question), handoff: here.some(a => a.handoff) };
  });
  if (byCircle.has("") || !circles.length) {
    const shared = [...(byCircle.get("")?.values() ?? [])];
    circles.push({ kind: "circle", id: "", name: "Commons", detail: "Workspace-wide",
      question: shared.some(a => a.question), handoff: shared.some(a => a.handoff) });
  }
  const flows: Entry[] = data.flows.map(f => ({ kind: "flow", id: f.id, name: f.title, detail: f.output,
    question: f.totals.stages.some(stage => stage.held > 0) }));
  const places = [...flows, ...circles];
  const company = companyIndex(data, places);
  const services = new Set(data.flows.filter(f => f.finish === "complete").map(f => f.id));
  // A confirmed trip may leave both pages while its receipt is still selected.
  const batches: Entry[] = [...company.records.values()].map(b => {
    const status = b.status === "shipped" && services.has(b.flowId) ? "completed"
      : outboundSummary(b) ?? (b.status === "shipped" ? untrackedStatus : b.status);
    return { kind: "batch", id: b.id, name: b.label, detail: b.supplier + " · " + status,
      lotRef: services.has(b.flowId) ? undefined : lotReference(b.id), question: !!b.question };
  });
  const traveling = new Set(company.journeys.map(j => j.batch.id));
  const descriptions = new Map<string, string[]>();
  for (const c of data.circles) descriptions.set(entryKey({ kind: "circle", id: c.id }), [c.purpose]);
  const roleLabel = (role: Data["roles"][number]) =>
    [role.name, circleNames.get(role.circleId)].filter(Boolean).join(" · ");
  const responsibilities = new Map<string, Entry[]>();
  const roleEntries = data.roles.map(r => {
    const holders = [...new Set(r.memberIds)].flatMap(id => people.get(id) ?? []);
    const summary = holders.length ? holders.slice(0, 2).join(", ") + (holders.length > 2 ? " +" + (holders.length - 2) : "")
      : "No visible role holders";
    const entry = { id: r.id, name: r.name, kind: "role", detail: summary };
    if (!responsibilities.has(r.circleId)) responsibilities.set(r.circleId, []);
    responsibilities.get(r.circleId)!.push(entry);
    // Keep the circle visible when a matching responsibility replaces the holder summary.
    const circle = circleNames.get(r.circleId);
    const withCircle = (text: string) => circle ? circle + " · " + text : text;
    descriptions.set(entryKey(entry), [r.purpose, ...r.accountabilities].filter(Boolean).map(withCircle));
    return { ...entry, detail: withCircle(summary) };
  });
  const search: Entry[] = [...places, ...directory, ...company.endpoints, ...company.deliveries,
    ...batches.filter(b => !traveling.has(b.id)), ...roleEntries];
  const byKey = new Map(search.map(e => [entryKey(e), e]));
  return { company, byCircle, roles, roleLabel, responsibilities, directory, locations, places, people, batches, search, circleNames, handoffTask,
    find: directorySearch(search, descriptions), byKey, mine, circles };
}
export type WorldIndex = ReturnType<typeof makeIndex>;

// Build this only while choosing a recipient. Keep the roster's privacy-safe
// labels and match each role with its own circle, never another assignment.
export function handoffDirectory(index: WorldIndex, viewerId: string, member = "Member") {
  const rows = [...index.people].filter(([id]) => id !== viewerId).map(([id, name]) => {
    const labels = (index.roles.get(id) ?? []).map(index.roleLabel);
    return { id, name, key: normalize(name), roles: labels.map(label => ({ label, key: normalize(label) })) };
  }).sort((a, b) => a.key.localeCompare(b.key, "en"));
  return (query: string): Entry[] => {
    const terms = normalize(query).split(" ");
    const results: Entry[] = [];
    for (const row of rows) {
      const remaining = terms.filter(term => !row.key.includes(term));
      const roles = remaining.length ? row.roles.filter(role => remaining.every(term => role.key.includes(term))) : row.roles;
      if (remaining.length && !roles.length) continue;
      const detail = roles.slice(0, 2).map(role => role.label).join("\n") || member;
      results.push({ id: row.id, name: row.name, kind: "person",
        detail: roles.length > 2 ? detail + " +" + (roles.length - 2) : detail });
    }
    return results;
  };
}

export function locate(data: Data, index: WorldIndex, focus: Focus, priorRoom?: string): Location {
  const batch = focus.kind === "batch" ? index.company.records.get(focus.id) : null;
  const flow = data.flows.find(f => f.id === (batch?.flowId ?? focus.id));
  if (flow && ["flow", "receive", "stage", "batch"].includes(focus.kind)) {
    const service = flow.finish === "complete";
    const entries = flow.stages.map((s, i) => {
      const totals = flow.totals.stages[i];
      const requests = totals.active + totals.held;
      return { kind: "stage", id: flow.id, stage: i, name: s.name, question: totals.held > 0,
        detail: !totals.units ? "Clear" : service ? count(requests, "request") : totals.units + " " + flow.unit };
    });
    if (service) return { kind: "studio", id: flow.id, name: flow.title, entries,
      page: Math.floor((batch?.stage ?? focus.stage ?? 0) / roomSize) };
    return { kind: "factory", id: flow.id, name: flow.title, entries, page: 0 };
  }
  const choices = index.locations.get(entryKey(focus));
  const selected = choices?.includes(priorRoom ?? "\0") ? priorRoom : choices?.[0];
  const circleId = focus.kind === "circle" ? focus.id :
    focus.kind === "role" ? data.roles.find(r => r.id === focus.id)?.circleId : selected;
  const circle = index.circles.find(c => c.id === circleId);
  if (circle) {
    const entries = [...(index.byCircle.get(circle.id)?.values() ?? [])];
    return { kind: "room", id: circle.id, name: circle.name, entries, page: Math.max(0, Math.floor(entries.findIndex(e => matches(e, focus)) / roomSize)) };
  }
  const district = focus.kind === "district" && index.company.districts.get(focus.id);
  if (district && district.members.every(e => e.kind === "flow" || e.kind === "circle")) {
    return { kind: "campus", id: district.id, name: district.name, entries: district.members, page: 0 };
  }
  return { kind: "campus", id: "", name: data.workspace.name,
    entries: [...index.places, ...index.company.endpoints, ...index.company.deliveries], page: 0 };
}

export function sceneAt(data: Data, location: Location, entries: Entry[]): Scene {
  if (location.kind === "factory") {
    return { type: "factory", stages: data.flows.find(f => f.id === location.id)!.stages };
  }
  if (location.kind === "studio") {
    // Service stages are desks, not individual colleagues. Keep the same
    // stage keys and order in the room, the list and the request panel.
    const site = { id: location.id, name: location.name, kind: "review", active: false };
    return { type: "room", site, seats: entries.map(e => ({
      id: entryKey(e), name: e.name, kind: "task", active: !!e.question,
    })) };
  }
  if (location.kind === "campus") {
    const services = new Set(data.flows.filter(f => f.finish === "complete").map(f => f.id));
    return { type: "campus", sites: entries.map(e => ({ id: e.id, name: e.name,
      kind: e.kind === "flow" ? (services.has(e.id) ? "review" : "factory") : e.id ? "" : "commons", active: !!e.question })) };
  }
  const site = { id: location.id, name: location.name, kind: location.id ? "" : "commons", active: false };
  return { type: "room", site, seats: entries.map(e => ({ id: e.id, name: e.name, kind: e.kind as Seat["kind"],
    active: e.kind === "person" ? e.id === data.viewer.id : !!(e.working || e.question), handoff: e.handoff, working: e.working })) };
}

export function lotsAt(data: Data, location: Location): FactoryLot[] {
  if (location.kind !== "factory") return [];
  const selected = data.selectedBatch;
  const lots = selected && !data.batches.some(b => b.id === selected.id) ? [selected, ...data.batches] : data.batches;
  return lots.flatMap(b => b.flowId !== location.id || b.status === "incoming" ? [] :
    [{ id: b.id, stage: b.stage, blocked: b.status === "held", quantity: b.units, status: b.status }]);
}
