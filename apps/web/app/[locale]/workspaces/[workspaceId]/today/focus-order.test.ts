import { afterEach, describe, expect, it, vi } from "vitest";
import { loadQueue, orderTasks, placeTask, selectTask, type FocusItem, type FocusQueue, type Placement } from "./focus-order";

const now = "2026-12-14T10:30:00.000Z";
const card = (id: string, placement: Placement = "NORMAL", remindAt: string | null = null): FocusItem =>
  ({ id, placement, remindAt, title: id, due: null, version: 1, updatedAt: now, status: "OPEN" });
const queue = (items: FocusItem[]): FocusQueue => ({ now, items, canOrganize: true });

describe("Focus order", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("opens only the linked assignment, then follows the normal queue after a skip", () => {
    const tasks = queue([card("first"), card("linked"), card("parked", "BACKLOG")]);
    const skipped = new Map<string, string>();
    expect(selectTask(tasks, skipped, "parked").item?.placement).toBe("BACKLOG");
    expect(selectTask(tasks, skipped, "linked").item?.id).toBe("linked");
    skipped.set("linked", now);
    const { order, item } = selectTask(tasks, skipped);
    expect(item?.id).toBe("first");
    expect(order.groups.SKIPPED.map(row => row.id)).toEqual(["linked"]);
  });

  it("rechecks a revised assignment by id and stops if it leaves the queue", () => {
    const tasks = queue([card("first"), card("selected")]);
    const skipped = new Map<string, string>();
    expect(() => selectTask(tasks, skipped, "selected", "older")).toThrow("stale");
    expect(selectTask(tasks, skipped, "selected").item).toBe(tasks.items[1]);
    tasks.items.pop();
    expect(() => selectTask(tasks, skipped, "selected", now)).toThrow("removed");
    expect(() => selectTask(tasks, skipped, "selected")).toThrow("removed");
  });

  it.each([401, 403, 404, 503])("distinguishes an access denial from an interrupted queue read (%i)", async status => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));
    await expect(loadQueue("work", new AbortController().signal)).rejects.toThrow(status === 503 ? "unknown" : "unavailable");
  });

  it.each([401, 403, 404])("withdraws the card on a %i placement response", async status => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));
    await expect(placeTask("work", card("first"), "PRIORITY")).rejects.toThrow("unavailable");
  });

  it("requires a matching receipt before confirming a personal move", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ actionId: "other", placement: "BACKLOG" })));
    await expect(placeTask("work", card("first"), "BACKLOG")).rejects.toThrow("unknown");
  });

  it("brings reminders back at the exact deadline without disturbing due-date order in each group", () => {
    const inventory = queue([card("due"), card("p1", "PRIORITY"), card("park", "BACKLOG"),
      card("later", "REMIND", "2026-12-14T10:30:00.001Z"), card("last"), card("p2", "PRIORITY"),
      card("back", "REMIND", now)]);
    const { active, groups } = orderTasks(inventory, new Map());
    expect(active.map(item => item.id)).toEqual(["back", "p1", "p2", "due", "last"]);
    expect(groups.BACKLOG[0].id).toBe("park");
    expect(groups.REMIND[0].id).toBe("later");
    expect(inventory.items[0].id).toBe("due");
  });

  it("makes a finite pass, releases changed tasks, and keeps deferred cards retrievable", () => {
    const items = Array.from({ length: 120 }, (_, i) => card(String(i)));
    const skipped = new Map(items.map(item => [item.id, now]));
    expect(orderTasks(queue(items), skipped).active).toHaveLength(0);
    items[3].updatedAt = "2026-12-14T10:30:01.000Z";
    items[7].placement = "BACKLOG";
    const order = orderTasks(queue(items), skipped);
    expect(order.active.map(item => item.id)).toEqual(["3"]);
    expect(order.groups.BACKLOG.map(item => item.id)).toEqual(["7"]);
    expect(order.groups.SKIPPED).toHaveLength(118);
  });
});
