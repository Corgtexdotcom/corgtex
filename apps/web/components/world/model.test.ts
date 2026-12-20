import { describe, expect, it } from "vitest";
import { entryKey, home, locate, makeIndex, sceneAt, type Data } from "./model";

function organization(): Data {
  const people = Array.from({ length: 500 }, (_, i) => ({ id: String(i), name: "Member " + i }));
  const circles = Array.from({ length: 10 }, (_, i) => ({
    id: "c" + i, name: "Group " + i, parentId: i ? "c0" : null, purpose: "",
  }));
  return {
    workspace: { id: "w", name: "Team" }, viewer: { ...people[0], admin: true }, people, circles,
    roles: circles.map((c, i) => ({ id: "r" + i, circleId: c.id, name: "Role " + i,
      memberIds: people.slice(i * 50, (i + 1) * 50).map(p => p.id) })),
    actions: people.map((p, i) => ({ id: "a" + i, title: "Task " + i, circleId: "c" + Math.floor(i / 50),
      version: 1, updatedAt: new Date(0).toISOString(), due: null, status: "OPEN", assigneeId: p.id, canComplete: !i })),
    inbox: { items: [], nextBefore: null, peerId: null }, agents: [], canManageAgents: true, batches: [], flows: [],
    hasMore: false, hasMoreBatches: false, hasMoreFlows: false, canCreate: true,
  };
}

describe("shared world navigation", () => {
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
    expect(index.byKey.get(entryKey(task))?.detail).toBe("Member 499");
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
