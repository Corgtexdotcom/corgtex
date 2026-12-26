import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { batchState, flowDefinition, isWorldBatchClosed, nextWorldBatch, worldOperationCommand } from "./world-flow";

const flow = {
  unit: "hinges", output: "Checked hinges",
  stages: [{ name: "Receipt" }, { name: "Inspection", minYield: 95 }, { name: "Dispatch" }],
};
const ref = { requestId: randomUUID(), batchId: randomUUID(), version: 1 };
const receive = {
  kind: "receive" as const, requestId: randomUUID(), flowId: randomUUID(),
  label: "H1", supplier: "Forge", units: 120,
};
const advance = (units: number) => ({ kind: "advance" as const, ...ref, units });
const resolve = (decision: "release" | "rework" | "reject") =>
  ({ kind: "resolve" as const, ...ref, decision, note: "Reviewed the sample." });
const hold = { kind: "hold" as const, ...ref, question: "Can the sample be verified?" };

describe("production records", () => {
  it("validates units, ownership, route bounds and input structure at the command boundary", () => {
    const create = { ...flow, kind: "createFlow", title: "Standard", requestId: randomUUID() };
    expect(worldOperationCommand.parse(create)).toEqual(create);
    for (const change of [
      { stages: [] }, { stages: Array(9).fill({ name: "Assembly" }) },
      { stages: [{ name: "Assembly", roleId: "alone" }] }, { title: " " },
      ...[-1, 100.01, 0.001].map(minYield => ({ stages: [{ name: "Review", minYield }] })),
    ]) expect(worldOperationCommand.safeParse({ ...create, ...change }).success).toBe(false);
    for (const units of [-2, 0, 1.1, 1e9 + 1, Infinity, NaN]) {
      expect(worldOperationCommand.safeParse({ ...receive, units }).success).toBe(false);
      expect(worldOperationCommand.safeParse(advance(units)).success).toBe(false);
      expect(() => nextWorldBatch(flow, null, { ...receive, units })).toThrow(/positive/);
    }
    for (const cmd of [
      { ...receive, workspaceId: "injected" }, { ...advance(1), stage: 2 }, { ...hold, question: " " },
      { ...resolve("release"), note: "" }, { ...hold, question: "invalid\0" }, { ...advance(4), version: 0 },
    ]) expect(worldOperationCommand.safeParse(cmd).success).toBe(false);
  });

  const received = nextWorldBatch(flow, null, receive).state;
  const inspection = nextWorldBatch(flow, received, advance(100)).state;
  const held = nextWorldBatch(flow, inspection, advance(94)).state;

  it("holds below tolerance without booking scrap, and requires an explicit decision", () => {
    expect(held).toMatchObject({ stage: 1, status: "held", units: 100, proposedUnits: 94, scrap: 20 });
    expect(held.question).toContain("Inspection reported 94 of 100 hinges, below the 95% minimum");
    expect(() => nextWorldBatch(flow, held, advance(100))).toThrow(/Resolve/);
    expect(() => nextWorldBatch(flow, held, hold)).toThrow(/Resolve/);
    expect(() => nextWorldBatch(flow, inspection, resolve("release"))).toThrow(/held/);
    expect(() => nextWorldBatch(flow, inspection, advance(101))).toThrow(/positive/);
    const accepted = nextWorldBatch(flow, held, resolve("release"));
    expect(accepted.state).toMatchObject({
      stage: 2, units: 94, scrap: 26, status: "active", proposedUnits: null, question: null,
    });
    expect(accepted.summary).toContain("Exception approved. Reviewed the sample.");
    const shipped = nextWorldBatch(flow, accepted.state, advance(94));
    expect(shipped.state.status).toBe("shipped");
    expect(shipped.summary).toContain("Shipped 94 hinges of Checked hinges.");
    expect(() => nextWorldBatch(flow, shipped.state, advance(94))).toThrow(/closed/);
  });

  it("reworks only remaining material and rejects without counting earlier losses twice", () => {
    const rework = nextWorldBatch(flow, held, resolve("rework")).state;
    expect(rework).toMatchObject({ stage: 0, reworks: 1, units: 100, scrap: 20, proposedUnits: null, question: null });
    const manual = nextWorldBatch(flow, rework, hold).state;
    expect(nextWorldBatch(flow, manual, resolve("release")).state).toEqual(rework);
    expect(nextWorldBatch(flow, manual, resolve("rework")).state).toMatchObject({ stage: 0, reworks: 2 });
    const rejected = nextWorldBatch(flow, held, resolve("reject")).state;
    expect(rejected).toMatchObject({ status: "rejected", units: 0, scrap: 120 });
    expect(() => nextWorldBatch(flow, rejected, hold)).toThrow(/closed/);
    expect(batchState.safeParse({ ...rejected, scrap: 100 }).success).toBe(false);
  });

  it("accepts a note only on an actual service handoff", () => {
    const service = { ...flow, finish: "complete" as const };
    const move = { ...advance(95), note: "Please verify the credit." };
    const next = nextWorldBatch(service, inspection, move);
    expect(next.summary).toContain(move.note);
    expect(() => nextWorldBatch(service, next.state, move)).toThrow(/handoff/);
    expect(() => nextWorldBatch(flow, inspection, move)).toThrow(/handoff/);
    expect(() => nextWorldBatch(service, inspection, { ...move, units: 94 })).toThrow(/handoff/);
    for (const note of [" ", "x".repeat(401)]) {
      expect(worldOperationCommand.safeParse({ ...move, note }).success).toBe(false);
    }
  });

  it("checks the exact yield of the current step, even at decimal boundaries", () => {
    expect(nextWorldBatch(flow, inspection, advance(95)).state.stage).toBe(2);
    const exact = flowDefinition.parse({ ...flow, stages: [{ name: "Review", minYield: 67.79 }] });
    const input = nextWorldBatch(exact, null, { ...receive, units: 10_000 }).state;
    expect(nextWorldBatch(exact, input, advance(6779)).state.status).toBe("shipped");
    const blocked = nextWorldBatch(exact, input, advance(6778)).state;
    expect(blocked.status).toBe("held");
    expect(nextWorldBatch(exact, blocked, resolve("release")).state.status).toBe("shipped");
  });

  it("preserves the total across varied service routes and repeated holds", () => {
    for (let length = 1; length <= 8; length++) {
      const route = {
        unit: "cases", output: "Answered cases", finish: "complete" as const,
        stages: Array.from({ length }, (_, i) => ({ name: `Team ${i}`, minYield: 100 })),
      };
      let state = nextWorldBatch(route, null, { ...receive, units: 1_000_000_000 }).state;
      for (let i = 0; i < length; i++) {
        const quantity = state.units - i - 1;
        const waiting = nextWorldBatch(route, state, advance(quantity)).state;
        expect(batchState.parse(waiting)).toMatchObject({ stage: i, proposedUnits: quantity, status: "held" });
        const released = nextWorldBatch(route, waiting, resolve("release"));
        state = released.state;
        if (i === length - 1) expect(released.summary).toContain(`Completed ${quantity} cases.`);
        expect(batchState.parse(state).units + state.scrap).toBe(1_000_000_000);
      }
      expect(state.status).toBe("shipped");
      expect(state.scrap).toBe(length * (length + 1) / 2);
    }
  });
});

describe("tracked deliveries", () => {
  const sent = new Date("2031-05-07T10:00:00.000Z");
  const eta = "2031-05-07T11:00:00.000Z";
  const delayed = new Date("2031-05-07T11:30:00.000Z");
  const inbound = { ...receive, kind: "expect" as const, carrier: "City Freight", eta };
  const arrive = { ...ref, kind: "arrive" as const };
  const reschedule = { ...ref, kind: "reschedule" as const, eta: "2031-05-07T12:00:00.000Z" };
  const delivery = { destination: "River Market", eta };
  const route = { ...flow, stages: [{ name: "Dispatch", minYield: 95 }] };

  it("accepts only user-entered routing details, and requires valid future estimates", () => {
    for (const command of [
      { ...inbound, departedAt: eta }, { ...inbound, eta: "later" }, { ...inbound, eta: "2031-05-07T11:00" },
      { ...inbound, carrier: " " }, { ...arrive, arrivedAt: eta }, { ...reschedule, units: 55 },
      { ...advance(100), delivery: { ...delivery, destination: " " } },
      { ...advance(100), delivery: { ...delivery, direction: "inbound" } },
    ]) expect(worldOperationCommand.safeParse(command).success).toBe(false);
    expect(() => nextWorldBatch(flow, null, inbound, delayed)).toThrow(/future/);
    const start = nextWorldBatch(flow, null, receive, sent).state;
    expect(() => nextWorldBatch(flow, start, { ...advance(120), delivery }, sent)).toThrow(/final/);
    expect(() => nextWorldBatch(route, start, { ...advance(120), delivery }, delayed)).toThrow(/future/);
    const service = { ...route, finish: "complete" as const };
    expect(() => nextWorldBatch(service, null, inbound, sent)).toThrow(/physical/);
    expect(() => nextWorldBatch(service, start, { ...advance(120), delivery }, sent)).toThrow(/final/);
  });

  it("only splits an inbound delivery for a positive whole quantity below the remaining amount", () => {
    const due = nextWorldBatch(flow, null, inbound, sent).state;
    for (const units of [0, -1, 1.5, NaN, Infinity, 1e9 + 1]) {
      expect(worldOperationCommand.safeParse({ ...arrive, units }).success).toBe(false);
    }
    for (const units of [0, -1, 1.5, due.units, due.units + 1]) {
      expect(() => nextWorldBatch(flow, due, { ...arrive, units }, delayed)).toThrow(/partial receipt/i);
    }
    for (const command of [
      { ...arrive, units: 1, receiptBatchId: randomUUID() },
      { ...arrive, kind: "receivedPortion", sourceBatchId: randomUUID(), sourceVersion: 1 },
      { ...inbound, sourceBatchId: randomUUID() },
    ]) expect(worldOperationCommand.safeParse(command).success).toBe(false);

    const partial = { ...arrive, units: 119 };
    expect(worldOperationCommand.parse(partial)).toEqual(partial);
    const { state, portion } = nextWorldBatch(flow, due, partial, delayed);
    expect(batchState.parse(state)).toEqual({ ...due, units: 1 });
    expect(batchState.parse(portion)).toEqual({
      ...due, units: 119, received: 119, status: "active", delivery: { ...due.delivery, arrivedAt: delayed.toISOString() },
    });
    expect(() => nextWorldBatch(flow, state, { ...arrive, units: 1 }, delayed)).toThrow(/partial receipt/i);
    expect(nextWorldBatch(flow, state, arrive, delayed).state).toMatchObject({ received: 1, units: 1, scrap: 0 });
  });

  it("waits for a confirmed receipt even after ETA and preserves plain shipping", () => {
    const due = nextWorldBatch(flow, null, inbound, sent).state;
    expect(batchState.parse(due)).toMatchObject({ status: "incoming", received: 0, units: 120, delivery: {
      direction: "inbound", carrier: inbound.carrier, destination: "Receipt", departedAt: sent.toISOString(), eta,
    } });
    for (const change of [{ received: 120 }, { stage: 1 }, { delivery: undefined }, { status: "active", received: 120 },
      { delivery: { ...due.delivery, arrivedAt: sent.toISOString() } }]) {
      expect(batchState.safeParse({ ...due, ...change }).success).toBe(false);
    }
    for (const command of [advance(120), hold, resolve("release")]) {
      expect(() => nextWorldBatch(flow, due, command, delayed)).toThrow();
    }
    expect(() => nextWorldBatch(flow, due, { ...reschedule, eta }, sent)).toThrow(/different/);
    expect(() => nextWorldBatch(flow, due, { ...reschedule, eta }, delayed)).toThrow();
    const later = nextWorldBatch(flow, due, reschedule, delayed).state;
    expect(later.delivery).toEqual({ ...due.delivery, eta: reschedule.eta });
    expect(later.received).toBe(0);
    const stock = nextWorldBatch(flow, later, arrive, delayed).state;
    expect(batchState.parse(stock)).toMatchObject({ status: "active", received: 120, units: 120,
      delivery: { arrivedAt: delayed.toISOString() } });
    expect(() => nextWorldBatch(flow, stock, arrive, delayed)).toThrow(/transit/);
    expect(() => nextWorldBatch(flow, stock, reschedule, delayed)).toThrow(/transit/);
    const inspected = nextWorldBatch(flow, stock, advance(110)).state;
    const packed = nextWorldBatch(flow, inspected, advance(110)).state;
    const shipped = nextWorldBatch(flow, packed, advance(110)).state;
    expect(isWorldBatchClosed(shipped)).toBe(true);
    expect(() => nextWorldBatch(flow, shipped, arrive, delayed)).toThrow(/transit/);
  });

  it("books dispatch once and accepts a late delivery confirmation without changing units", () => {
    const stock = nextWorldBatch(route, null, receive, sent).state;
    const dispatched = nextWorldBatch(route, stock, { ...advance(117), delivery }, sent).state;
    expect(batchState.parse(dispatched)).toMatchObject({ status: "shipped", units: 117, scrap: 3,
      delivery: { ...delivery, direction: "outbound", departedAt: sent.toISOString() } });
    expect(isWorldBatchClosed(dispatched)).toBe(false);
    expect(() => nextWorldBatch(route, dispatched, advance(117), delayed)).toThrow(/closed/);
    expect(batchState.safeParse({ ...dispatched, status: "active" }).success).toBe(false);
    expect(() => nextWorldBatch(route, dispatched, { ...arrive, units: 1 }, delayed)).toThrow(/partial receipt/i);
    const confirmed = nextWorldBatch(route, dispatched, arrive, delayed).state;
    expect(confirmed).toEqual({ ...dispatched, delivery: { ...dispatched.delivery, arrivedAt: delayed.toISOString() } });
    expect(isWorldBatchClosed(confirmed)).toBe(true);
    expect(() => nextWorldBatch(route, confirmed, reschedule, delayed)).toThrow(/transit/);
  });

  it("cannot dispatch held work until the final quantity is approved", () => {
    const stock = nextWorldBatch(route, null, receive, sent).state;
    expect(() => nextWorldBatch(route, stock, { ...advance(100), delivery }, sent)).toThrow(/review/);
    const manual = nextWorldBatch(route, stock, hold, sent).state;
    const release = { ...resolve("release"), delivery };
    expect(() => nextWorldBatch(route, manual, release, sent)).toThrow(/final/);
    const waiting = nextWorldBatch(route, stock, advance(100), sent).state;
    expect(() => nextWorldBatch(route, waiting, { ...resolve("reject"), delivery }, sent)).toThrow(/final/);
    const dispatched = nextWorldBatch(route, waiting, release, sent);
    expect(dispatched.state).toMatchObject({ status: "shipped", units: 100, scrap: 20, received: 120, delivery });
    expect(dispatched.summary).toContain(delivery.destination);
    expect(dispatched.summary).toContain(release.note);
  });
});
