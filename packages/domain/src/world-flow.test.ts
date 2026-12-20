import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { batchState, flowDefinition, nextWorldBatch, worldOperationCommand } from "./world-flow";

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
