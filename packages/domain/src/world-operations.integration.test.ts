import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@corgtex/shared";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";
import { commandWorldOperations as command, readWorldOperations as read } from "./world-operations";

beforeEach(() => { vi.stubEnv("CORGTEX_WORLD", "1"); });
afterEach(() => { vi.unstubAllEnvs(); });

async function fixture() {
  const [team] = await seedCommitmentOrganizations(["startup"]);
  const circles = await prisma.circle.findMany({
    where: { workspaceId: team.workspaceId }, include: { roles: true }, orderBy: { sortOrder: "asc" },
  });
  const stages = [
    { name: "Receiving", kind: "receiving", circleId: circles[0].id, roleId: circles[0].roles[0].id },
    { name: "Assembly", kind: "assembly", circleId: circles[0].id },
    { name: "Inspection", kind: "quality", circleId: circles[1].id, roleId: circles[1].roles[0].id, minYield: 95 },
    { name: "Dispatch", kind: "dispatch", circleId: circles[0].id },
  ];
  const create = {
    kind: "createFlow", requestId: randomUUID(), title: "Instruments", unit: "kits", output: "Tested kits", stages,
  };
  return { ...team, visible: circles.map(c => c.id), create };
}
const receive = (flowId: string) => ({
  kind: "receive", requestId: randomUUID(), flowId, label: "Run 24", supplier: "West Forge", units: 100,
});
const advance = (batchId: string | null, version: number, units = 100) =>
  ({ kind: "advance", requestId: randomUUID(), batchId, version, units });

describe("World production operations", () => {
  it("moves authority with the batch, records a quality exception and ships exactly the released quantity", async () => {
    const { workspaceId, admin, owner, partner, visible, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const receipt = receive(flowId);
    await expect(command(partner.actor, workspaceId, receipt)).rejects.toMatchObject({ status: 403 });
    const { batchId } = await command(owner.actor, workspaceId, receipt);
    expect(await read(owner.actor, workspaceId, visible)).toMatchObject({
      canCreate: false, flows: [{ id: flowId, canReceive: true }], batches: [{ id: batchId, version: 1, canAct: true }],
    });
    await command(owner.actor, workspaceId, advance(batchId, 1));
    await command(owner.actor, workspaceId, advance(batchId, 2));
    const inspect = advance(batchId, 3, 94);
    await expect(command(owner.actor, workspaceId, inspect)).rejects.toMatchObject({ status: 403 });
    await command(partner.actor, workspaceId, inspect);
    const view = await read(partner.actor, workspaceId, visible);
    expect(view.flows[0].canReceive).toBe(false);
    expect(view.flows[0].totals.stages[2]).toEqual({ active: 0, held: 1, units: 100 });
    expect(view.batches[0]).toMatchObject({
      status: "held", supplier: "West Forge", stage: 2, version: 4, proposedUnits: 94, units: 100, scrap: 0, canAct: true,
    });
    expect(view.batches[0].question).toContain("94 of 100 kits");
    const release = {
      kind: "resolve", requestId: randomUUID(), batchId, version: 4, decision: "release", note: "Sample retested.",
    };
    await expect(command(owner.actor, workspaceId, release)).rejects.toMatchObject({ status: 403 });
    await command(partner.actor, workspaceId, release);
    await command(owner.actor, workspaceId, advance(batchId, 5, 94));
    const after = await read(owner.actor, workspaceId, visible);
    const shipped = after.batches[0];
    expect(after.flows[0].totals).toMatchObject({ received: 100, shipped: 94, scrap: 6, inProgress: 0 });
    expect(shipped).toMatchObject({ status: "shipped", units: 94, scrap: 6, canAct: false, version: 6 });
    expect(shipped.events.map(e => e.version)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(shipped.events[4].summary).toContain(release.note);
    expect(JSON.stringify(shipped)).not.toMatch(/actorMemberId|requestId|command|@example/);
    await expect(command(admin.actor, workspaceId, advance(batchId, 6, 94))).rejects.toMatchObject({ status: 409 });
    const audit = await prisma.worldFlowEvent.findMany({ where: { workspaceId, batchId }, orderBy: { version: "asc" } });
    expect(audit.map(e => e.actorMemberId)).toEqual([owner, owner, owner, partner, partner, owner].map(p => p.memberId));
    expect(audit[4].command).toEqual(release);
  });

  it("serializes duplicate and competing requests without double-booking material or audit entries", async () => {
    const { workspaceId, admin, owner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const receipt = receive(flowId);
    const submit = () => command(owner.actor, workspaceId, receipt);
    const [first, repeated] = await Promise.all([submit(), submit()]);
    expect(repeated).toEqual(first);
    await expect(command(owner.actor, workspaceId, { ...receipt, units: 101 })).rejects.toMatchObject({ status: 409 });
    await expect(command(admin.actor, workspaceId, receipt)).rejects.toMatchObject({ status: 409 });
    expect(await prisma.worldBatch.count({ where: { workspaceId } })).toBe(1);
    const { batchId } = first;
    const attempts = await Promise.allSettled([90, 95].map(q => command(owner.actor, workspaceId, advance(batchId, 1, q))));
    expect(attempts.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(attempts.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "VERSION_CONFLICT" } });
    expect(await submit()).toEqual(first);
    expect(await prisma.worldFlowEvent.count({ where: { workspaceId, batchId } })).toBe(2);
  });

  it("checks direct access, workspace isolation and the complete route before exposing a record", async () => {
    const { workspaceId, admin, owner, visible, create } = await fixture();
    const other = await fixture();
    await expect(command(owner.actor, workspaceId, create)).rejects.toMatchObject({ status: 403 });
    await expect(command(admin.actor, workspaceId, {
      ...create, stages: [{ ...create.stages[0], circleId: visible[1] }],
    })).rejects.toMatchObject({ status: 404 });
    await expect(command(admin.actor, workspaceId, other.create)).rejects.toMatchObject({ status: 404 });
    const { flowId } = await command(admin.actor, workspaceId, create);
    const { batchId } = await command(owner.actor, workspaceId, receive(flowId));
    await expect(command(other.admin.actor, other.workspaceId, receive(flowId))).rejects.toMatchObject({ status: 404 });
    await expect(command(other.admin.actor, other.workspaceId, advance(batchId, 1))).rejects.toMatchObject({ status: 404 });
    await expect(read(other.admin.actor, workspaceId, visible)).rejects.toThrow();
    expect(await read(admin.actor, workspaceId, visible.slice(0, 1))).toMatchObject({ flows: [], batches: [], hasMore: false });
    await prisma.roleAssignment.updateMany({ where: { memberId: owner.memberId }, data: { expiresAt: new Date(0) } });
    expect((await read(owner.actor, workspaceId, visible)).batches[0].canAct).toBe(false);
    await expect(command(owner.actor, workspaceId, advance(batchId, 1))).rejects.toMatchObject({ status: 403 });
    // Even the administrator cannot bind a stage to a stale directory record.
    await prisma.role.update({ where: { id: create.stages[2].roleId }, data: { name: "Changed without proof" } });
    expect(await read(admin.actor, workspaceId, visible)).toMatchObject({ flows: [], batches: [] });
    await expect(command(admin.actor, workspaceId, advance(batchId, 1))).rejects.toMatchObject({ status: 404 });
    vi.stubEnv("CORGTEX_WORLD", "0");
    await expect(read(admin.actor, workspaceId, visible)).rejects.toMatchObject({ status: 404 });
    await expect(command(admin.actor, workspaceId, create)).rejects.toMatchObject({ status: 404 });
  });

  it("supports an admin-run route, explicit holds, rework and bounded history", async () => {
    const { workspaceId, admin, owner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, { ...create, stages: [{ name: "Review" }] });
    await expect(command(owner.actor, workspaceId, receive(flowId))).rejects.toMatchObject({ status: 403 });
    const { batchId } = await command(admin.actor, workspaceId, receive(flowId));
    for (let version = 1; version <= 9; version += 2) {
      await command(admin.actor, workspaceId, {
        kind: "hold", requestId: randomUUID(), batchId, version, question: "Can this proceed?",
      });
      await command(admin.actor, workspaceId, {
        kind: "resolve", requestId: randomUUID(), batchId, version: version + 1,
        decision: version === 9 ? "reject" : "rework", note: "Sample incomplete.",
      });
    }
    const batch = (await read(admin.actor, workspaceId, [])).batches[0];
    expect(batch).toMatchObject({ reworks: 4, status: "rejected", units: 0, scrap: 100, canAct: false });
    expect(batch.events.map(e => e.version)).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);
    expect(await prisma.worldFlowEvent.count({ where: { workspaceId, batchId } })).toBe(11);
  });

  it("pages visible flows separately from batches and puts open work before closed work", async () => {
    const { workspaceId, admin, create } = await fixture();
    const definition = { unit: "case", output: "review", stages: [{ name: "Check" }] };
    await prisma.worldFlow.createMany({ data: Array.from({ length: 65 }, (_, i) => ({
      workspaceId, createdByMemberId: admin.memberId, title: `Route ${i}`, definition,
      createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000),
    })) });
    await command(admin.actor, workspaceId, create); // hidden from the page without directory access
    const first = await read(admin.actor, workspaceId, []);
    expect(first).toMatchObject({ hasMoreFlows: true, hasMoreBatches: false });
    expect(first.flows).toHaveLength(64);
    const second = await read(admin.actor, workspaceId, [], { flowPage: 2 });
    expect(second).toMatchObject({ hasMore: false, flows: [{ title: "Route 0" }] });
    const flowId = first.flows[0].id;
    const state = {
      stage: 0, supplier: "East", received: 3, units: 3, scrap: 0, reworks: 0, status: "shipped", question: null, proposedUnits: null,
    };
    await prisma.worldBatch.createMany({ data: Array.from({ length: 97 }, (_, i) => ({
      workspaceId, flowId, label: `Case ${i}`, version: 2, closed: i > 0,
      updatedAt: new Date(Date.UTC(2026, 0, 1) + i * 1000), state: i ? state : { ...state, status: "active" },
    })) });
    const page = await read(admin.actor, workspaceId, []);
    expect(page.batches).toHaveLength(96);
    expect(page.flows[0].totals).toMatchObject({ received: 291, shipped: 288, scrap: 0, inProgress: 3 });
    expect(page.batches[0].label).toBe("Case 0");
    expect(page.hasMoreBatches).toBe(true);
    expect(await read(admin.actor, workspaceId, [], { batchPage: 2 })).toMatchObject({
      hasMoreFlows: true, hasMoreBatches: false, batches: [{ label: "Case 1" }],
    });
  });
});
