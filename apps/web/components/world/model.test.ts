import { describe, expect, it } from "vitest";
import { lotReference, parseLotReference } from "./lot-reference";
import { companyView, deliveryProgress, outboundSummary, selectedLoad, truckAt } from "./company";
import { createCompanyMap } from "./company/map";
import { createTranslator } from "next-intl";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import { acceptedTask, agentPanel, batchOutcome, changedHandoffs, conversationItems, entryKey, forgetConversation, handoffDirectory, handoffChoices, handoffPreview, home, incomingHandoffs, keyboardMatch, locate, lotsAt, makeIndex, navigationPath, ownersChanged, retireBatch, retireOffer, roleStages, sceneAt, stageResponsibility, watchAgents, type Data } from "./model";

const work = createTranslator({ locale: "en", messages: en.worldWork });
const trabajo = createTranslator({ locale: "es", messages: es.worldWork });

it("keeps the desk visit bound to the selected brief and out of directory lookups", () => {
  const role = { kind: "role", id: "desk" };
  const first = { ...role, clientRequest: { id: "first", version: 11 } };
  const second = { ...role, clientRequest: { id: "second", version: 9 } };
  const path = [home, first, { kind: "batch", id: "second" }];
  expect(navigationPath(path, second).at(-1)).toEqual(second);
  expect(navigationPath(path, role).at(-1)).toEqual(role);
  expect(navigationPath([home, role], second).at(-1)).toEqual(second);
});

function organization(): Data {
  const people = Array.from({ length: 500 }, (_, i) => ({ id: String(i), name: "Member " + i }));
  const circles = Array.from({ length: 10 }, (_, i) => ({
    id: "c" + i, name: "Group " + i, parentId: i ? "c0" : null, purpose: "",
  }));
  return {
    accessRevision: "test", workspace: { id: "w", name: "Team" }, viewer: { ...people[0], admin: true }, people, circles,
    roles: circles.map((c, i) => ({ id: "r" + i, circleId: c.id, name: "Role " + i, revision: "test", purpose: "", accountabilities: [],
      memberIds: people.slice(i * 50, (i + 1) * 50).map(p => p.id) })),
    actions: people.map((p, i) => ({ id: "a" + i, title: "Task " + i, circleId: "c" + Math.floor(i / 50),
      version: 1, updatedAt: new Date(0).toISOString(), due: null, status: "OPEN", assigneeId: p.id, canComplete: !i })),
    inbox: { items: [], nextBefore: null, peerId: null }, agents: [], canManageAgents: true, batches: [], flows: [],
    hasMore: false, hasMoreBatches: false, hasMoreFlows: false, canCreate: true,
  };
}

describe("agent review selection", () => {
  const question = (stepId: string) => ({
    runId: "run-" + stepId, stepId, question: "Review?", review: "Proposal", askedAt: new Date(0).toISOString(),
  });
  const agent: Data["agents"][number] = {
    id: "writer", name: "Mira", key: "proposal-drafting", circleIds: [], external: false,
    status: "WAITING_APPROVAL", ...question("new"), canAsk: true, canReply: true,
  };

  it("keeps an off-page note without displaying or targeting another draft", () => {
    const notes = new Map([["old", "Keep this only with the first review"]]);
    expect(agentPanel({ ...agent, moreReviews: true }, "old", notes)).toMatchObject({
      expired: [], displaced: true, chosen: undefined, editor: undefined, inspect: null,
    });
    expect(agentPanel({ ...agent, otherReviews: [question("old")] }, "old", notes)).toMatchObject({
      expired: [], editor: "old", inspect: "run-old",
    });
    expect(agentPanel(agent, "old", notes)).toMatchObject({ expired: ["old"], editor: "new" });
  });

  it("keeps a new request while a different revision runs and clears it on loss of permission", () => {
    const notes = new Map([["request", "New work"]]);
    const busy = { ...agent, canAsk: false, working: true };
    expect(agentPanel(busy, "request", notes)).toMatchObject({ expired: [], editor: "request", inspect: null });
    expect(agentPanel({ ...busy, working: false }, "request", notes).expired).toEqual(["request"]);
  });

  it("watches a visible question for changes on another device without polling every idle colleague", () => {
    expect(watchAgents([agent], { kind: "agent", id: agent.id })).toBe(true);
    expect(watchAgents([agent], home)).toBe(false);
    expect(watchAgents([{ ...agent, working: true }], home)).toBe(true);
  });
});

describe("shared world navigation", () => {
  it("finds a handoff recipient by name, role and its own circle in a large directory", () => {
    const data = organization();
    data.people[1].name = "Zoë Rivera #one";
    data.people[499].name = "Zoë Rivera #two";
    data.circles[0].name = "Market";
    data.circles[9].name = "Pickup";
    data.roles[0].name = data.roles[9].name = "Collection lead";
    data.roles.push({ ...data.roles[0], id: "extra", name: "Dispatcher", memberIds: ["499"] });
    const find = handoffDirectory(makeIndex(data), data.viewer.id);
    expect(find("")).toHaveLength(499);
    expect(find("")).not.toContainEqual(expect.objectContaining({ id: data.viewer.id }));
    expect(find("zoe rivera")).toHaveLength(2);
    expect(find("market Zoë lead")).toMatchObject([{ id: "1", name: "Zoë Rivera #one", detail: "Collection lead · Market" }]);
    expect(find(" Pickup   ZOE ")).toMatchObject([{ id: "499", name: "Zoë Rivera #two", detail: "Collection lead · Pickup" }]);
    expect(find("dispatcher Pickup")).toEqual([]);
    data.roles[9].memberIds = [];
    expect(handoffDirectory(makeIndex(data), data.viewer.id)("pickup zoe")).toEqual([]);
    data.roles = [];
    expect(handoffDirectory(makeIndex(data), data.viewer.id)("#two")).toMatchObject([{ id: "499", detail: "Member" }]);
  });

  it("links only a role's own and explicitly shared circle stages, prioritizing server held totals", () => {
    const data = organization();
    const role = data.roles[0];
    data.flows = [{ id: "f", title: "Factory", output: "Cartons", unit: "items", canReceive: true,
      stages: [
        { name: "Packing", circleId: role.circleId, roleId: role.id },
        { name: "Inspection", circleId: role.circleId, roleId: role.id },
        { name: "Shared intake", circleId: role.circleId },
        { name: "Other role", circleId: role.circleId, roleId: "other" },
        { name: "Other circle", circleId: "other", roleId: role.id },
        { name: "Unassigned" },
      ],
      totals: { received: 100, inProgress: 100, shipped: 0, scrap: 0,
        stages: [0, 2, 1, 4, 5, 6].map(held => ({ held, active: 0, units: 10 })) },
    }];
    expect(data.batches).toEqual([]);
    expect(roleStages(data.flows, role, "Packing")).toEqual([
      { kind: "stage", id: "f", stage: 1, name: "Factory", detail: "Inspection · 2 held", question: true },
      { kind: "stage", id: "f", stage: 2, name: "Factory", detail: "Shared intake · 1 held · Shared by Packing · any role", question: true },
      { kind: "stage", id: "f", stage: 0, name: "Factory", detail: "Packing", question: false },
    ]);
    expect(roleStages([], role, "Packing")).toEqual([]);
    expect(roleStages(data.flows, { ...role, circleId: "missing" }, "Missing")).toEqual([]);
  });

  it("addresses only the named role in the owning circle, never an inferred role on a shared stage", () => {
    const [role] = organization().roles;
    const named = { circleId: role.circleId, roleId: role.id };
    expect(stageResponsibility([role], named).role).toBe(role);
    const shared = stageResponsibility([role], { circleId: role.circleId });
    expect(shared.role).toBeUndefined();
    expect(shared.members).toEqual(new Set(role.memberIds));
    expect(stageResponsibility([role], { ...named, circleId: "other" })).toEqual({ role: undefined, members: new Set() });
    expect(stageResponsibility([role], { ...named, roleId: "former" }).members.size).toBe(0);
  });

  it("rechecks the directory only for a change of people responsible for the selected stage", () => {
    const [role, other] = organization().roles;
    const roles = [{ ...role, memberIds: ["a", "b"] }, { ...other, circleId: role.circleId, memberIds: ["b", "c"] }];
    const selected = { circleId: role.circleId, roleId: role.id };
    expect(ownersChanged(roles, undefined)).toBe(false);
    expect(ownersChanged(roles, { ...selected, memberIds: ["b", "a"] })).toBe(false);
    expect(ownersChanged(roles, { ...selected, memberIds: ["b", "c"] })).toBe(true);
    expect(ownersChanged(roles, { ...selected, memberIds: [] })).toBe(true);
    expect(ownersChanged(roles, { circleId: role.circleId, roleId: undefined, memberIds: ["a", "b", "c"] })).toBe(false);
  });

  it("finds responsibility by purpose and accountability without assigning the role's work to its holder", () => {
    const data = organization();
    data.circles[0].purpose = "Check the evidence behind reports.";
    Object.assign(data.roles[0], {
      name: "Review coordinator", memberIds: ["1"], purpose: "Guide accessible publishing",
      accountabilities: ["Vérifier le contraste", "Record exceptions"],
    });
    data.roles[1].memberIds = [];
    const index = makeIndex(data);
    expect(index.find("EVIDENCE   check")).toMatchObject([{ kind: "circle", id: "c0", detail: data.circles[0].purpose }]);
    expect(index.find("publishing guide")).toMatchObject([{ kind: "role", id: "r0" }]);
    expect(index.find("contraste verifier")).toMatchObject([{ kind: "role", id: "r0", detail: "Group 0 · Vérifier le contraste" }]);
    expect(index.find("record contraste")).toEqual([]);
    expect(index.find("exceptions evidence")).toEqual([]);
    expect(index.responsibilities.get("c0")).toMatchObject([{ name: "Review coordinator", detail: "Member 1" }]);
    expect(index.responsibilities.get("c1")?.[0].detail).toBe("No visible role holders");
    expect(index.mine.map(t => t.id)).toEqual(["a0"]);
    data.roles = [];
    expect(makeIndex(data).find("contraste")).toEqual([]);
  });

  it("distinguishes identical responsibilities across circles without guessing a recipient", () => {
    const data = organization();
    for (const role of data.roles.slice(0, 2)) {
      role.name = "Regional coordinator";
      role.accountabilities = ["Check collection windows"];
    }
    const results = makeIndex(data).find("collection windows");
    expect(results.map(row => row.detail)).toEqual(["Group 0 · Check collection windows", "Group 1 · Check collection windows"]);
    expect(keyboardMatch(results, "collection windows")).toBeUndefined();
  });

  it("opens one exact name ahead of related results but leaves ambiguous matches for the reader", () => {
    const data = organization();
    data.people[0].name = "Léa Gray";
    const results = makeIndex(data).find("lea gray");
    expect(results.length).toBeGreaterThan(1);
    expect(keyboardMatch(results, "lea gray")).toMatchObject({ kind: "person", id: "0" });
    data.people[1].name = "Lea Gray";
    expect(keyboardMatch(makeIndex(data).find("lea gray"), "lea gray")).toBeUndefined();
    expect(keyboardMatch([], "nothing")).toBeUndefined();
  });

  it("orders dated work before undated work, independent of database id", () => {
    const data = organization();
    data.actions[1].canComplete = data.actions[2].canComplete = true;
    data.actions[1].due = "2027-02-01T00:00:00.000Z";
    data.actions[2].due = "2027-01-31T00:00:00.000Z";
    expect(makeIndex(data).mine.map(t => t.id)).toEqual(["a2", "a1", "a0"]);
  });

  it("distinguishes my matching tasks without deriving a circle from the assignee", () => {
    const data = organization();
    data.actions = ["c1", "c2", null].map((circleId, i) => ({
      ...data.actions[0], id: "brief" + i, title: "Review scope", circleId,
    }));
    const index = makeIndex(data);
    expect(index.mine.map(row => row.detail)).toEqual(["Group 1", "Group 2", ""]);
    expect(index.find("scope group 2").map(row => row.id)).toEqual(["brief1"]);
    data.circles = data.circles.filter(c => c.id !== "c2");
    expect(makeIndex(data).mine[1].detail).toBe("");
  });

  it("keeps the selected room while its directory loads without displaying a false task count", () => {
    const data = organization();
    const map = { ...data, people: [], roles: [], actions: [] };
    const focus = { kind: "circle", id: "c9" };
    const initial = makeIndex(map, true);
    expect(initial.byKey.get(entryKey(focus))?.detail).toBe("Team");
    expect(locate(map, initial, focus)).toMatchObject({ kind: "room", id: "c9", entries: [] });
    const ready = makeIndex(data);
    expect(ready.byKey.get(entryKey(focus))?.detail).toBe("50 tasks");
    expect(locate(data, ready, focus)).toMatchObject({ kind: "room", id: "c9" });
  });

  it("keeps the whole directory searchable but renders only a small page of seats", () => {
    const data = organization();
    const index = makeIndex(data);
    const task = { kind: "task", id: "a499" };
    expect(index.byKey.get(entryKey(task))?.detail).toBe("Group 9 · Member 499");
    expect(index.mine.map(a => a.id)).toEqual(["a0"]);
    const room = locate(data, index, task);
    expect(room.id).toBe("c9");
    expect(room.entries.length).toBe(100);
    const scene = sceneAt(data, room, room.entries.slice(room.page * 6, room.page * 6 + 6));
    expect(scene.type === "room" && scene.seats.some(seat => seat.id === "a499")).toBe(true);
  });

  it("preserves multi-role context and maps unassigned members to Commons without inventing a manager", () => {
    const data = organization();
    data.roles[0].memberIds.push("499", "499");
    data.roles[0].memberIds.shift();
    const index = makeIndex(data);
    expect(locate(data, index, { kind: "person", id: "499" }, "c9").id).toBe("c9");
    expect(index.byCircle.get("c0")?.size).toBe(100);
    expect(locate(data, index, { kind: "person", id: "0" }).name).toBe("Commons");
    expect(locate(data, index, home).entries).toHaveLength(11);
  });

  it("shows held quantities from the whole flow even on a page with no cartons", () => {
    const data = organization();
    data.flows.push({ id: "f", title: "Intake", output: "Reports", stages: [{ name: "Review" }], unit: "items",
      canReceive: true, totals: { received: 37, inProgress: 37, shipped: 0, scrap: 0, stages: [{ active: 0, held: 1, units: 37 }] } });
    const index = makeIndex(data);
    expect(index.places[0].question).toBe(true);
    expect(locate(data, index, { kind: "flow", id: "f" }).entries[0]).toMatchObject({ question: true, detail: "37 items" });
  });
});

function freight() {
  const data = organization();
  data.circles = data.circles.slice(0, 5);
  data.flows.push({ id: "mill", title: "Workshop", output: "Desks", unit: "pieces", stages: [{ name: "Intake" }],
    canReceive: true, totals: { received: 0, inProgress: 0, shipped: 0, scrap: 0, stages: [{ active: 0, held: 0, units: 0 }] } });
  const incoming: Data["batches"][number] = {
    id: "oak", label: "White oak", version: 1, flowId: "mill", supplier: "North Mill", units: 8, received: 0, stage: 0,
    status: "incoming", reworks: 0, question: null, proposedUnits: null, scrap: 0, events: [], canAct: true,
    delivery: { direction: "inbound", destination: "Intake", departedAt: "2026-04-01T00:00:00.000Z", eta: "2026-04-01T12:00:00.000Z" },
  };
  const outgoing: typeof incoming = { ...incoming, id: "drop", label: "Desks", status: "shipped", received: 8,
    supplier: " NORTH MILL ", delivery: { ...incoming.delivery!, direction: "outbound", destination: "Hotel", carrier: "Swift" } };
  data.batches = [incoming];
  data.deliveries = [incoming, outgoing];
  return { data, incoming, outgoing };
}

describe("company map", () => {
  it("keeps a packing slip readable from dispatch through receipt, without guessing between names", () => {
    const { data, outgoing } = freight();
    const id = "73ea4e2c-738f-42e5-a595-4cc16ceb0dab";
    const code = "PCDE-0SA1-Y8W2";
    expect(lotReference(id.toUpperCase())).toBe(code);
    expect(lotReference("missing")).toBeUndefined();
    for (const invalid of ["PCDE", "PCDE-OSA1-Y8W2", "PCDE-0SA1-Y8W2!", "PCDE 0SA1 Y8W"]) {
      expect(parseLotReference(invalid)).toBeUndefined();
    }
    const twin = { ...outgoing, id: id.slice(0, -1) + "c" };
    data.deliveries = [{ ...outgoing, id }, twin];
    const active = makeIndex(data);
    expect(keyboardMatch(active.find("Desks"), "Desks")).toBeUndefined();
    for (const query of [code, "pcde0sa1y8w2", "PCDE 0SA1 Y8W2"]) {
      expect(parseLotReference(query)).toEqual({ code, value: 806617150480393090n });
      expect(active.find(query)).toMatchObject([{ kind: "delivery", id, lotRef: code }]);
    }
    data.deliveries = [twin];
    data.batches = [{ ...outgoing, id, delivery: { ...outgoing.delivery!, arrivedAt: outgoing.delivery!.eta } }];
    expect(makeIndex(data).find(code)).toMatchObject([{ kind: "batch", id, lotRef: code }]);
    data.people[1].name = code;
    expect(keyboardMatch(makeIndex(data).find(code), code)).toBeUndefined();
    data.people[1].name = "Inspector";
    data.flows[0].finish = "complete";
    expect(makeIndex(data).find(code)).toEqual([]);
  });

  it("confirms a lost reply only for the matching movement and distinguishes a later change", () => {
    const { outgoing } = freight();
    const check = { id: outgoing.id, version: 3, requestId: "move", success: "Batch shipped" };
    const shipped = { ...outgoing, version: 4, confirmedVersion: 4 };
    const t = createTranslator({ locale: "en", messages: en.world });
    const spanish = createTranslator({ locale: "es", messages: es.world });
    expect(batchOutcome(check, shipped, t)).toEqual({ text: "Batch shipped" });
    expect(batchOutcome(check, { ...shipped, version: 5 }, t).text).toContain("since changed");
    for (const other of [null, { ...shipped, id: "another" }, { ...shipped, confirmedVersion: 3 },
      { ...shipped, confirmedVersion: undefined }, { ...shipped, version: 3 }]) {
      expect(batchOutcome(check, other, t)).toMatchObject({ error: true });
    }
    const review = { ...check, success: "Decisión registrada" };
    expect(batchOutcome(review, shipped, spanish)).toEqual({ text: review.success });
    expect(batchOutcome(review, { ...shipped, version: 5 }, spanish).text).toContain("cambió después");
    for (const other of [null, { ...shipped, confirmedVersion: undefined }, { ...shipped, version: 3 }]) {
      expect(batchOutcome(review, other, spanish)).toMatchObject({ error: true, text: expect.stringMatching(/lote/) });
    }
  });

  it("distinguishes simultaneous loads by source, quantity and carrier on the customer route", () => {
    const { data, outgoing } = freight();
    const other = { ...outgoing, id: "other", supplier: "East Mill", delivery: { ...outgoing.delivery!, carrier: "Rail" } };
    data.deliveries = [outgoing, other];
    const index = makeIndex(data);
    const loads = index.company.journeys.filter(j => j.to.kind === "customer");
    expect(loads.map(j => j.entry.detail)).toEqual([
      expect.stringContaining("8 pieces · NORTH MILL · Swift"),
      expect.stringContaining("8 pieces · East Mill · Rail"),
    ]);
    expect(index.find("hotel east rail")).toMatchObject([{ id: "other", kind: "delivery" }]);
  });

  it("keeps like-named lots distinct by destination and carrier when a journey becomes a receipt", () => {
    const { data, outgoing } = freight();
    const delivered = { ...outgoing, delivery: { ...outgoing.delivery!, arrivedAt: outgoing.delivery!.eta } };
    const other = { ...delivered, id: "other", delivery: { ...delivered.delivery, destination: "Library", carrier: "Light Rail" } };
    const held = { ...outgoing, id: "held", status: "held" as const, delivery: undefined, question: "Inspect" };
    data.batches = [outgoing, other, held];
    data.deliveries = [outgoing];
    data.selectedBatch = outgoing;
    const active = makeIndex(data);
    expect(active.find("desks hotel")).toMatchObject([{ id: "drop", kind: "delivery" }]);
    expect(outboundSummary(outgoing)).toBe("On the way to Hotel · Swift");
    data.deliveries = [];
    data.batches = [other, held];
    data.selectedBatch = delivered;
    const history = makeIndex(data);
    expect(history.find("desks hotel")).toMatchObject([{ id: "drop", kind: "batch" }]);
    expect(history.find("swift desks")[0].detail).toContain("Delivered to Hotel · Swift");
    expect(history.find("desks light rail")).toMatchObject([{ id: "other" }]);
    expect(history.find("desks library swift")).toEqual([]);
    expect(history.find("desks held")).toMatchObject([{ id: "held", question: true }]);
    expect(history.company.journeys).toEqual([]);
    data.batches.push(delivered);
    const entries = makeIndex(data).find("Desks").filter(e => e.kind === "batch");
    expect(entries).toHaveLength(3);
    expect(keyboardMatch(entries, "Desks")).toBeUndefined();
    expect(makeIndex(retireBatch(data, "drop")).find("desks hotel")).toEqual([]);
  });

  it("finds a shipment without tracking even when an inbound leg remains on the record", () => {
    const { data, incoming, outgoing } = freight();
    data.deliveries = [];
    data.batches = [{ ...outgoing, delivery: { ...incoming.delivery!, arrivedAt: incoming.delivery!.eta } }];
    const index = makeIndex(data);
    expect(index.find("desks without tracking")).toMatchObject([{ id: "drop", kind: "batch" }]);
    expect(index.company.journeys).toEqual([]);
    expect(index.find("desks delivered")).toEqual([]);
  });

  it("never labels an inbound receipt, untracked shipment or held stock as a customer delivery", () => {
    const { incoming, outgoing } = freight();
    expect(outboundSummary({ ...incoming, delivery: { ...incoming.delivery!, arrivedAt: incoming.delivery!.eta } })).toBeUndefined();
    expect(outboundSummary({ ...outgoing, delivery: undefined })).toBeUndefined();
    expect(outboundSummary({ ...outgoing, status: "held", delivery: undefined })).toBeUndefined();
    expect(outboundSummary({ ...outgoing, delivery: { ...outgoing.delivery!, carrier: undefined,
      arrivedAt: outgoing.delivery!.eta } })).toBe("Delivered to Hotel");
  });

  it("withdraws a superseded load from the map, selection and search until a fresh read", () => {
    const { data, incoming, outgoing } = freight();
    data.selectedBatch = incoming;
    const pending = retireBatch(data, incoming.id);
    expect(pending.selectedBatch).toBeNull();
    expect(pending.batches).toEqual([]);
    expect(pending.deliveries).toEqual([outgoing]);
    const index = makeIndex(pending);
    expect(index.company.records.has(incoming.id)).toBe(false);
    expect(index.find(incoming.label)).toEqual([]);
    expect(index.company.records.get(outgoing.id)).toBe(outgoing);
    expect(retireBatch(data, outgoing.id).selectedBatch).toBe(incoming);
  });

  it("collapses the same supplier, makes both endpoints searchable and traces an off-page shipment", () => {
    const { data, outgoing } = freight();
    const index = makeIndex(data);
    const { scene, entries } = companyView(index.company, { kind: "delivery", id: outgoing.id });
    expect(index.company.endpoints).toHaveLength(2);
    expect(index.company.partners.get("supplier/north mill")?.loads).toHaveLength(2);
    expect(index.search.filter(e => e.kind === "delivery")).toHaveLength(2);
    expect(index.search.filter(e => e.name === "White oak")).toHaveLength(1);
    expect(index.search.find(e => e.detail.includes("Swift"))?.id).toBe(outgoing.id);
    expect(locate(data, index, home).entries.map(e => e.name)).toContain("Hotel");
    const trip = scene.trips.find(t => t.selected)!;
    expect(entries[trip.index].id).toBe(outgoing.id);
    expect(scene.sites.find(s => s.kind === "factory")).toMatchObject(trip.from);
    expect(scene.sites.find(s => s.kind === "customer")).toMatchObject(trip.to);
    const location = locate(data, index, { kind: "batch", id: outgoing.id });
    expect(location.name).toBe("Workshop");
    expect(lotsAt(data, location)).toEqual([]);
  });

  it("keeps all sites and loads reachable, prioritizes the selection, and replaces traffic in place", () => {
    const { data, outgoing } = freight();
    data.circles = organization().circles;
    data.deliveries = Array.from({ length: 40 }, (_, i) => ({
      ...outgoing, id: "load" + i, supplier: "Warehouse " + i, delivery: { ...outgoing.delivery!, destination: "Store " + i },
    }));
    const index = makeIndex(data);
    const { scene, entries } = companyView(index.company, { kind: "delivery", id: "load37" });
    expect(scene.sites).toHaveLength(10);
    expect(new Set(scene.sites.map(s => s.x + "," + s.z)).size).toBe(10);
    expect(scene.trips).toHaveLength(5);
    expect(index.company.deliveries).toHaveLength(41);
    expect(entries[scene.trips[0].index]).toMatchObject({ kind: "delivery", id: "load37" });
    const members = index.company.plots.flatMap(p => index.company.districts.get(p.entry.id)?.members ?? [p.entry]);
    expect(new Set(members.map(entryKey))).toEqual(new Set([...index.places, ...index.company.endpoints].map(entryKey)));
    const map = createCompanyMap(scene);
    map.setTrips(scene.trips);
    expect(map.anchors).toHaveLength(entries.length);
    expect(map.anchors.every(anchor => Number.isFinite(anchor.length()))).toBe(true);
    const parcel = map.group.children[1];
    map.setTrips([]);
    expect(map.group.children[1]).toBe(parcel);
    expect(map.anchors).toHaveLength(scene.sites.length);
    map.dispose();
    expect(map.group.children).toHaveLength(0);
  });

  it("clamps the illustrated position and leaves even overdue loads open until confirmed", () => {
    const { data, incoming, outgoing } = freight();
    const trip = companyView(makeIndex(data).company, home).scene.trips.find(t => t.inbound)!;
    const noon = Date.parse(incoming.delivery!.eta);
    expect(deliveryProgress(incoming, 0)).toBe(0);
    expect(truckAt(trip, noon - 6 * 3600000).fraction).toBe(0.5);
    expect(deliveryProgress(incoming, noon + 3600000)).toBe(1);
    data.deliveries = [];
    data.batches = [];
    data.selectedBatch = { ...outgoing, delivery: { ...outgoing.delivery!, arrivedAt: outgoing.delivery!.eta } };
    const { company } = makeIndex(data);
    expect(company.deliveries).toEqual([]);
    expect(company.partners.get("customer/hotel")?.loads[0].id).toBe(outgoing.id);
  });

  it("keeps the lot during a role lookup and recipient change, but clears it for personal chat", () => {
    const { data, incoming } = freight();
    const { company } = makeIndex(data);
    const viaRole = { circleId: "packing", roleId: "inspector" };
    const lot = selectedLoad(company, { kind: "role", id: viaRole.roleId }, incoming.id);
    const first = selectedLoad(company, { kind: "person", id: "early", viaRole }, lot);
    expect(selectedLoad(company, { kind: "person", id: "late", viaRole }, first)).toBe(incoming.id);
    expect(selectedLoad(company, { kind: "person", id: "late" }, first)).toBeUndefined();
  });

  it("keeps the selected site and active lot available outside the history page without duplicate parcels", () => {
    const { data, outgoing, incoming } = freight();
    data.batches = [];
    data.deliveries = [];
    data.selectedBatch = { ...outgoing, delivery: { ...outgoing.delivery!, arrivedAt: outgoing.delivery!.eta } };
    const { company } = makeIndex(data);
    expect(selectedLoad(company, { kind: "customer", id: "hotel" }, outgoing.id)).toBe(outgoing.id);
    expect(selectedLoad(company, { kind: "supplier", id: "north mill" })).toBe(outgoing.id);
    expect(selectedLoad(company, home, outgoing.id)).toBeUndefined();
    data.selectedBatch = { ...incoming, status: "active", received: 8, delivery: undefined };
    const place = locate(data, makeIndex(data), { kind: "batch", id: incoming.id });
    expect(lotsAt(data, place).map(l => l.id)).toEqual([incoming.id]);
    data.batches = [data.selectedBatch];
    expect(lotsAt(data, place).map(l => l.id)).toEqual([incoming.id]);
  });

  it("opens the exact review desk for a late service stage without placing parcels in a factory", () => {
    const { data, incoming } = freight();
    const flow = data.flows[0];
    flow.finish = "complete";
    flow.stages = Array.from({ length: 8 }, (_, i) => ({ name: "Desk " + i, kind: "assembly" }));
    flow.totals.stages = flow.stages.map((_, i) => ({ active: 0, held: i === 7 ? 1 : 0, units: i === 7 ? 8 : 0 }));
    data.deliveries = [];
    data.batches = [{ ...incoming, status: "held", stage: 7, received: 8, delivery: undefined, question: "Revise?" }];
    const place = locate(data, makeIndex(data), { kind: "batch", id: incoming.id });
    expect(place).toMatchObject({ kind: "studio", page: 1 });
    expect(lotsAt(data, place)).toEqual([]);
    expect(place.entries[7]).toMatchObject({ question: true, detail: "1 request" });
    expect(sceneAt(data, place, place.entries.slice(6))).toMatchObject({ type: "room", seats: [
      { id: "stage/mill/6", name: "Desk 6", kind: "task", active: false },
      { id: "stage/mill/7", name: "Desk 7", kind: "task", active: true },
    ] });
  });

  it("does not turn the sources of a service workflow into freight or supplier sites", () => {
    const { data, incoming } = freight();
    data.flows[0].finish = "complete";
    data.deliveries = [];
    data.batches = [{ ...incoming, status: "active", received: 8, delivery: undefined }];
    const { company } = makeIndex(data);
    expect(company.endpoints).toEqual([]);
    expect(company.plots[0].site.kind).toBe("service");
  });
});

describe("handoff revalidation", () => {
  const open = { id: "offer", actionId: "report", actionStatus: "OPEN", actionDue: null, actionUpdatedAt: "v1" } as const;
  const reply = { ...open, id: "reply" };
  const hidden = { id: open.id, actionId: null, actionStatus: null, actionUpdatedAt: null };

  it("uses a single assignment only for the confirmed transfer and falls back for later or unrelated changes", () => {
    const task = organization().actions[1];
    const expected = { offerId: "offer", receiptId: "reply", task };
    const assigned = { ...task, version: task.version + 1, updatedAt: "v2", assigneeId: "0", canComplete: true };
    const receipt = { ...reply, actionId: task.id, actionUpdatedAt: assigned.updatedAt, senderId: "0", recipientId: "1",
      actionTitle: task.title, kind: "ACCEPT", body: "", status: null, createdAt: "v2", offerId: "offer" } as const;
    const changed = new Set([task.id]);
    expect(acceptedTask(expected, "0", [receipt], changed, assigned)).toEqual(assigned);
    expect(acceptedTask(expected, "0", [], changed, assigned)).toBeUndefined();
    expect(acceptedTask(expected, "0", [{ ...receipt, offerId: "other" }], changed, assigned)).toBeUndefined();
    expect(acceptedTask(expected, "0", [receipt], changed, { ...assigned, version: assigned.version + 1 })).toBeUndefined();
    expect(acceptedTask(expected, "0", [receipt], changed, { ...assigned, assigneeId: "2" })).toBeUndefined();
    expect(acceptedTask(expected, "0", [receipt], new Set([task.id, "other"]), assigned)).toBeUndefined();
  });

  it("keeps two decisions from the same colleague distinct through selection and acceptance", () => {
    const data = organization();
    const first = { ...open, senderId: "1", recipientId: "0", actionTitle: "Pickup", kind: "OFFER",
      body: "East gate", status: "pending", createdAt: "v1", offerId: null } as const;
    const second = { ...first, id: "bike", actionId: "delivery", actionTitle: "Cargo bike" };
    const outgoing = { ...first, id: "out", senderId: "0", recipientId: "2" };
    data.inbox.items = [first, second, outgoing];
    const entries = incomingHandoffs(data, makeIndex(data), "en", work);
    expect(entries.map(entryKey)).toEqual(["handoff/offer/", "handoff/bike/"]);
    expect(conversationItems(data, "1", first.id)).toEqual({ selected: first, pending: [second], regular: [] });
    expect(conversationItems(data, "2", first.id).selected).toBeUndefined();
    const accepted = { ...outgoing, recipientId: "1", id: "answer", kind: "ACCEPT", status: null, offerId: first.id } as const;
    data.inbox.items = [second, accepted];
    expect(conversationItems(data, "1", first.id)).toEqual({ selected: accepted, pending: [second], regular: [] });
    const receipt = { ...accepted, body: "", acceptedNote: { body: first.body, createdAt: first.createdAt } };
    data.inbox.items = [receipt, { ...first, status: "accepted" }, second];
    expect(conversationItems(data, "1", first.id)).toEqual({ selected: receipt, pending: [second], regular: [] });
    expect(conversationItems(data, "1").regular).toEqual([receipt]);
    data.inbox.items = [second];
    expect(conversationItems(data, "1", first.id).selected).toBeUndefined();
  });

  it("identifies the day before the title and keeps it on pending offers outside the directory", () => {
    const data = organization();
    const pickup = { kind: "task", id: "task", name: "Pickup", detail: "Routes" };
    const due = ["2026-12-31T23:45:00.000Z", "2027-01-01T00:00:00.000Z"];
    const choices = handoffChoices([...due.map((date, i) => ({ ...pickup, id: String(i), due: date })),
      pickup, { ...pickup, id: "other", detail: "" }], "en", work("taskDue"), v => work("choice", v));
    expect([...choices.values()]).toEqual([
      "Due Dec 31, 2026 · Routes · Pickup", "Due Jan 1, 2027 · Routes · Pickup",
      "Routes · Pickup", "Pickup",
    ]);
    data.inbox.items = due.map((actionDue, i) => ({
      ...open, id: "offer" + i, actionId: "missing" + i, actionDue, kind: "OFFER", actionTitle: pickup.name,
      senderId: "1", recipientId: "0", body: "", status: "pending", offerId: null, createdAt: "2026-12-23T21:15:00Z",
    }));
    expect(incomingHandoffs(data, makeIndex(data), "en", work).map(row => row.due)).toEqual(due);
    const index = makeIndex(data);
    const pending = { ...data.inbox.items[1], actionVersion: 4 };
    expect(handoffPreview(pending, index)).toEqual({ id: "missing1", version: 4, updatedAt: open.actionUpdatedAt });
    expect(handoffPreview({ ...pending, status: "stale" }, index)).toBeUndefined();
    expect(handoffPreview(undefined, index)).toBeUndefined();
  });

  it("distinguishes matching task choices in Spanish without disclosing ids or shifting a UTC deadline", () => {
    const task = { kind: "task", name: "Recogida", detail: "Ruta", due: "2027-01-01T00:00:00Z" };
    const tasks = [{ ...task, id: "south" }, { ...task, id: "north" }, { ...task, id: "third", detail: "Otra" }];
    const choices = handoffChoices(tasks, "es", trabajo("taskDue"), v => trabajo("choice", v));
    expect(choices.get("south")).toMatch(/^1 de 2 · Vence 1 ene 2027 · Ruta · Recogida$/);
    expect(choices.get("north")).toBe("2 de 2 · Vence 1 ene 2027 · Ruta · Recogida");
    expect(choices.get("third")).toBe("Vence 1 ene 2027 · Otra · Recogida");
  });

  it("distinguishes identical titles, including two empty notes sent in the same minute", () => {
    const data = organization();
    const pickup = { ...open, kind: "OFFER", senderId: "1", recipientId: "0", actionTitle: "Pickup",
      status: "pending", createdAt: "2026-12-23T21:15:00Z", offerId: null } as const;
    data.inbox.items = ["East gate", "West gate", "", ""].map((body, i) => ({
      ...pickup, body, id: "offer" + i, actionId: "task" + i,
    }));
    const details = incomingHandoffs(data, makeIndex(data), "en", work).map(e => e.detail);
    expect(details[0]).toContain("East gate");
    expect(details[1]).toContain("West gate");
    expect(new Set(details).size).toBe(4);
    const entries = incomingHandoffs(data, makeIndex(data), "es", trabajo);
    expect(entries[0].detail).toContain("Oferta 1");
    expect(entries[0].detail).toContain("21:15 UTC · East gate");
    expect(entries.map(e => e.id)).toEqual(data.inbox.items.map(item => item.id));
  });

  it("rechecks a vanished pin only on the same latest inbox page", () => {
    const pin = { ...open, status: "pending" } as const;
    expect(changedHandoffs([pin], [], true)).toEqual(new Set(["report"]));
    expect(changedHandoffs([pin], [], false)).toEqual(new Set());
    expect(changedHandoffs([{ ...pin, status: "accepted" }], [], true)).toEqual(new Set());
    expect(changedHandoffs([pin], [pin], true)).toEqual(new Set());
  });

  it("retires only the resolved offer and drops an uncertain assignment until the directory returns", () => {
    const data = organization();
    const pending = {
      ...open, actionId: "a0", actionTitle: "Task 0", senderId: "0", recipientId: "1",
      kind: "OFFER", status: "pending", createdAt: "v1", body: "First", offerId: null,
    } as const;
    const other = { ...pending, id: "second", actionId: "a1", actionTitle: "Task 1" };
    data.inbox.items = [pending, other];
    const closed = retireOffer(data, pending.id, "assignment");
    expect(closed.inbox.items).toEqual([other]);
    expect(closed.actions).toEqual(data.actions.slice(1));
    expect(makeIndex(closed).mine).toHaveLength(0);
    expect(retireOffer(closed, pending.id, "assignment")).toBe(closed);
    const withdrawn = retireOffer(data, pending.id, "offer");
    expect(withdrawn.inbox.items).toEqual([other]);
    expect(withdrawn.actions).toBe(data.actions);
    expect(data.inbox.items).toHaveLength(2);
    const separate = { ...pending, id: "third", recipientId: "2", actionId: "a2" };
    data.inbox.items.push(separate);
    const prior = { ...pending, id: "previous", status: "declined" as const };
    data.inbox.items.push(prior);
    const hiddenTask = retireOffer(data, pending.id, "task");
    expect(hiddenTask.inbox.items).toEqual([other, separate]);
    expect(hiddenTask.actions).toEqual(data.actions.slice(1));
    const removed = forgetConversation(data, "1");
    expect(removed.inbox).toEqual({ items: [separate], peerId: null, nextBefore: null });
  });

  it("distinguishes task changes from paging and message order", () => {
    expect(changedHandoffs([open, reply], [reply, open])).toEqual(new Set());
    expect(changedHandoffs([open], [{ ...reply, actionUpdatedAt: "v2" }])).toEqual(new Set());
    expect(changedHandoffs([open], [{ ...open, actionUpdatedAt: "v2" }])).toEqual(new Set(["report"]));
  });

  it("invalidates both sides once on completion, reopening and loss or restoration of access", () => {
    const done = { ...open, actionStatus: "COMPLETED" } as const;
    expect(changedHandoffs([open, reply], [done, { ...done, id: reply.id }])).toEqual(new Set(["report"]));
    expect(changedHandoffs([done], [open])).toEqual(new Set(["report"]));
    expect(changedHandoffs([open], [hidden])).toEqual(new Set(["report"]));
    expect(changedHandoffs([hidden], [open])).toEqual(new Set(["report"]));
  });
});
