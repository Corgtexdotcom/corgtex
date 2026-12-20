import type { WorldSnapshot } from "@corgtex/domain";
import { companyIndex, type CompanyScene } from "./company";
import type { Seat, Site } from "./campus";
import type { FactoryLot, FactoryStage } from "./factory";

export type Data = WorldSnapshot;
export type Focus = { kind: string; id: string; stage?: number };
export const home: Focus = { kind: "home", id: "" };
export type PanelProps = {
  data: Data;
  focus: Focus;
  go: (kind: string, id?: string, stage?: number) => void;
  busy: boolean;
  send: (command: Record<string, unknown>, success: string) => Promise<{flowId?: string; batchId?: string | null} | null>;
};
export type Entry = Focus & { name: string; detail: string; question?: boolean; handoff?: boolean; working?: boolean };
export type Scene = CompanyScene | { type: "campus"; sites: Site[] } | { type: "room"; site: Site; seats: Seat[] }
  | { type: "factory"; stages: FactoryStage[] };
export type Location = { kind: "campus" | "room" | "factory"; id: string; name: string; entries: Entry[]; page: number };
export const agentStatus = {
  RUNNING: "Working", WAITING_APPROVAL: "Awaiting review", PENDING: "Queued",
  EXTERNAL: "External agent", AVAILABLE: "Available", DISCONNECTED: "Disconnected", PAUSED: "Paused",
};

export function matches(entry: Focus, target: Focus) {
  return entry.kind === target.kind && entry.id === target.id && entry.stage === target.stage;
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
    locate({ kind: "agent", id: a.id, name: a.name, detail: agentStatus[a.status], question: !!a.question,
      working: a.status === "RUNNING" }, a.circleIds);
  }
  const people = new Map(data.people.map(p => [p.id, p.name]));
  for (const p of data.people) {
    const assigned = roles.get(p.id) ?? [];
    locate({ kind: "person", id: p.id, name: p.name, handoff: pending.has(p.id),
      detail: assigned.map(r => r.name).join(" · ") || "Member" }, assigned.map(r => r.circleId));
  }
  const tasks = data.actions.map(a => {
    const entry = { kind: "task", id: a.id, name: a.title, detail: people.get(a.assigneeId ?? "") ?? "Shared action" };
    locate(entry, a.circleId ? [a.circleId] : []);
    return entry;
  });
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
  const batches: Entry[] = data.batches.map(b => ({ kind: "batch", id: b.id, name: b.label,
    detail: b.supplier + " · " + (b.status === "shipped" && services.has(b.flowId) ? "completed" : b.status), question: !!b.question }));
  const traveling = new Set(company.journeys.map(j => j.batch.id));
  const search: Entry[] = [...places, ...directory, ...company.endpoints, ...company.journeys.map(j => ({
    ...j.entry, detail: [j.entry.detail, j.batch.delivery?.carrier].filter(Boolean).join(" · "),
  })), ...batches.filter(b => !traveling.has(b.id)), ...data.roles.map(r => ({
    id: r.id, name: r.name, kind: "role", detail: count(r.memberIds.length, "member"),
  }))];
  const byKey = new Map(search.map(e => [entryKey(e), e]));
  const mine = tasks.filter((_, i) => data.actions[i].canComplete);
  return { company, byCircle, roles, directory, locations, places, people, batches, search, byKey, mine, circles };
}
export type WorldIndex = ReturnType<typeof makeIndex>;

export function locate(data: Data, index: WorldIndex, focus: Focus, priorRoom?: string): Location {
  const batch = focus.kind === "batch" ? index.company.records.get(focus.id) : null;
  const flow = data.flows.find(f => f.id === (batch?.flowId ?? focus.id));
  if (flow && ["flow", "receive", "stage", "batch"].includes(focus.kind)) {
    const entries = flow.stages.map((s, i) => {
      const totals = flow.totals.stages[i];
      return { kind: "stage", id: flow.id, stage: i, name: s.name, question: totals.held > 0,
        detail: totals.units ? totals.units + " " + flow.unit : "Clear" };
    });
    return { kind: "factory", id: flow.id, name: flow.title, entries, page: 0 };
  }
  const choices = index.locations.get(entryKey(focus));
  const selected = choices?.includes(priorRoom ?? "\0") ? priorRoom : choices?.[0];
  const circleId = focus.kind === "circle" ? focus.id :
    focus.kind === "role" ? data.roles.find(r => r.id === focus.id)?.circleId : selected;
  const circle = index.circles.find(c => c.id === circleId);
  if (circle) {
    const entries = [...(index.byCircle.get(circle.id)?.values() ?? [])];
    return { kind: "room", id: circle.id, name: circle.name, entries, page: Math.max(0, Math.floor(entries.findIndex(e => matches(e, focus)) / 6)) };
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
  if (location.kind === "campus") {
    return { type: "campus", sites: entries.map(e => ({ id: e.id, name: e.name,
      kind: e.kind === "flow" ? "factory" : e.id ? "" : "commons", active: !!e.question })) };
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
