import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@corgtex/shared";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";
import { reassignRole } from "./roles";
import { readWorldUpdate } from "./world";
import { batchRevision, commandWorldOperations as command, readClientReplyHistory, readWorldLot, readWorldOperations as read, taskBatchLinks } from "./world-operations";
import { readRoleWork } from "./world-role-work";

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
  return { ...team, visible: circles.map(c => c.id), create, receivingRole: circles[0].roles[0].name };
}
const receive = (flowId: string) => ({
  kind: "receive", requestId: randomUUID(), flowId, label: "Run 24", supplier: "West Forge", units: 100,
});
const advance = (batchId: string | null, version: number, units = 100) =>
  ({ kind: "advance", requestId: randomUUID(), batchId, version, units });

describe("World production operations", () => {
  it("pages personal arrivals by ETA across fully readable routes and follows a change of shift", async () => {
    const { workspaceId, admin, owner, partner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const eta = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
    const incoming = (hours: number) => command(owner.actor, workspaceId, {
      ...receive(flowId), kind: "expect", eta: eta(hours), carrier: "Local Freight",
    });
    const last = await incoming(4);
    const first = await incoming(1);
    await incoming(3);
    await incoming(2);
    const mine = async (trips = 1) =>
      (await readRoleWork(owner.actor, workspaceId, owner.memberId, { trips }))?.deliveries ?? null;
    const other = async () => (await readRoleWork(partner.actor, workspaceId, partner.memberId))?.deliveries ?? null;
    expect(await other()).toBeNull();
    expect(await readRoleWork(owner.actor, workspaceId, partner.memberId)).toBeNull();
    const page = await mine();
    expect(page?.more).toBe(true);
    expect(page?.items).toHaveLength(3);
    expect(page?.items[0]).toMatchObject({ id: first.batchId, direction: "inbound", party: "West Forge",
      units: 100, unit: "kits", flowPage: 1, carrier: "Local Freight" });
    expect(await mine(2)).toMatchObject({ more: false, items: [{ id: last.batchId }] });
    await reassignRole(admin.actor, { workspaceId, roleId: create.stages[0].roleId!,
      fromMemberId: owner.memberId, toMemberId: partner.memberId });
    expect(await mine()).toBeNull();
    expect(await other()).toEqual(page);
    vi.stubEnv("CORGTEX_WORLD", "workspace:other");
    expect(await other()).toBeNull();
    vi.stubEnv("CORGTEX_WORLD", "workspace:" + workspaceId);
    await command(partner.actor, workspaceId, { requestId: randomUUID(), kind: "arrive", batchId: first.batchId, version: 1 });
    expect((await other())?.items.map(t => t.id)).not.toContain(first.batchId);
    expect((await other())?.more).toBe(false);
    // A stale proof elsewhere in the route hides even a readable receiving stage.
    await prisma.role.update({ where: { id: create.stages[2].roleId }, data: { name: "Changed without proof" } });
    expect(await other()).toBeNull();
  });

  it("pages untracked lots under the dispatch role without treating an inbound arrival as customer proof", async () => {
    const { workspaceId, admin, owner, partner, create, visible } = await fixture();
    const stage = create.stages[0];
    const { flowId } = await command(admin.actor, workspaceId, { ...create, stages: [stage] });
    const submit = (move: object) => command(owner.actor, workspaceId, move);
    const mine = async (viewer: typeof owner, untracked = 1) =>
      (await readRoleWork(viewer.actor, workspaceId, viewer.memberId, { untracked }))?.untracked;
    const eta = new Date(Date.now() + 3_600_000).toISOString();
    const { batchId } = await submit({ ...receive(flowId), kind: "expect", eta, carrier: "Supplier freight" });
    if (!batchId) throw new Error("Missing batch");
    await submit({ kind: "arrive", requestId: randomUUID(), batchId, version: 1 });
    expect(await mine(owner)).toBeNull();
    await submit(advance(batchId, 2, 90));
    const selected = async (viewer: typeof owner) =>
      (await read(viewer.actor, workspaceId, visible, { batchId })).selectedBatch;
    const last = (await selected(owner))?.events.at(-1);
    expect(last?.version).toBe(3);
    expect(await selected(owner)).toMatchObject({ untrackedDispatchAt: last?.at, canAct: false });
    expect(await selected(owner)).not.toHaveProperty("canReviewDelivery");
    const ids = [batchId];
    for (let i = 0; i < 3; i++) {
      const lot = await submit(receive(flowId));
      if (!lot.batchId) throw new Error("Missing batch");
      ids.push(lot.batchId);
      await submit(advance(lot.batchId, 1));
    }
    const tracked = await submit(receive(flowId));
    await submit({ ...advance(tracked.batchId, 1), delivery: { destination: "Port", eta } });
    await submit({ kind: "arrive", requestId: randomUUID(), batchId: tracked.batchId, version: 2 });
    expect((await mine(owner))?.items.map(item => item.id)).toEqual(ids.slice(1).reverse());
    const older = await mine(owner, 2);
    expect(older).toMatchObject({ more: false, items: [{ id: batchId, supplier: "West Forge", units: 90,
      scrap: 10, dispatchedAt: last?.at }] });
    expect(JSON.stringify(older)).not.toContain("Supplier freight");
    expect(await mine(partner)).toBeNull();
    await reassignRole(admin.actor, { workspaceId, roleId: stage.roleId!,
      fromMemberId: owner.memberId, toMemberId: partner.memberId });
    expect(await mine(owner)).toBeNull();
    expect(await selected(owner)).not.toHaveProperty("untrackedDispatchAt");
    expect(await mine(partner, 2)).toEqual(older);
    expect((await selected(partner))?.untrackedDispatchAt).toBe(last?.at);
  });

  it("accepts one full-load dispatch attestation and keeps the reference with the current role", async () => {
    const { workspaceId, admin, owner, partner, create, visible } = await fixture();
    const stage = create.stages[0];
    const { flowId } = await command(admin.actor, workspaceId, { ...create, stages: [stage] });
    const submit = (move: object) => command(owner.actor, workspaceId, move);
    const eta = new Date(Date.now() + 3_600_000).toISOString();
    const { batchId: order } = await submit({ ...receive(flowId), kind: "expect", eta });
    if (!order) throw new Error("Missing delivery");
    await submit({ requestId: randomUUID(), kind: "arrive", batchId: order, version: 1, units: 60 });
    const ledger = async () => (await read(owner.actor, workspaceId, visible, { batchId: order, receiptPage: 1 }))
      .selectedBatch?.receipts;
    const batchId = (await ledger())?.items[0].id;
    if (!batchId) throw new Error("Missing portion");
    const lot = async (who: typeof owner) => (await read(who.actor, workspaceId, visible, { batchId })).selectedBatch;
    const note = "Signed receiving slip 48";
    const proof = { requestId: randomUUID(), kind: "recordDeliveryProof", batchId, version: 2, note };
    await expect(submit({ ...proof, version: 1 })).rejects.toMatchObject({ status: 409 });
    await submit(advance(batchId, 1, 50));
    const sent = await lot(owner);
    expect((await ledger())?.balance).toMatchObject({ due: 40, delivered: 0, shipped: 50, scrap: 10 });
    const readOrder = () => taskBatchLinks(partner.actor, workspaceId, [order]);
    const untracked = await readOrder();
    expect(untracked[0].stock?.order).toMatchObject({
      received: 60, held: 0, shipped: 50, scrap: 10, delivered: 0, inTransit: 0,
    });
    await expect(submit({ ...proof, note: "  " })).rejects.toMatchObject({ status: 400 });
    await expect(submit({ ...proof, units: 25 })).rejects.toMatchObject({ status: 400 });
    // The fixture admin also holds this role. Expire it to exercise the override alone.
    await prisma.roleAssignment.updateMany({
      where: { memberId: admin.memberId, roleId: stage.roleId }, data: { expiresAt: new Date(0) },
    });
    await expect(command(admin.actor, workspaceId, proof)).rejects.toMatchObject({ status: 403 });
    const saved = await submit(proof);
    expect(await submit(proof)).toEqual(saved);
    await expect(submit({ ...proof, note: "Replacement" })).rejects.toMatchObject({ status: 409 });
    await expect(submit({ ...proof, version: 3, requestId: randomUUID() })).rejects.toMatchObject({ status: 409 });
    const recorded = await lot(owner);
    const proofRecordedAt = recorded?.events.at(-1)?.at;
    expect(recorded).toMatchObject({ canAct: false, version: 3, delivery: sent?.delivery,
      untrackedDispatchAt: sent?.untrackedDispatchAt, proofRecordedAt, deliveryProofNote: note });
    expect(await ledger()).toMatchObject({ balance: { due: 40, delivered: 50, shipped: 50, scrap: 10, inTransit: 0 },
      items: [{ id: batchId, proofRecordedAt }] });
    const links = await taskBatchLinks(partner.actor, workspaceId, [batchId]);
    expect(links[0].stock).toMatchObject({ delivered: true, tracked: false, units: 50, version: 3 });
    const confirmed = await readOrder();
    expect(confirmed[0].stock?.order).toMatchObject({ delivered: 50, inTransit: 0, shipped: 50 });
    expect(batchRevision(confirmed)).not.toBe(batchRevision(untracked));
    expect(JSON.stringify([confirmed, links, await ledger(), await lot(partner)])).not.toContain(note);
    await reassignRole(admin.actor, { workspaceId, roleId: stage.roleId!,
      fromMemberId: owner.memberId, toMemberId: partner.memberId });
    await expect(submit(proof)).rejects.toMatchObject({ status: 403 });
    expect(await lot(owner)).not.toHaveProperty("deliveryProofNote");
    expect(await lot(partner)).toMatchObject({ deliveryProofNote: note });
    const day = await readRoleWork(partner.actor, workspaceId, partner.memberId);
    expect(day?.untracked).toBeNull();
    expect(day?.confirmed?.items).toMatchObject([{ id: batchId, proofRecordedAt, units: 50 }]);
    expect(JSON.stringify(day)).not.toContain(note);
  });

  it("keeps only confirmed outbound shipments available to the current dispatch role after closing the last trip", async () => {
    const { workspaceId, admin, owner, partner, create, visible } = await fixture();
    const stage = create.stages[0];
    const { flowId } = await command(admin.actor, workspaceId, { ...create, stages: [stage] });
    const eta = new Date(Date.now() + 3_600_000).toISOString();
    const submit = (move: object) => command(owner.actor, workspaceId, move);
    const arrive = (batchId: string | null, version: number) =>
      submit({ kind: "arrive", requestId: randomUUID(), batchId, version });
    const mine = async (viewer: typeof owner, confirmed = 1) =>
      (await readRoleWork(viewer.actor, workspaceId, viewer.memberId, { confirmed }))?.confirmed;
    const inbound = await submit({ ...receive(flowId), kind: "expect", eta });
    await arrive(inbound.batchId, 1);
    await submit(advance(inbound.batchId, 2));
    expect(await mine(owner)).toBeNull();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const { batchId } = await submit(receive(flowId));
      if (!batchId) throw new Error("Missing batch");
      ids.push(batchId);
      await submit({ ...advance(batchId, 1, 90), delivery: { eta, carrier: "Local Freight", destination: "Pier" } });
      await arrive(batchId, 2);
    }
    const first = await mine(owner);
    expect(first?.more).toBe(true);
    expect(first?.items.map(item => item.id)).toEqual(ids.slice(1).reverse());
    expect(first?.items[0]).toMatchObject({ units: 90, scrap: 10, destination: "Pier", carrier: "Local Freight" });
    expect(await mine(owner, 2)).toMatchObject({ more: false, items: [{ id: ids[0] }] });
    const selected = async (viewer: typeof owner) =>
      (await read(viewer.actor, workspaceId, visible, { batchId: ids[0] })).selectedBatch;
    expect(await selected(owner)).toMatchObject({ canAct: false, canReviewDelivery: true });
    // This fixture also assigns the admin to the first role.
    expect(await selected(admin)).toMatchObject({ canAct: false, canReviewDelivery: true });
    expect(await mine(admin)).toEqual(first);
    expect(await mine(partner)).toBeNull();
    await reassignRole(admin.actor, { workspaceId, roleId: stage.roleId!,
      fromMemberId: owner.memberId, toMemberId: partner.memberId });
    expect(await mine(owner)).toBeNull();
    expect(await selected(owner)).not.toHaveProperty("canReviewDelivery");
    expect(await mine(partner)).toEqual(first);
    expect(await selected(partner)).toMatchObject({ canAct: false, canReviewDelivery: true });
    vi.stubEnv("CORGTEX_WORLD", "workspace:other");
    expect(await readRoleWork(partner.actor, workspaceId, partner.memberId)).toBeNull();
  });

  it("pages decisions before usable stock and hands only accepted units to the next stage", async () => {
    const { workspaceId, admin, owner, partner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const stock = async (viewer: typeof owner, page = 1) =>
      (await readRoleWork(viewer.actor, workspaceId, viewer.memberId, { stock: page }))?.stock;
    const inspect = async () => {
      const { batchId } = await command(owner.actor, workspaceId, receive(flowId));
      await command(owner.actor, workspaceId, advance(batchId, 1));
      await command(owner.actor, workspaceId, advance(batchId, 2));
      return batchId;
    };
    const ready = [await inspect(), await inspect(), await inspect()];
    const batchId = await inspect();
    await command(partner.actor, workspaceId, advance(batchId, 3, 86));
    const page = await stock(partner);
    expect(page?.more).toBe(true);
    expect(page?.items).toHaveLength(3);
    expect(page?.items[0]).toMatchObject({ id: batchId, stage: "Inspection", units: 100, shared: false,
      question: expect.stringContaining("86 of 100"), proposedUnits: 86, minYield: 95, supplier: "West Forge" });
    const rest = await stock(partner, 2);
    expect(rest?.more).toBe(false);
    expect([...(page?.items.slice(1) ?? []), ...(rest?.items ?? [])].map(lot => lot.id).sort()).toEqual(ready.sort());
    expect(await stock(owner)).toBeNull();
    await command(partner.actor, workspaceId, { requestId: randomUUID(), kind: "resolve", batchId,
      version: 4, decision: "release", note: "Verified damage" });
    expect((await stock(partner))?.more).toBe(false);
    expect(await stock(owner)).toMatchObject({ items: [{ id: batchId, stage: "Dispatch", shared: true, units: 86, question: null }] });
    await command(owner.actor, workspaceId, advance(batchId, 5, 86));
    expect(await stock(owner)).toBeNull();
    await reassignRole(admin.actor, { workspaceId, roleId: create.stages[2].roleId!,
      fromMemberId: partner.memberId, toMemberId: owner.memberId });
    expect(await stock(partner)).toBeNull();
    expect((await stock(owner))?.items).toHaveLength(3);
  });

  it("shows the current physical hold decision at the receiving stage and retires it on the next move", async () => {
    const { workspaceId, admin, owner, partner, create, visible } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const { batchId } = await command(owner.actor, workspaceId, receive(flowId));
    if (!batchId) throw new Error("Missing lot");
    const selected = async (viewer: typeof owner) =>
      (await read(viewer.actor, workspaceId, visible, { batchId })).selectedBatch;
    const hold = (version: number) => command(owner.actor, workspaceId, {
      kind: "hold", requestId: randomUUID(), batchId, version, question: "Check seal",
    });
    const resolve = (version: number, decision: string, note: string) => command(owner.actor, workspaceId, {
      kind: "resolve", requestId: randomUUID(), batchId, version, decision, note,
    });
    const stock = async () => (await taskBatchLinks(partner.actor, workspaceId, [batchId]))[0].stock;
    await hold(1);
    expect(await stock()).toMatchObject({ status: "held", question: "Check seal", units: 100, stage: "Receiving" });
    await resolve(2, "release", "Seal verified");
    expect(await stock()).toMatchObject({ status: "active", question: null, version: 3,
      decision: { kind: "release", note: "Seal verified" } });
    expect(await selected(owner)).toMatchObject({ assignedStock: true, stage: 0,
      stockDecision: { kind: "release", note: "Seal verified" } });
    expect((await selected(partner))?.assignedStock).toBeUndefined();
    await command(owner.actor, workspaceId, advance(batchId, 3));
    expect((await selected(owner))?.stockDecision).toBeUndefined();
    expect((await stock())?.decision).toBeUndefined();
    await hold(4);
    await resolve(5, "rework", "Replace damaged seal");
    expect((await stock())?.decision).toEqual({ kind: "rework", note: "Replace damaged seal" });
    expect(await selected(owner)).toMatchObject({ assignedStock: true, stage: 0,
      stockDecision: { kind: "rework", note: "Replace damaged seal" } });
    await hold(6);
    expect((await stock())?.decision).toBeUndefined();
    expect((await selected(owner))?.stockDecision).toBeUndefined();
    expect((await selected(owner))?.assignedStock).toBeUndefined();
  });

  it("rechecks the holder if their assignment expires during the task source read", async () => {
    const { workspaceId, admin, owner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, { ...create, finish: "complete" });
    const { batchId } = await command(owner.actor, workspaceId, receive(flowId));
    if (!batchId) throw new Error("Missing request");
    const readLinks = () => taskBatchLinks(owner.actor, workspaceId, [batchId]);
    expect((await readLinks())[0].service?.canAct).toBe(true);

    let pending: ReturnType<typeof readLinks> | undefined;
    const blocked = await prisma.$transaction(async tx => {
      await tx.roleAssignment.update({
        where: { roleId_memberId: { roleId: create.stages[0].roleId!, memberId: owner.memberId } },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      pending = readLinks();
      // Commit only once the reader has already acquired its old snapshot.
      for (let attempt = 0; attempt < 100; attempt++) {
        const [wait] = await tx.$queryRaw<{ blocked: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted
            AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS blocked`;
        if (wait.blocked) return true;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return false;
    }, { timeout: 10_000 });
    const links = await pending;
    expect(blocked).toBe(true);
    expect(links).toMatchObject([{ id: batchId, service: { canAct: false } }]);
  });

  it("carries corrections and responses between the current service roles until completion", async () => {
    const { workspaceId, admin, owner, partner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, {
      ...create, finish: "complete", title: "Editorial", unit: "story", output: "Publication",
      stages: [{ ...create.stages[0], name: "Edit" }, { ...create.stages[2], name: "Review" },
        { ...create.stages[0], name: "Publish" }],
    });
    const { batchId } = await command(owner.actor, workspaceId, {
      ...receive(flowId), label: "Opening night", supplier: "North Gallery", units: 1,
    });
    if (!batchId) throw new Error("Missing request");
    const links = (viewer: typeof owner) => taskBatchLinks(viewer.actor, workspaceId, [batchId]);
    const requests = async (viewer: typeof owner) =>
      (await readRoleWork(viewer.actor, workspaceId, viewer.memberId))?.requests?.items ?? [];
    const selection = async () =>
      (await readWorldUpdate(owner.actor, workspaceId, { part: "operations", batchId })).changes.selectedBatch;
    await command(owner.actor, workspaceId, advance(batchId, 1, 1));
    expect(await requests(owner)).toEqual([]);
    expect((await readRoleWork(partner.actor, workspaceId, partner.memberId))?.stock).toBeNull();
    const question = "Who curated this show?";
    const hold = { kind: "hold", requestId: randomUUID(), batchId, version: 2, question };
    await expect(command(owner.actor, workspaceId, hold)).rejects.toMatchObject({ status: 403 });
    await command(partner.actor, workspaceId, hold);
    expect(await requests(partner)).toMatchObject([{ id: batchId, stage: "Review", requester: "North Gallery", question }]);
    const held = await links(owner);
    expect(held[0].service).toMatchObject({ status: "held", stage: "Review", question });
    expect(held[0].stock).toBeUndefined();
    const correction = { kind: "returned", note: "Please add the curator credit." };
    await command(partner.actor, workspaceId, { kind: "resolve", requestId: randomUUID(), batchId,
      version: 3, decision: "rework", note: correction.note });
    expect(await requests(partner)).toEqual([]);
    expect(await requests(owner)).toMatchObject([{ id: batchId, stage: "Edit", update: correction }]);
    expect((await selection())?.serviceUpdate).toEqual(correction);
    const returned = await links(owner);
    expect(returned[0].service).toMatchObject({ stage: "Edit", canAct: true, question: null, serviceUpdate: correction });
    expect(batchRevision(returned)).toBeTruthy();
    expect(batchRevision(returned)).not.toBe(batchRevision(held));
    const response = { kind: "handoff", note: "Curator credited on page one." };
    const resubmit = { ...advance(batchId, 4, 1), note: response.note };
    const saved = await command(owner.actor, workspaceId, resubmit);
    expect(await command(owner.actor, workspaceId, resubmit)).toEqual(saved);
    expect(await requests(partner)).toMatchObject([{
      id: batchId, stage: "Review", update: response, requestedChange: correction.note,
    }]);
    expect((await readWorldUpdate(partner.actor, workspaceId, { part: "operations", batchId })).changes.selectedBatch)
      .toMatchObject({ requestedChange: correction.note, serviceUpdate: response, canAct: true });
    expect(await selection()).toMatchObject({ version: 5, canAct: false, serviceUpdate: response });
    expect((await selection())?.requestedChange).toBeUndefined();
    const review = await links(partner);
    const submitted = await links(owner);
    expect(review[0].service).toMatchObject({ requestedChange: correction.note, serviceUpdate: response });
    expect(submitted[0].service?.serviceUpdate).toEqual(response);
    expect(submitted[0].service?.requestedChange).toBeUndefined();
    expect(batchRevision(review)).not.toBe(batchRevision(submitted));
    const finalHandoff = "Use proof 7 for print. Client signoff is pending.";
    await command(partner.actor, workspaceId, { ...advance(batchId, 5, 1), note: finalHandoff });
    expect(await requests(owner)).toMatchObject([{ id: batchId, stage: "Publish", update: { note: finalHandoff } }]);
    expect((await requests(owner))[0].requestedChange).toBeUndefined();
    expect((await selection())?.serviceUpdate).toEqual({ kind: "handoff", note: finalHandoff });
    expect((await selection())?.requestedChange).toBeUndefined();
    await command(owner.actor, workspaceId, advance(batchId, 6, 1));
    expect(await requests(owner)).toEqual([]);
    expect(await requests(partner)).toEqual([]);
    const done = await selection();
    expect(done?.serviceUpdate).toBeUndefined();
    const closed = (await links(partner))[0].service;
    expect(closed).toMatchObject({ status: "shipped", stage: "Publish", canAct: false });
    expect(closed?.serviceUpdate).toBeUndefined();
    expect(closed?.requestedChange).toBeUndefined();
    expect(closed).not.toHaveProperty("serviceResult");
    expect(closed).not.toHaveProperty("clientReplyAt");
    expect(done?.serviceResult).toEqual({ completedAt: done?.events.at(-1)?.at, finalHandoff,
      correction: { requested: correction.note, handoff: response.note } });
    expect((await readRoleWork(owner.actor, workspaceId, owner.memberId))?.followup?.items)
      .toMatchObject([{ id: batchId, requester: "North Gallery", completedAt: done?.events.at(-1)?.at }]);
    expect((await readRoleWork(partner.actor, workspaceId, partner.memberId))?.followup).toBeNull();

    // The administrator also holds Publish. Another holder can record a later
    // response without replacing the proof, correction or original completion.
    const changes = { kind: "recordClientReply", batchId, version: 7, requestId: randomUUID(),
      decision: "changes", note: "Gallery called to request a wider caption." };
    const savedReply = await command(admin.actor, workspaceId, changes);
    expect(savedReply).toEqual({ flowId, batchId, version: 8 });
    const beforeAcceptance = await links(partner);
    expect(beforeAcceptance[0].service).toMatchObject({ version: 8, clientReplyAt: expect.any(String) });
    expect((await selection())?.serviceResult?.clientReply).toMatchObject({ decision: "changes", note: changes.note });
    const acceptance = { ...changes, requestId: randomUUID(), decision: "accepted", note: "Gallery approved proof 8 by email." };
    await expect(command(owner.actor, workspaceId, acceptance)).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    await command(owner.actor, workspaceId, { ...acceptance, version: 8 });
    expect(await command(admin.actor, workspaceId, changes)).toEqual(savedReply);
    const event = await prisma.worldFlowEvent.findUniqueOrThrow({
      where: { workspaceId_requestId: { workspaceId, requestId: acceptance.requestId } },
    });
    expect(event.actorMemberId).toBe(owner.memberId);
    const latest = await selection();
    expect(latest?.version).toBe(9);
    expect(latest?.serviceResult).toEqual({ ...done?.serviceResult,
      clientReply: { decision: "accepted", version: 9, earlier: 1, note: acceptance.note, recordedAt: event.createdAt.toISOString() } });
    const followup = (await readRoleWork(owner.actor, workspaceId, owner.memberId))?.followup;
    expect(followup?.items).toMatchObject([{ id: batchId, completedAt: done?.serviceResult?.completedAt, clientDecision: "accepted" }]);
    const otherView = await readWorldUpdate(partner.actor, workspaceId, { part: "operations", batchId });
    const volunteer = await links(partner);
    expect(batchRevision(volunteer)).not.toBe(batchRevision(beforeAcceptance));
    expect(volunteer[0].service).toEqual({ ...closed, version: 9, clientReplyAt: event.createdAt.toISOString() });
    expect(otherView.changes.selectedBatch?.clientReplyAt).toBe(event.createdAt.toISOString());
    expect(otherView.changes.selectedBatch?.serviceResult).toBeUndefined();
    expect((await links(owner))[0].service).toEqual(volunteer[0].service);
    const summaries = JSON.stringify([otherView, volunteer, beforeAcceptance, followup, latest?.events]);
    expect(summaries).not.toContain(changes.note);
    expect(summaries).not.toContain(acceptance.note);
  });

  it("keeps the last client decision separate from questions and logistics across history pages", async () => {
    const { workspaceId, admin, partner, create, visible } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, { ...create, finish: "complete", stages: [create.stages[2]] });
    const submit = (move: object) => command(partner.actor, workspaceId, move);
    const { batchId } = await submit(receive(flowId));
    if (!batchId) throw new Error("Missing request");
    await submit(advance(batchId, 1));
    const record = (version: number, decision = "update") => submit({ batchId, version, kind: "recordClientReply",
      requestId: randomUUID(), decision, note: "Private message " + version });
    const receipt = async () => (await read(partner.actor, workspaceId, visible, { batchId })).selectedBatch?.serviceResult;
    const queue = async () => (await readRoleWork(partner.actor, workspaceId, partner.memberId))?.followup?.items[0];
    const completed = await receipt();
    await record(2);
    expect((await receipt())?.clientReply).toEqual({ version: 3, earlier: 0, decision: "update",
      note: "Private message 2", recordedAt: expect.any(String) });
    expect(await queue()).toMatchObject({ clientUpdate: true, completedAt: completed?.completedAt });
    expect(await queue()).not.toHaveProperty("clientDecision");
    await record(3, "changes");
    await record(4);
    expect(await queue()).toMatchObject({ clientUpdate: true, clientDecision: "changes" });
    expect((await receipt())?.clientReply?.priorDecision).toEqual({ decision: "changes", version: 4 });
    await record(5, "accepted");
    expect(await queue()).not.toHaveProperty("clientUpdate");
    expect((await receipt())?.clientReply).not.toHaveProperty("priorDecision");
    for (let version = 6; version < 16; version++) await record(version);
    const latest = await receipt();
    expect(latest).toEqual({ ...completed, clientReply: { decision: "update", version: 16, earlier: 13,
      note: "Private message 15", recordedAt: expect.any(String), priorDecision: { decision: "accepted", version: 6 } } });
    expect(await queue()).toMatchObject({ clientDecision: "accepted", clientUpdate: true, completedAt: completed?.completedAt });
    expect(JSON.stringify(await queue())).not.toContain("Private message");
    const history = await readClientReplyHistory(partner.actor, workspaceId, { clientReplies: batchId, page: 2, version: 16 });
    expect(history.items.map(item => item.decision)).toEqual(["update", "update", "update", "update", "accepted"]);
  });

  it("pages prior replies by request version for the current desk without leaking them to normal reads", async () => {
    const { workspaceId, admin, owner, partner, create, visible } = await fixture();
    const desk = create.stages[2];
    const { flowId } = await command(admin.actor, workspaceId, { ...create, finish: "complete", stages: [desk] });
    const submit = (move: object) => command(partner.actor, workspaceId, move);
    const { batchId } = await submit(receive(flowId));
    if (!batchId) throw new Error("Missing request");
    await submit(advance(batchId, 1));
    const record = (version: number) => submit({ batchId, version, kind: "recordClientReply", requestId: randomUUID(),
      decision: version === 14 ? "accepted" : "changes", note: "Private proof " + version + "." });
    for (let i = 2; i <= 14; i++) await record(i);
    const query = { clientReplies: batchId, version: 15, page: 1 };
    const history = (who: typeof owner, page = 1) => readClientReplyHistory(who.actor, workspaceId, { ...query, page });
    const snapshot = await read(partner.actor, workspaceId, visible, { batchId });
    expect(snapshot.selectedBatch?.serviceResult?.clientReply).toMatchObject({ version: 15, earlier: 12, decision: "accepted" });
    expect(JSON.stringify(snapshot)).not.toContain("Private proof 13.");
    const pages = await Promise.all([1, 2, 3].map(page => history(partner, page)));
    expect(pages.map(p => p.items.map(r => r.version))).toEqual([[14, 13, 12, 11, 10], [9, 8, 7, 6, 5], [4, 3]]);
    expect(pages[2].items[1]).toEqual({ version: 3, note: "Private proof 2.", decision: "changes", recordedAt: expect.any(String) });
    await expect(history(owner)).rejects.toMatchObject({ status: 404 });
    await expect(history(admin)).rejects.toMatchObject({ status: 404 });
    await expect(history(partner, 0)).rejects.toMatchObject({ status: 400 });
    await expect(history(partner, 4)).rejects.toMatchObject({ status: 409 });
    await record(15);
    await expect(history(partner)).rejects.toMatchObject({ status: 409 });
    const transfer = await reassignRole(admin.actor, { workspaceId, roleId: desk.roleId!,
      fromMemberId: partner.memberId, toMemberId: owner.memberId });
    const latest = (who: typeof owner) => readClientReplyHistory(who.actor, workspaceId, { ...query, version: 16 });
    await expect(latest(partner)).rejects.toMatchObject({ status: 404 });
    expect((await latest(owner)).items[0]).toMatchObject({ note: "Private proof 14.", decision: "accepted" });
    await prisma.roleAssignment.update({ where: { id: transfer.assignedAssignmentId }, data: { expiresAt: new Date(0) } });
    await expect(latest(owner)).rejects.toMatchObject({ status: 404 });
  });

  it("limits responses to the active last desk on completed service work, including partial results", async () => {
    const { workspaceId, admin, owner, partner, create, visible } = await fixture();
    const desk = create.stages[2];
    const route = { ...create, stages: [desk] };
    const { flowId } = await command(admin.actor, workspaceId, { ...route, finish: "complete" });
    const { batchId } = await command(partner.actor, workspaceId, { ...receive(flowId), units: 4 });
    if (!batchId) throw new Error("Missing request");
    const reply = (version: number) => ({ kind: "recordClientReply", batchId, version, requestId: randomUUID(),
      decision: "accepted", note: "Client accepted the three finished guides in writing." });
    const submit = (move: object) => command(partner.actor, workspaceId, move);
    await expect(submit(reply(1))).rejects.toMatchObject({ status: 409 });
    await submit(advance(batchId, 1, 3));
    await expect(submit(reply(2))).rejects.toMatchObject({ status: 409 });
    await submit({ kind: "resolve", batchId, version: 2, decision: "release", note: "Three usable.", requestId: randomUUID() });
    await expect(submit({ ...reply(3), note: " " })).rejects.toMatchObject({ status: 400 });
    await expect(command(admin.actor, workspaceId, reply(3))).rejects.toMatchObject({ status: 403 });
    const accepted = reply(3);
    const [first, retry] = await Promise.all([submit(accepted), submit(accepted)]);
    expect(retry).toEqual(first);
    expect(await prisma.worldFlowEvent.count({ where: { workspaceId, batchId } })).toBe(4);
    expect(await prisma.worldBatch.findUniqueOrThrow({ where: { id: batchId } })).toMatchObject({
      closed: true, version: 4, state: { units: 3, received: 4, scrap: 1, status: "shipped" },
    });
    const result = async (person: typeof owner) =>
      (await read(person.actor, workspaceId, visible, { batchId })).selectedBatch?.serviceResult;
    const transfer = await reassignRole(admin.actor, { workspaceId, roleId: desk.roleId!,
      fromMemberId: partner.memberId, toMemberId: owner.memberId });
    expect(await result(partner)).toBeUndefined();
    await expect(submit(reply(4))).rejects.toMatchObject({ status: 403 });
    expect((await result(owner))?.clientReply?.note).toBe(accepted.note);
    await prisma.roleAssignment.update({ where: { id: transfer.assignedAssignmentId }, data: { expiresAt: new Date(0) } });
    expect(await result(owner)).toBeUndefined();
    await expect(command(owner.actor, workspaceId, reply(4))).rejects.toMatchObject({ status: 403 });
  });

  it("does not let a shipment stand in for a completed service request", async () => {
    const { workspaceId, admin, owner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, { ...create, stages: [create.stages[0]] });
    const { batchId } = await command(owner.actor, workspaceId, receive(flowId));
    await command(owner.actor, workspaceId, advance(batchId, 1));
    await expect(command(owner.actor, workspaceId, { kind: "recordClientReply", batchId, version: 2,
      requestId: randomUUID(), decision: "accepted", note: "Delivery confirmed." })).rejects.toMatchObject({ status: 409 });
  });

  it("follows another desk’s correction through completion without inheriting earlier notes or write access", async () => {
    const { workspaceId, admin, owner, partner, create, visible } = await fixture();
    const final = create.stages[2];
    const { flowId } = await command(admin.actor, workspaceId, {
      ...create, finish: "complete", stages: [create.stages[0], final],
    });
    const { batchId } = await command(owner.actor, workspaceId, receive(flowId));
    if (!batchId) throw new Error("Missing request");
    const atDesk = async (person: typeof partner, followup = 1) =>
      (await readRoleWork(person.actor, workspaceId, person.memberId, { followup }))?.followup;
    const result = async (person: typeof partner) =>
      (await read(person.actor, workspaceId, visible, { batchId })).selectedBatch;
    const decide = async (version: number, note: string, decision = "rework") => {
      await command(partner.actor, workspaceId, { kind: "hold", question: "Check proof", batchId, version, requestId: randomUUID() });
      await command(partner.actor, workspaceId, {
        kind: "resolve", decision, note, batchId, version: version + 1, requestId: randomUUID(),
      });
    };
    await command(owner.actor, workspaceId, advance(batchId, 1));
    await decide(2, "First correction");
    await command(owner.actor, workspaceId, { ...advance(batchId, 4), note: "First reply" });
    expect(await atDesk(partner)).toBeNull();
    await decide(5, "Second correction");
    expect(await atDesk(partner)).toMatchObject({
      items: [{ id: batchId, change: "Second correction", stage: "Receiving", completedAt: null }],
    });
    expect(await atDesk(owner)).toBeNull();
    expect((await result(partner))?.canAct).toBe(false);
    await command(owner.actor, workspaceId, advance(batchId, 7));
    for (let i = 8; i < 16; i += 2) await decide(i, "Checked draft", "release");
    const review = await result(partner);
    expect(review?.requestedChange).toBe("Second correction");
    expect(review?.serviceUpdate).toBeUndefined();
    expect(review?.serviceResult).toBeUndefined();
    expect((await readRoleWork(partner.actor, workspaceId, partner.memberId))?.requests?.items)
      .toMatchObject([{ id: batchId, requestedChange: "Second correction", update: undefined }]);
    await command(partner.actor, workspaceId, advance(batchId, 16));
    const done = await result(partner);
    expect(done?.requestedChange).toBeUndefined();
    expect(done?.events).toHaveLength(8);
    expect(done?.serviceResult?.correction).toEqual({ requested: "Second correction" });
    expect(done?.serviceResult).not.toHaveProperty("finalHandoff");
    expect(done?.canAct).toBe(false);
    expect((await result(admin))?.serviceResult).toBeUndefined();
    expect((await result(owner))?.serviceResult).toBeUndefined();
    await reassignRole(admin.actor, { workspaceId, roleId: final.roleId!,
      fromMemberId: partner.memberId, toMemberId: owner.memberId });
    expect(await atDesk(partner)).toBeNull();
    expect((await result(partner))?.serviceResult).toBeUndefined();
    expect((await result(owner))?.serviceResult).toEqual(done?.serviceResult);
    expect((await atDesk(owner))?.items).toMatchObject([{ id: batchId, completedAt: done?.events.at(-1)?.at }]);
    expect(await atDesk(owner, 2)).toEqual({ items: [], more: false });
  });

  it("keeps the stage note across holds for a circle duty and retires it when the stage changes", async () => {
    const { workspaceId, admin, owner, partner, create } = await fixture();
    const { circleId } = create.stages[2];
    const { flowId } = await command(admin.actor, workspaceId, {
      ...create, finish: "complete", stages: [create.stages[0], { name: "Shared review", circleId, minYield: 90 },
        { ...create.stages[0], name: "Close" }],
    });
    const { batchId } = await command(owner.actor, workspaceId, receive(flowId));
    const update = { kind: "handoff", note: "Use the glossary." };
    await command(owner.actor, workspaceId, { ...advance(batchId, 1), note: update.note });
    const requests = async (viewer: typeof owner) =>
      (await readRoleWork(viewer.actor, workspaceId, viewer.memberId))?.requests?.items ?? [];
    const selected = async () =>
      (await readWorldUpdate(partner.actor, workspaceId, { part: "operations", batchId })).changes.selectedBatch;
    expect(await requests(owner)).toEqual([]);
    expect(await requests(partner)).toMatchObject([{ id: batchId, stage: "Shared review", update }]);
    const release = (version: number) => command(partner.actor, workspaceId, {
      requestId: randomUUID(), kind: "resolve", decision: "release", version, batchId, note: "Confirmed.",
    });
    const question = "Is this the new edition?";
    await command(partner.actor, workspaceId, { requestId: randomUUID(), kind: "hold", version: 2, batchId, question });
    expect(await requests(partner)).toMatchObject([{ id: batchId, question, update }]);
    expect(await selected()).toMatchObject({ canAct: true, question, serviceUpdate: update });
    await release(3);
    expect(await requests(partner)).toMatchObject([{ id: batchId, question: null, update }]);
    await command(partner.actor, workspaceId, advance(batchId, 4, 80));
    expect(await selected()).toMatchObject({ status: "held", proposedUnits: 80, serviceUpdate: update });
    await release(5);
    expect(await requests(partner)).toEqual([]);
    expect(await requests(owner)).toMatchObject([{ id: batchId, stage: "Close", update: undefined }]);
    expect((await selected())?.serviceUpdate).toBeUndefined();
  });

  it("keeps the final handoff through loss approval and never fills a blank note from an earlier stage", async () => {
    const { workspaceId, admin, owner, partner, create, visible } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, {
      ...create, finish: "complete", stages: [create.stages[0], { ...create.stages[0], name: "Edit" }, create.stages[2]],
    });
    for (const note of ["Print the revised guide.", undefined]) {
      const { batchId } = await command(owner.actor, workspaceId, receive(flowId));
      if (!batchId) throw new Error("Missing request");
      await command(owner.actor, workspaceId, { ...advance(batchId, 1), note: "Superseded draft" });
      await command(owner.actor, workspaceId, { ...advance(batchId, 2), ...(note && { note }) });
      for (let i = 3; i < 11; i += 2) {
        await command(partner.actor, workspaceId, { kind: "hold", batchId, version: i, question: "Check count", requestId: randomUUID() });
        await command(partner.actor, workspaceId, { kind: "resolve", batchId, version: i + 1,
          decision: "release", note: "Count checked.", requestId: randomUUID() });
      }
      await command(partner.actor, workspaceId, advance(batchId, 11, 90));
      await command(partner.actor, workspaceId, { kind: "resolve", batchId, version: 12,
        decision: "release", note: "Loss accepted.", requestId: randomUUID() });
      const result = async (person: typeof owner) =>
        (await read(person.actor, workspaceId, visible, { batchId })).selectedBatch;
      const done = await result(partner);
      expect(done?.events[0].version).toBeGreaterThan(3);
      expect(done?.serviceResult).toEqual({ completedAt: done?.events.at(-1)?.at, finalHandoff: note ?? null });
      expect((await result(owner))?.serviceResult).toBeUndefined();
    }
  });

  it("refreshes the visible stage owners with authority after a transfer without loading unrelated work", async () => {
    const { workspaceId, admin, owner, partner, observer, create, receivingRole } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const { batchId } = await command(owner.actor, workspaceId, receive(flowId));
    const { circleId, roleId } = create.stages[0];
    const poll = (selection: object) => readWorldUpdate(partner.actor, workspaceId, { part: "operations", ...selection });
    const before = await poll({ batchId });
    const colleagues = [observer.memberId, admin.memberId];
    expect(before.owners).toMatchObject({ circleId, roleId, roleName: receivingRole });
    expect(new Set(before.owners?.memberIds)).toEqual(new Set([...colleagues, owner.memberId]));
    expect(before.changes.selectedBatch?.canAct).toBe(false);
    await reassignRole(admin.actor, { workspaceId, roleId: roleId!, fromMemberId: owner.memberId, toMemberId: partner.memberId });
    const after = await poll({ batchId });
    expect(after.changes.selectedBatch?.canAct).toBe(true);
    expect(new Set(after.owners?.memberIds)).toEqual(new Set([...colleagues, partner.memberId]));
    expect((await poll({ flowId, stage: "0" })).owners).toEqual(after.owners);
    expect((await poll({ flowId: randomUUID(), stage: "0" })).owners).toBeUndefined();
    expect((await poll({})).owners).toBeUndefined();
    for (const key of ["people", "actions", "roles"]) expect(after.changes).not.toHaveProperty(key);
  });

  it("confirms only the viewer's exact move on a visible batch after another update", async () => {
    const { workspaceId, admin, owner, partner, visible, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const { batchId } = await command(owner.actor, workspaceId, receive(flowId));
    const other = await command(owner.actor, workspaceId, receive(flowId));
    const move = advance(batchId, 1);
    await command(owner.actor, workspaceId, move);
    await command(admin.actor, workspaceId, advance(batchId, 2));
    const query = { part: "operations", batchId, verifyRequest: move.requestId };
    const result = await readWorldUpdate(owner.actor, workspaceId, query);
    expect(result.changes.selectedBatch).toMatchObject({ version: 3, confirmedVersion: 2 });
    expect(JSON.stringify(result)).not.toContain(move.requestId);
    for (const hidden of [
      await readWorldUpdate(partner.actor, workspaceId, query),
      await readWorldUpdate(owner.actor, workspaceId, { ...query, batchId: other.batchId }),
      await readWorldUpdate(owner.actor, workspaceId, { ...query, verifyRequest: randomUUID() }),
      await readWorldUpdate(owner.actor, workspaceId, { part: "operations", batchId }),
    ]) {
      expect(hidden.changes.selectedBatch).toBeTruthy();
      expect(hidden.changes.selectedBatch?.confirmedVersion).toBeUndefined();
    }
    expect((await read(owner.actor, workspaceId, visible.slice(0, 1), {
      batchId: batchId!, verifyRequest: move.requestId,
    })).selectedBatch).toBeNull();
  });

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

  it("keeps trips with their stage owners and posts inventory exactly once on receipt and dispatch", async () => {
    const { workspaceId, admin, owner, partner, visible, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, {
      ...create, stages: [create.stages[0], create.stages[2]],
    });
    const eta = new Date(Date.now() + 3_600_000).toISOString();
    const incoming = { ...receive(flowId), kind: "expect", eta, carrier: "City Freight" };
    await expect(command(partner.actor, workspaceId, incoming)).rejects.toMatchObject({ status: 403 });
    const booked = await command(owner.actor, workspaceId, incoming);
    const { batchId } = booked;
    if (!batchId) throw new Error("Missing batch");
    expect(await command(owner.actor, workspaceId, incoming)).toEqual(booked);
    expect(await read(owner.actor, workspaceId, visible.slice(0, 1), { batchId })).toMatchObject({
      batches: [], deliveries: [], selectedBatch: null,
    });
    const expected = await read(owner.actor, workspaceId, visible);
    expect(expected.deliveries).toEqual(expected.batches);
    expect(expected.deliveries).toMatchObject([{
      id: batchId, status: "incoming", canAct: true, received: 0, units: 100,
      delivery: { direction: "inbound", destination: "Receiving", eta, carrier: incoming.carrier },
    }]);
    expect(expected.flows[0].totals).toMatchObject({ received: 0, inProgress: 0, scrap: 0, shipped: 0 });
    expect(expected.flows[0].totals.stages[0]).toEqual({ active: 0, held: 0, units: 0 });
    const delay = {
      kind: "reschedule", requestId: randomUUID(), batchId, version: 1, eta: new Date(Date.now() + 7_200_000).toISOString(),
    };
    await expect(command(partner.actor, workspaceId, delay)).rejects.toMatchObject({ status: 403 });
    await command(owner.actor, workspaceId, delay);
    const arrival = { kind: "arrive", requestId: randomUUID(), batchId, version: 2 };
    await expect(command(owner.actor, workspaceId, { ...arrival, version: 1 })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    const receipt = await command(owner.actor, workspaceId, arrival);
    expect(await command(owner.actor, workspaceId, arrival)).toEqual(receipt);
    expect(await read(owner.actor, workspaceId, visible)).toMatchObject({
      deliveries: [], batches: [{ status: "active", received: 100, delivery: { eta: delay.eta, arrivedAt: expect.any(String) } }],
      flows: [{ totals: { received: 100, inProgress: 100, shipped: 0 } }],
    });
    await command(owner.actor, workspaceId, advance(batchId, 3));
    const delivery = { destination: "Market", eta: new Date(Date.now() + 10_800_000).toISOString() };
    await command(partner.actor, workspaceId, { ...advance(batchId, 4, 98), delivery });
    const dispatch = await read(partner.actor, workspaceId, visible);
    expect((await taskBatchLinks(owner.actor, workspaceId, [batchId]))[0].inbound).toBeUndefined();
    expect(dispatch.deliveries).toMatchObject([{
      id: batchId, status: "shipped", canAct: true, dispatchEta: delivery.eta, delivery: { ...delivery, direction: "outbound" },
    }]);
    expect(dispatch.flows[0].totals).toMatchObject({ received: 100, inProgress: 0, shipped: 98, scrap: 2 });
    expect(await prisma.worldBatch.count({ where: { workspaceId, closed: false } })).toBe(1);
    const confirm = { ...arrival, requestId: randomUUID(), version: 5 };
    await expect(command(owner.actor, workspaceId, confirm)).rejects.toMatchObject({ status: 403 });
    const readSelected = () => read(owner.actor, workspaceId, visible, { batchPage: 2, batchId });
    expect((await readSelected()).selectedBatch).toMatchObject({ id: batchId, canAct: false, version: 5 });
    await command(partner.actor, workspaceId, confirm);
    const done = await read(partner.actor, workspaceId, visible);
    expect(done.deliveries).toEqual([]);
    expect(done.flows[0].totals).toEqual(dispatch.flows[0].totals);
    expect(done.batches[0]).toMatchObject({
      status: "shipped", canAct: false, dispatchEta: delivery.eta, delivery: { arrivedAt: expect.any(String) },
    });
    expect(done.batches[0].events.map(e => e.version)).toEqual([1, 2, 3, 4, 5, 6]);
    const { canReviewDelivery, ...common } = done.batches[0];
    expect(canReviewDelivery).toBe(true);
    const receiver = await readSelected();
    expect(receiver).toMatchObject({ batches: [], deliveries: [], selectedBatch: common, hasMoreBatches: false });
    expect(receiver.selectedBatch).not.toHaveProperty("canReviewDelivery");
    expect((await read(admin.actor, workspaceId, visible, { batchId })).selectedBatch).not.toHaveProperty("canReviewDelivery");
    expect(await prisma.worldBatch.count({ where: { workspaceId, closed: true } })).toBe(1);
  });

  it("keeps the customer estimate after release from a hold and a full window of ETA changes", async () => {
    const { workspaceId, admin, partner, visible, create } = await fixture();
    const submit = (move: object) => command(partner.actor, workspaceId, { requestId: randomUUID(), ...move });
    const { flowId } = await command(admin.actor, workspaceId, { ...create, stages: [create.stages[2]] });
    const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    const { batchId } = await submit({ ...receive(flowId), kind: "expect", eta: at(1) });
    if (!batchId) throw new Error("Missing shipment");
    await submit({ kind: "arrive", batchId, version: 1 });
    await submit(advance(batchId, 2, 90));
    const dispatchEta = at(2);
    await submit({
      kind: "resolve", batchId, version: 3, decision: "release", note: "Retested",
      delivery: { destination: "Lakeside", eta: dispatchEta },
    });
    const latest = at(15);
    for (let version = 4; version < 12; version++) {
      await submit({ kind: "reschedule", batchId, version, eta: version === 11 ? latest : at(version) });
    }
    const view = () => read(partner.actor, workspaceId, visible, { batchPage: 2, batchId });
    const active = await view();
    expect(active.selectedBatch).toMatchObject({
      dispatchEta, expectedUnits: 100, units: 90, canAct: true, delivery: { eta: latest, direction: "outbound" },
    });
    expect(active.selectedBatch?.events.map(event => event.version)).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
    await submit({ kind: "arrive", batchId, version: 12 });
    const done = await view();
    expect(done).toMatchObject({ batches: [], deliveries: [], selectedBatch: {
      dispatchEta, canAct: false, delivery: { eta: latest, arrivedAt: expect.any(String) },
    } });
    expect(done.selectedBatch?.events.map(event => event.version)).toEqual([6, 7, 8, 9, 10, 11, 12, 13]);
    expect((await read(partner.actor, workspaceId, visible.slice(0, 1), { batchId })).selectedBatch).toBeNull();
  });

  it("receives a short shipment once, works the stock and keeps the balance due across later arrivals", async () => {
    const { workspaceId, admin, owner, partner, visible, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const submit = (move: object) => command(owner.actor, workspaceId, move);
    const eta = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    const { batchId } = await submit({ ...receive(flowId), kind: "expect", eta: eta(1) });
    if (!batchId) throw new Error("Missing delivery");
    const view = () => read(owner.actor, workspaceId, visible, { batchId });
    const first = { kind: "arrive", requestId: randomUUID(), batchId, version: 1, units: 60 };
    await expect(command(partner.actor, workspaceId, first)).rejects.toMatchObject({ status: 403 });
    const [saved, duplicate] = await Promise.all([submit(first), submit(first)]);
    expect(saved).toEqual({ flowId, batchId, version: 2 });
    expect(duplicate).toEqual(saved);
    await expect(submit({ ...first, units: 50 })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(submit({ kind: "arrive", requestId: randomUUID(), batchId, version: 1 }))
      .rejects.toMatchObject({ code: "VERSION_CONFLICT" });

    const partial = await view();
    expect(partial.deliveries).toMatchObject([{ id: batchId, expectedUnits: 100, units: 40, received: 0 }]);
    expect(partial.flows[0].totals).toMatchObject({ received: 60, inProgress: 60, scrap: 0 });
    expect(partial.batches).toHaveLength(2);
    const stockId = partial.selectedBatch?.events.at(-1)?.receiptBatchId;
    if (!stockId) throw new Error("Missing stock link");
    expect(partial.batches.find(b => b.id === stockId)).toMatchObject({
      sourceBatchId: batchId, status: "active", received: 60, units: 60, canAct: true, label: "Run 24 · 1–60",
    });
    expect((await read(owner.actor, workspaceId, visible.slice(0, 1), { batchId: stockId })).selectedBatch).toBeNull();
    const stock = async () => (await read(owner.actor, workspaceId, visible, { batchId: stockId })).selectedBatch;
    expect(await stock()).toMatchObject({ assignedStock: true, sourceDue: 40 });
    await submit(advance(stockId, 1, 60));

    // Make both the original order and the first receipt older than the visible history.
    for (let version = 2; version <= 9; version++) {
      await submit({ kind: "reschedule", requestId: randomUUID(), batchId, version, eta: eta(version) });
    }
    // The link survives even when every recent event is a schedule change.
    const rescheduled = (await view()).selectedBatch!;
    expect(rescheduled.events).toHaveLength(8);
    expect(rescheduled.events.every(event => !event.receiptBatchId)).toBe(true);
    expect(rescheduled.latestReceiptBatchId).toBe(stockId);
    await submit({ ...first, requestId: randomUUID(), version: 10, units: 15 });
    const second = await view();
    expect(second.selectedBatch).toMatchObject({ id: batchId, expectedUnits: 100, units: 25, status: "incoming" });
    expect(second.selectedBatch?.events.map(e => e.version)).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);
    const secondId = second.selectedBatch?.events.at(-1)?.receiptBatchId;
    if (!secondId) throw new Error("Missing second receipt");
    expect(second.selectedBatch?.latestReceiptBatchId).toBe(secondId);
    expect(second.batches.find(b => b.id === secondId)).toMatchObject({
      sourceBatchId: batchId, units: 15, label: "Run 24 · 61–75",
    });
    expect(second.flows[0].totals).toMatchObject({ received: 75, inProgress: 75, scrap: 0 });
    await submit({ kind: "arrive", requestId: randomUUID(), batchId, version: 11 });
    expect(await submit(first)).toEqual(saved);
    const final = await view();
    expect(final.deliveries).toEqual([]);
    expect(final.selectedBatch).toMatchObject({ status: "active", received: 25, units: 25, expectedUnits: 100 });
    expect(final.batches).toHaveLength(3);
    expect(await stock()).toMatchObject({ assignedStock: true, sourceDue: 0 });
    expect(final.flows[0].totals).toMatchObject({ received: 100, inProgress: 100, scrap: 0 });
    expect(final.flows[0].totals.stages.slice(0, 2)).toEqual([
      { active: 2, held: 0, units: 40 }, { active: 1, held: 0, units: 60 },
    ]);

    // Retain inbound provenance through rework and a tracked customer delivery.
    await submit(advance(batchId, 12, 25));
    await submit(advance(batchId, 13, 25));
    await command(partner.actor, workspaceId, advance(batchId, 14, 20));
    await command(partner.actor, workspaceId, {
      kind: "resolve", requestId: randomUUID(), batchId, version: 15, decision: "rework", note: "Replace loose fittings.",
    });
    await submit(advance(batchId, 16, 25));
    await command(partner.actor, workspaceId, advance(batchId, 17, 25));
    await submit({ ...advance(batchId, 18, 25), delivery: { destination: "Hotel", eta: eta(12) } });
    await submit({ kind: "arrive", requestId: randomUUID(), batchId, version: 19 });
    const delivered = (await read(owner.actor, workspaceId, visible, { batchPage: 2, batchId })).selectedBatch!;
    expect(delivered).toMatchObject({
      expectedUnits: 100, received: 25, latestReceiptBatchId: secondId, status: "shipped", delivery: { direction: "outbound" },
    });
    expect(delivered.events.map(event => event.version)).toEqual([13, 14, 15, 16, 17, 18, 19, 20]);
    expect(delivered.receipts).toBeUndefined();
    const traced = await read(owner.actor, workspaceId, visible, { batchPage: 2, batchId, receiptPage: 1 });
    expect(traced.selectedBatch?.receipts).toMatchObject({ page: 1, more: false, items: [
      { id: stockId, label: "Run 24 · 1–60", received: 60 },
      { id: secondId, label: "Run 24 · 61–75", received: 15 },
    ] });
    expect(traced.selectedBatch?.receipts?.balance).toEqual({
      active: [{ stage: 0, units: 15 }, { stage: 1, units: 60 }], holds: [], due: 0, shipped: 25, scrap: 0,
      delivered: 25, inTransit: 0,
    });
    expect((await read(owner.actor, workspaceId, [], { batchId, receiptPage: 1 })).selectedBatch).toBeNull();
  });

  it("pages partial receipts by arrival, even when the oldest stock was rejected and newer receipts displaced it", async () => {
    const { workspaceId, admin, owner, partner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const submit = (move: object) => command(owner.actor, workspaceId, move);
    const { batchId } = await submit({ ...receive(flowId), kind: "expect", eta: new Date(Date.now() + 3600000).toISOString() });
    if (!batchId) throw new Error("Missing order");
    const view = async (receiptPage: number) => (await readWorldUpdate(owner.actor, workspaceId, {
      part: "operations", batchId, receiptPage,
    })).changes.selectedBatch!;
    for (let version = 1; version <= 9; version++) {
      await submit({ kind: "arrive", requestId: randomUUID(), batchId, version, units: 10 });
    }
    const first = (await view(1)).receipts!.items[0].id;
    await submit(advance(first, 1, 10));
    await submit(advance(first, 2, 10));
    await command(partner.actor, workspaceId, advance(first, 3, 6));
    await command(partner.actor, workspaceId, {
      kind: "resolve", requestId: randomUUID(), batchId: first, version: 4, decision: "reject", note: "Bent housing",
    });
    const source = await view(1);
    expect(source.events).toHaveLength(8);
    expect(source.events.some(e => e.receiptBatchId === first)).toBe(false);
    const earlier = source.receipts!;
    const later = (await view(2)).receipts!;
    expect(earlier.more).toBe(true);
    expect(later.more).toBe(false);
    expect(earlier.balance).toEqual({
      active: [{ stage: 0, units: 80 }], holds: [], due: 10, shipped: 0, scrap: 10, delivered: 0, inTransit: 0,
    });
    expect(later.balance).toEqual(earlier.balance);
    expect(earlier.items[0]).toMatchObject({ id: first, received: 10, scrap: 10, status: "rejected" });
    expect([...earlier.items, ...later.items].map(r => r.label)).toEqual(
      Array.from({ length: 9 }, (_, i) => `Run 24 · ${i * 10 + 1}–${i * 10 + 10}`));
    await expect(view(0)).rejects.toMatchObject({ status: 400 });
  });

  it("distinguishes same-supplier task links and counts only the open balance as due", async () => {
    const { workspaceId, admin, owner, partner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const order = (carrier: string) => command(owner.actor, workspaceId, {
      ...receive(flowId), kind: "expect", eta: new Date(Date.now() + 3600000).toISOString(), carrier,
    });
    const { batchId } = await order("Local Freight");
    const { batchId: other } = await order("City Freight");
    if (!batchId || !other) throw new Error("Missing order");
    await command(owner.actor, workspaceId, { kind: "arrive", requestId: randomUUID(), batchId, version: 1, units: 35 });
    const { changes } = await readWorldUpdate(owner.actor, workspaceId, {
      part: "operations", batchId, receiptPage: 1,
    });
    const stock = changes.selectedBatch!.receipts!.items[0].id;
    const links = async () => new Map((await taskBatchLinks(partner.actor, workspaceId, [batchId, other, stock]))
      .map(link => [link.id, link.inbound]));
    const partial = await links();
    expect(partial.get(batchId)).toEqual({ carrier: "Local Freight", due: 65, unit: "kits" });
    expect(partial.get(other)).toEqual({ carrier: "City Freight", due: 100, unit: "kits" });
    expect(partial.get(stock)).toEqual({ carrier: "Local Freight", due: 0, unit: "kits" });
    const sources = await taskBatchLinks(partner.actor, workspaceId, [batchId, other, stock]);
    expect(sources.filter(link => link.stock?.order)).toMatchObject([
      { id: batchId, stock: { order: { received: 35, expected: 100, held: 0 } } },
    ]);
    await command(owner.actor, workspaceId, { kind: "arrive", requestId: randomUUID(), batchId, version: 2 });
    expect((await links()).get(batchId)).toEqual(partial.get(stock));
  });

  it("pages the actual decisions across receipts, including the final lot, independently of receipt history", async () => {
    const { workspaceId, admin, owner, partner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const submit = (move: object) => command(owner.actor, workspaceId, { requestId: randomUUID(), ...move });
    const order = () => submit({ ...receive(flowId), kind: "expect", eta: new Date(Date.now() + 3600000).toISOString() });
    const { batchId } = await order();
    if (!batchId) throw new Error("Missing order");
    const other = await order();
    const view = async (holdPage = 1, receiptPage = 1) => (await readWorldUpdate(owner.actor, workspaceId, {
      part: "operations", batchId, receiptPage, holdPage,
    })).changes.selectedBatch!.receipts!;
    for (let version = 1; version <= 7; version++) {
      await submit({ kind: "arrive", batchId, version, units: 10 });
    }
    await submit({ kind: "arrive", batchId, version: 8 });
    await submit({ kind: "arrive", batchId: other.batchId, version: 1 });
    await submit({ kind: "hold", batchId: other.batchId, version: 2, question: "Unrelated" });
    const [first, second, third] = (await view()).items;
    const [seventh] = (await view(1, 2)).items;
    // Deliberately apply holds out of order.
    await submit({ kind: "hold", batchId, version: 9, question: "Quarantine final lot" });
    await submit({ kind: "hold", batchId: second.id, version: 1, question: "Check seal" });
    await submit({ kind: "hold", batchId: first.id, version: 1, question: "Check fasteners" });
    await submit(advance(seventh.id, 1, 10));
    await submit(advance(seventh.id, 2, 10));
    await command(partner.actor, workspaceId, advance(seventh.id, 3, 7));
    const page = await view(1, 2);
    const [link] = await taskBatchLinks(partner.actor, workspaceId, [batchId]);
    expect(link.stock?.order).toMatchObject({ received: 100, expected: 100, held: 60 });
    expect(JSON.stringify(link.stock?.order)).not.toContain("Check seal");
    expect(page.items.map(item => item.id)).toEqual([seventh.id]);
    expect(page.holds).toMatchObject({ page: 1, pages: 2, items: [
      { id: first.id, question: "Check fasteners", units: 10 },
      { id: second.id, question: "Check seal", units: 10 },
      { id: seventh.id, question: expect.stringContaining("7 of 10"), stage: 2, units: 10, proposedUnits: 7 },
    ] });
    expect((await view(2)).holds).toMatchObject({ page: 2, items: [
      { id: batchId, question: "Quarantine final lot", units: 30 },
    ] });
    // The third portion is independent of the four decisions on its own
    // source order. The namesake order's hold must not appear on this job.
    const dispatch = async (holdPage: number) => (await readWorldUpdate(owner.actor, workspaceId, {
      part: "operations", batchId: third.id, batchPage: 2, receiptPage: 1, holdPage,
    })).changes;
    const selection = await dispatch(2);
    expect(selection.batches).toEqual([]);
    expect(selection.selectedBatch?.receipts).toBeUndefined();
    expect(selection.selectedBatch?.sourceHolds).toMatchObject({
      units: 60, page: 2, pages: 2, items: [{ id: batchId, question: "Quarantine final lot", units: 30 }],
    });
    expect((await dispatch(1)).selectedBatch?.sourceHolds?.items).toEqual(page.holds.items);
    await submit({ kind: "resolve", batchId: first.id, version: 2, decision: "reject", note: "Broken" });
    const after = await view(2);
    expect((await dispatch(2)).selectedBatch?.sourceHolds).toEqual({ ...after.holds, units: 50 });
    expect(after.holds.page).toBe(1);
    expect(after.holds.items.map(item => item.id)).toEqual([second.id, seventh.id, batchId]);
    expect(after.balance.scrap).toBe(10);
    await expect(view(0)).rejects.toMatchObject({ status: 400 });
    await expect(readWorldUpdate(owner.actor, workspaceId, { part: "operations", batchId, holdPage: 1 }))
      .rejects.toMatchObject({ status: 400 });
  });

  it("follows customer arrivals across receipt pages without counting supplier arrivals as deliveries", async () => {
    const { workspaceId, admin, owner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, { ...create, stages: [create.stages[3]] });
    const submit = (move: object) => command(owner.actor, workspaceId, move);
    const eta = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    const { batchId } = await submit({ ...receive(flowId), kind: "expect", eta: eta(1) });
    const view = async (receiptPage = 1) => (await readWorldUpdate(owner.actor, workspaceId, {
      part: "operations", batchId, receiptPage,
    })).changes.selectedBatch!.receipts!;
    for (let version = 1; version <= 7; version++) {
      await submit({ kind: "arrive", requestId: randomUUID(), batchId, version, units: 10 });
    }
    await submit({ kind: "arrive", requestId: randomUUID(), batchId, version: 8 });
    const seventh = (await view(2)).items[0];
    const delivery = { destination: "Hotel", carrier: "River", eta: eta(4) };
    await submit(advance((await view()).items[0].id, 1, 10));
    await submit({ ...advance(seventh.id, 1, 10), delivery });
    await submit({ ...advance(batchId, 9, 30), delivery: { ...delivery, eta: eta(2) } });
    expect((await view()).balance).toMatchObject({
      shipped: 50, inTransit: 40, delivered: 0, nextShipment: { id: batchId, units: 30 },
    });
    await submit({ kind: "arrive", requestId: randomUUID(), batchId, version: 10 });
    const { balance } = await view();
    expect(balance).toMatchObject({
      shipped: 50, inTransit: 10, delivered: 30,
      nextShipment: { id: seventh.id, label: seventh.label, units: 10, ...delivery },
    });
    expect((await view(2)).balance).toEqual(balance);
    await submit({ kind: "arrive", requestId: randomUUID(), batchId: seventh.id, version: 2 });
    const final = (await view()).balance;
    expect(final).toMatchObject({ shipped: 50, inTransit: 0, delivered: 40 });
    expect(final.nextShipment).toBeUndefined();
  });

  it("keeps a proposed loss on hold across pages and counts only this delivery through the final receipt", async () => {
    const { workspaceId, admin, owner, partner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const submit = (move: object) => command(owner.actor, workspaceId, move);
    const expectStock = () => submit({ ...receive(flowId), kind: "expect", eta: new Date(Date.now() + 3600000).toISOString() });
    const { batchId } = await expectStock();
    const other = await expectStock();
    const arrive = (id: string | null, version: number, units?: number) =>
      submit({ kind: "arrive", requestId: randomUUID(), batchId: id, version, ...(units && { units }) });
    await arrive(other.batchId, 1, 40);
    for (let i = 1; i <= 7; i++) await arrive(batchId, i, 10);
    const stock = async (receiptPage = 1) => (await readWorldUpdate(owner.actor, workspaceId, {
      part: "operations", batchId, receiptPage,
    })).changes.selectedBatch!.receipts!;
    const held = (await stock(2)).items[0].id;
    await submit(advance(held, 1, 10));
    await submit(advance(held, 2, 10));
    await command(partner.actor, workspaceId, advance(held, 3, 7));
    expect((await stock()).balance).toEqual({
      active: [{ stage: 0, units: 60 }], holds: [{ stage: 2, units: 10, count: 1, batchId: held }],
      due: 30, shipped: 0, scrap: 0, delivered: 0, inTransit: 0,
    });
    await command(partner.actor, workspaceId, {
      kind: "resolve", requestId: randomUUID(), batchId: held, version: 4, decision: "release", note: "Verified damage",
    });
    await arrive(batchId, 8);
    const final = await stock(2);
    expect(final.items[0]).toMatchObject({ stage: 3, received: 10, units: 7, scrap: 3 });
    expect(final.balance).toEqual({
      active: [{ stage: 0, units: 90 }, { stage: 3, units: 7 }], holds: [], due: 0, shipped: 0, scrap: 3,
      delivered: 0, inTransit: 0,
    });
  });

  it("rolls back the balance change when the original order cannot be verified", async () => {
    const { workspaceId, admin, owner, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, create);
    const state = {
      stage: 0, supplier: "East", received: 0, units: 100, scrap: 0, reworks: 0, status: "incoming",
      question: null, proposedUnits: null, delivery: {
        direction: "inbound", destination: "Receiving",
        departedAt: "2020-01-01T00:00:00.000Z", eta: "2020-01-02T00:00:00.000Z",
      },
    };
    const { id: batchId } = await prisma.worldBatch.create({
      data: { workspaceId, flowId, label: "Missing history", version: 1, state },
    });
    await expect(command(owner.actor, workspaceId, {
      kind: "arrive", requestId: randomUUID(), batchId, version: 1, units: 60,
    })).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(await prisma.worldBatch.findMany({ where: { workspaceId, flowId } })).toMatchObject([
      { id: batchId, version: 1, state },
    ]);
    expect(await prisma.worldFlowEvent.count({ where: { workspaceId, flowId, batchId: { not: null } } })).toBe(0);
  });

  it("shows the nearest arrivals beyond the active work page without including them in production totals", async () => {
    const { workspaceId, admin, create } = await fixture();
    const { flowId } = await command(admin.actor, workspaceId, { ...create, stages: [{ name: "Receiving" }] });
    const state = {
      stage: 0, supplier: "East", received: 3, units: 3, scrap: 0, reworks: 0, status: "active", question: null, proposedUnits: null,
    };
    const start = Date.UTC(2026, 0, 1);
    await prisma.worldBatch.createMany({ data: Array.from({ length: 194 }, (_, i) => ({
      workspaceId, flowId, label: `Case ${i}`, version: 1, updatedAt: new Date(start + i * 1000),
      state: i >= 97 ? state : {
        ...state, received: 0, status: "incoming",
        delivery: {
          direction: "inbound", destination: "Receiving", departedAt: new Date(start).toISOString(),
          eta: new Date(start + (i + 1) * 60_000).toISOString(),
        },
      },
    })) });
    const page = await read(admin.actor, workspaceId, []);
    expect(page.batches).toHaveLength(96);
    expect(page.batches.every(b => b.status === "active")).toBe(true);
    expect(page.hasMoreDeliveries).toBe(true);
    expect(page.deliveries?.map(b => b.label)).toEqual(Array.from({ length: 96 }, (_, i) => `Case ${i}`));
    expect(page.flows[0].totals).toMatchObject({
      received: 291, inProgress: 291, stages: [{ active: 97, held: 0, units: 291 }],
    });
    const last = await read(admin.actor, workspaceId, [], { batchPage: 3 });
    expect(last.batches.map(b => b.label)).toEqual(["Case 1", "Case 0"]);
    expect(last.hasMoreBatches).toBe(false);
    expect(last.deliveries).toEqual(page.deliveries);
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

  it("locates only one readable physical lot across pages without returning operational details", async () => {
    const { workspaceId, admin, owner, create } = await fixture();
    const other = await fixture();
    const value = 806617150480393090n; // PCDE-0SA1-Y8W2
    const id = "73ea4e2c-738f-42e5-a595-4cc16ceb0dab";
    const twin = "73ea4e2c-738f-42e5-b595-4cc16ceb0daa";
    const { flowId } = await command(admin.actor, workspaceId, create);
    const state = { stage: 0, supplier: "Mill", received: 1, units: 1, scrap: 0, reworks: 0,
      status: "active", question: null, proposedUnits: null };
    const lot = { workspaceId, flowId, label: "Oak", version: 1, state };
    await prisma.worldBatch.create({ data: { ...lot, id } });
    const definition = { unit: "case", output: "parts", stages: [{ name: "Check" }] };
    await prisma.worldFlow.createMany({ data: Array.from({ length: 64 }, (_, i) => ({
      workspaceId, createdByMemberId: admin.memberId, title: `Line ${i}`, definition,
      createdAt: new Date(Date.now() + 1000 + i),
    })) });
    const find = () => readWorldLot(owner.actor, workspaceId, value);
    const expected = { workspaceId, memberId: owner.memberId, match: { batchId: id, flowPage: 2 }, ambiguous: false };
    expect(await find()).toEqual(expected);
    expect((await readWorldLot(other.admin.actor, other.workspaceId, value)).match).toBeNull();
    await expect(readWorldLot(other.admin.actor, workspaceId, value)).rejects.toThrow();
    await expect(readWorldLot(admin.actor, workspaceId, undefined)).rejects.toMatchObject({ status: 400 });
    const second = await command(admin.actor, workspaceId, { ...create, requestId: randomUUID(),
      stages: [create.stages[0]], finish: "complete" });
    await prisma.worldBatch.create({ data: { ...lot, id: twin, flowId: second.flowId } });
    expect(await find()).toEqual(expected);
    await prisma.worldFlow.update({ where: { id: second.flowId }, data: { definition } });
    expect(await find()).toMatchObject({ match: null, ambiguous: true });
    // The first route becomes unreadable. It must no longer shadow a visible match.
    await prisma.role.update({ where: { id: create.stages[2].roleId }, data: { name: "Changed without proof" } });
    expect(await find()).toMatchObject({ match: { batchId: twin }, ambiguous: false });
    await prisma.worldBatch.delete({ where: { id: twin } });
    expect(await find()).toMatchObject({ match: null, ambiguous: false });
    vi.stubEnv("CORGTEX_WORLD", "0");
    await expect(find()).rejects.toMatchObject({ status: 404 });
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
    if (!batchId) throw new Error("Missing batch");
    await expect(command(other.admin.actor, other.workspaceId, receive(flowId))).rejects.toMatchObject({ status: 404 });
    await expect(command(other.admin.actor, other.workspaceId, advance(batchId, 1))).rejects.toMatchObject({ status: 404 });
    expect((await read(other.admin.actor, other.workspaceId, other.visible, { batchId })).selectedBatch).toBeNull();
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
