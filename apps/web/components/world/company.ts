import type { Data, Entry, Focus } from "./model";
import { lotReference } from "./lot-reference";
import type { Site } from "./campus";
import type { RoadTrip } from "./company/roads";

type Batch = Data["batches"][number];
type Point = { x: number; z: number };
type Plot = Site & Point;
type Partner = Entry & { loads: Batch[] };
type District = Entry & { members: Entry[] };
type Journey = { entry: Entry; batch: Batch; from: Entry; to: Entry };
export type CompanyScene = {
  type: "company";
  sites: Plot[];
  trips: (Omit<RoadTrip, "fraction"> & { departedAt: string; eta: string })[];
};

function progress(start: string, end: string, now: number) {
  const at = Date.parse(start);
  const duration = Date.parse(end) - at;
  return duration > 0 && Number.isFinite(now) ? Math.min(1, Math.max(0, (now - at) / duration)) : 0;
}

export function deliveryProgress(batch: Batch, now: number) {
  const trip = batch.delivery;
  return !trip ? 0 : trip.arrivedAt ? 1 : progress(trip.departedAt, trip.eta, now);
}

export function truckAt(trip: CompanyScene["trips"][number], now: number): RoadTrip {
  return { ...trip, fraction: progress(trip.departedAt, trip.eta, now) };
}

export function visibleBatches(data: Data) {
  const records = [...(data.deliveries ?? []), ...data.batches];
  if (data.selectedBatch) records.push(data.selectedBatch);
  return new Map(records.map(batch => [batch.id, batch]));
}

export function deliveryHolds(batch: Batch) {
  if (!batch.receipts) return batch.sourceHolds;
  const { balance, holds } = batch.receipts;
  return { ...holds, units: balance.holds.reduce((sum, row) => sum + row.units, 0) };
}

export const untrackedStatus = "Shipped without tracking";

// An inbound receipt names a workstation, not the eventual customer.
export function outboundSummary(batch: Pick<Batch, "status" | "delivery" | "proofRecordedAt">) {
  if (batch.proofRecordedAt) return "Delivered · proof recorded by dispatch";
  const trip = batch.delivery;
  if (trip?.direction !== "outbound") return undefined;
  const route = (trip.arrivedAt ? "Delivered to " : "On the way to ") + trip.destination;
  return trip.carrier ? route + " · " + trip.carrier : route;
}

export function loadDetails(batch: Batch, unit: string) {
  return [batch.units.toLocaleString("en-US") + " " + unit,
    batch.delivery?.direction === "outbound" && batch.supplier.trim(), batch.delivery?.carrier].filter(Boolean).join(" · ");
}

const eta = new Intl.DateTimeFormat("en-GB", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC",
});
const key = (entry: Focus) => entry.kind + "/" + entry.id;

// Endpoints are names entered on physical batches. Keep the two roles
// separate even if a customer and a supplier have the same name.
export function companyIndex(data: Data, places: Entry[]) {
  const flows = new Map(places.filter(e => e.kind === "flow").map(e => [e.id, e]));
  const units = new Map(data.flows.map(f => [f.id, f.unit]));
  const services = new Set(data.flows.filter(f => f.finish === "complete").map(f => f.id));
  const partners = new Map<string, Partner>();
  const journeys: Journey[] = [];
  const records = visibleBatches(data);
  function partner(kind: "supplier" | "customer", label: string, batch: Batch) {
    const name = label.trim();
    const id = name.toLowerCase();
    const ref = key({ kind, id });
    if (!partners.has(ref)) partners.set(ref, { kind, name, id, loads: [], detail: kind === "supplier" ? "Supplier" : "Destination" });
    const place = partners.get(ref)!;
    place.loads.push(batch);
    return place;
  }
  for (const batch of records.values()) {
    const flow = flows.get(batch.flowId);
    if (!flow || services.has(flow.id)) continue;
    const source = partner("supplier", batch.supplier, batch);
    const trip = batch.delivery;
    if (!trip) continue;
    const outbound = trip.direction === "outbound";
    const from = outbound ? flow : source;
    const to = outbound ? partner("customer", trip.destination, batch) : flow;
    if (trip.arrivedAt) continue;
    const entry = { kind: "delivery", id: batch.id, name: batch.label, lotRef: lotReference(batch.id),
      detail: from.name + " → " + to.name + "\n" + loadDetails(batch, units.get(flow.id)!) +
        "\nETA " + eta.format(new Date(trip.eta)) + " UTC" };
    journeys.push({ entry, batch, from, to });
  }
  journeys.sort((a, b) => Date.parse(a.batch.delivery!.eta) - Date.parse(b.batch.delivery!.eta) || a.batch.id.localeCompare(b.batch.id));
  const endpoints = [...partners.values()].sort((a, b) => b.loads.length - a.loads.length || a.name.localeCompare(b.name, "en"));
  const deliveries = journeys.map(j => j.entry);

  // Each bank has five addresses. Companies with many places get
  // districts, never an arbitrary first page of disconnected buildings.
  const plots: { entry: Entry; site: Plot }[] = [];
  const districts = new Map<string, District>();
  const locations = new Map<string, number>();
  const center = [[0, -1], [-8, -1], [8, -1], [0, 1], [8, 1], [-8, 1]];
  const edges = [[-16, -1], [-16, 1], [16, -1], [16, 1]];
  const suppliers = endpoints.filter(e => e.kind === "supplier");
  const customers = endpoints.filter(e => e.kind === "customer");
  const edgeCount = Math.min(edges.length, endpoints.length);
  const supplyCount = Math.min(suppliers.length, Math.max(2, edgeCount - customers.length));
  const spare = edges.slice(supplyCount, edges.length - (edgeCount - supplyCount));
  const main = [...center, ...spare];

  function placeGroup(entries: Entry[], slots: number[][], name: string, kind: string) {
    const count = Math.min(entries.length, slots.length);
    for (let i = 0; i < count; i++) {
      const start = Math.floor(i * entries.length / count);
      const end = Math.floor((i + 1) * entries.length / count);
      const members = entries.slice(start, end);
      let entry = members[0];
      if (members.length > 1) {
        const id = kind + "-" + i;
        const district = { kind: "district", id, name: name + " " + (start + 1) + "–" + end, detail: entry.name + " and more",
          members, question: members.some(e => e.question), handoff: members.some(e => e.handoff) };
        districts.set(id, district);
        entry = district;
      }
      const [x, bank] = slots[i];
      for (const member of members) locations.set(key(member), plots.length);
      const type = entry.kind === "district" ? "district" : entry.kind === "flow" && services.has(entry.id) ? "service"
        : entry.kind === "circle" && !entry.id ? "commons" : kind;
      plots.push({ entry, site: { x, z: bank * 7.25, id: entry.id, name: entry.name, kind: type, active: !!entry.question } });
    }
  }
  const offices = places.filter(e => e.kind === "circle");
  const flowCount = Math.min(flows.size, Math.max(3, main.length - offices.length));
  placeGroup([...flows.values()], main.slice(0, flowCount), "Flows", "factory");
  placeGroup(offices, main.slice(flowCount), "Offices", "office");
  placeGroup(suppliers, edges.slice(0, supplyCount), "Suppliers", "supplier");
  placeGroup(customers, edges.slice(edges.length - (edgeCount - supplyCount)).reverse(), "Destinations", "customer");
  return { plots, locations, journeys, partners, endpoints, deliveries, districts, records };
}

export type Company = ReturnType<typeof companyIndex>;

// A lot outside the current page must survive a refresh while inspecting
// its sites, checking the responsible role or readdressing a draft.
export function selectedLoad(company: Company, focus: Focus, priorId?: string) {
  if (focus.kind === "delivery" || focus.kind === "batch") return focus.id;
  if (focus.kind === "role" || focus.viaRole) return priorId;
  const loads = company.partners.get(key(focus))?.loads;
  return loads?.find(batch => batch.id === priorId)?.id ?? loads?.[0]?.id;
}

export function companyView(company: Company, focus: Focus) {
  const { plots, journeys, locations } = company;
  const selected = (j: Journey) => focus.kind === "delivery" ? j.entry.id === focus.id
    : focus.kind === "network" ? !!focus.id && j.batch.flowId === focus.id : key(j.from) === key(focus) || key(j.to) === key(focus);
  const visible = [...journeys.filter(selected), ...journeys.filter(j => !selected(j))].slice(0, 5);
  const sites = plots.map(p => p.site);
  const entries = plots.map(p => p.entry);
  function point(e: Entry) {
    const { x, z } = sites[locations.get(key(e))!];
    return { x, z };
  }
  const trips = visible.map(({ entry, batch, from, to }, i) => {
    const { direction, departedAt, eta } = batch.delivery!;
    return { id: entry.id, from: point(from), to: point(to), departedAt, eta,
      selected: selected(visible[i]), inbound: direction === "inbound", index: sites.length + i };
  });
  const scene: CompanyScene = { type: "company", sites, trips };
  return { entries: [...entries, ...visible.map(j => j.entry)], scene };
}
