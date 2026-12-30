import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@corgtex/shared";
import * as directory from "./world-directory";
import { createAction, createActionChecklistItem, getAction } from "./actions";
import { postDeliberationEntry, updateDeliberationEntry } from "./deliberation";
import { reassignRole } from "./roles";
import { readActionFocus } from "./action-focus";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";
import { canOpenWorld } from "./world-directory";
import { commandWorld, readWorld, readWorldMap, readWorldTask, readWorldUpdate, worldInboxSignal } from "./world";

beforeEach(() => {
  vi.stubEnv("CORGTEX_WORLD", "1");
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("workspace world transport", () => {
  it("limits a pilot to one workspace across navigation, map, updates and commands", async () => {
    const [pilot, other] = await seedCommitmentOrganizations(["startup", "consultancy"]);
    const { owner, partner, workspaceId } = other;
    expect(await canOpenWorld(owner.actor, workspaceId)).toBe(true);
    vi.stubEnv("CORGTEX_WORLD", `workspace:${pilot.workspaceId}`);
    expect(await canOpenWorld(pilot.owner.actor, pilot.workspaceId)).toBe(true);
    expect((await readWorldMap(pilot.owner.actor, pilot.workspaceId)).viewer.id).toBe(pilot.owner.memberId);
    await expect(readWorldMap(owner.actor, pilot.workspaceId)).rejects.toMatchObject({ status: 403 });
    expect(await canOpenWorld(owner.actor, workspaceId)).toBe(false);
    await expect(readWorldMap(owner.actor, workspaceId)).rejects.toMatchObject({ status: 404 });
    await expect(readWorldUpdate(owner.actor, workspaceId, { part: "inbox" })).rejects.toMatchObject({ status: 404 });
    await expect(commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command: {
      kind: "CHAT", recipientId: partner.memberId, body: "Ready?", requestId: randomUUID(),
    } })).rejects.toMatchObject({ status: 404 });
    vi.stubEnv("CORGTEX_WORLD", "1");
    expect((await worldInboxSignal(partner.actor, workspaceId)).event).toBeNull();
  });

  it("checks the session again after a role signal encounters a serialization failure", async () => {
    const [{ workspaceId, observer, owner }] = await seedCommitmentOrganizations(["startup"]);
    const role = (await readWorld(observer.actor, workspaceId)).roles.find(r => r.memberIds.includes(owner.memberId))!;
    const watch = vi.spyOn(directory, "readWorldDirectory").mockImplementationOnce(async () => {
      await prisma.member.update({ where: { id: observer.memberId }, data: { isActive: false } });
      throw new Prisma.PrismaClientKnownRequestError("Concurrent change", {
        code: "P2010", clientVersion: "test", meta: { code: "40001" },
      });
    });
    try {
      await expect(worldInboxSignal(observer.actor, workspaceId, undefined, { circleId: role.circleId, roleId: role.id }))
        .rejects.toMatchObject({ status: expect.toBeOneOf([403, 404]) });
      expect(watch).toHaveBeenCalledTimes(1);
    } finally {
      watch.mockRestore();
    }
  });

  it("signals only a visible role's revision through transfer, expiry and loss of visibility", async () => {
    const [{ workspaceId, owner, partner, admin, observer }, other] = await seedCommitmentOrganizations(["startup", "consultancy"]);
    const directory = () => readWorld(observer.actor, workspaceId);
    const original = (await directory()).roles.find(role => role.memberIds.includes(owner.memberId))!;
    const selection = { circleId: original.circleId, roleId: original.id };
    const signal = () => worldInboxSignal(observer.actor, workspaceId, undefined, selection);
    const first = await signal();
    expect(first.roleRevision).toBe(original.revision);
    expect(JSON.stringify(first)).not.toContain(owner.memberId);
    expect(JSON.stringify(first)).not.toContain(original.name);
    expect((await worldInboxSignal(other.owner.actor, other.workspaceId, undefined, selection)).roleRevision).toBeNull();
    expect((await worldInboxSignal(observer.actor, workspaceId, undefined, { ...selection, circleId: randomUUID() })).roleRevision).toBeNull();
    await expect(worldInboxSignal(observer.actor, workspaceId, undefined, { circleId: original.circleId }))
      .rejects.toMatchObject({ status: 400 });

    const expiresAt = new Date(Date.now() + 60_000);
    await reassignRole(admin.actor, { workspaceId, roleId: original.id,
      fromMemberId: owner.memberId, toMemberId: partner.memberId, expiresAt });
    const cover = await signal();
    expect(cover.event).toBe(first.event);
    expect(cover.roleRevision).not.toBe(original.revision);
    expect(cover.roleRevision).toBe((await directory()).roles.find(role => role.id === original.id)?.revision);
    vi.useFakeTimers({ toFake: ["Date"], now: expiresAt });
    try {
      const expired = await signal();
      expect(expired.roleRevision).not.toBe(cover.roleRevision);
      const role = (await directory()).roles.find(row => row.id === original.id)!;
      expect(expired.roleRevision).toBe(role.revision);
      expect(role.memberIds).not.toContain(partner.memberId);
    } finally { vi.useRealTimers(); }
  });

  it("keeps a selected delivery available on the full view and operations refresh after receipt", async () => {
    const [{ workspaceId, admin }] = await seedCommitmentOrganizations(["startup"]);
    const send = (command: object) => commandWorld(admin.actor, workspaceId, { memberId: admin.memberId, command });
    const route = await send({
      kind: "createFlow", title: "Parts", unit: "crates", output: "Kits", stages: [{ name: "Receiving" }],
      requestId: randomUUID(),
    });
    if (!("flowId" in route)) throw new Error("Missing flow");
    const expected = await send({
      kind: "expect", flowId: route.flowId, requestId: randomUUID(), label: "C2", units: 24, supplier: "West",
      eta: new Date(Date.now() + 3_600_000).toISOString(),
    });
    if (!("batchId" in expected) || !expected.batchId) throw new Error("Missing batch");
    const { batchId } = expected;
    const selection = { batchId, batchPage: "2" };
    const map = await readWorld(admin.actor, workspaceId, selection);
    expect(map.batches).toEqual([]);
    expect(map.selectedBatch).toMatchObject({ id: batchId, status: "incoming", canAct: true });
    expect(map.deliveries).toEqual([map.selectedBatch]);
    await send({ kind: "arrive", batchId, version: 1, requestId: randomUUID() });
    const { changes } = await readWorldUpdate(admin.actor, workspaceId, { part: "operations", ...selection });
    expect(changes).toMatchObject({
      batches: [], deliveries: [], selectedBatch: { id: batchId, status: "active", canAct: true, version: 2, received: 24 },
    });
    expect(changes.selectedBatch?.events.map(e => e.version)).toEqual([1, 2]);
    await expect(readWorld(admin.actor, workspaceId, { batchId: "invalid" })).rejects.toMatchObject({ status: 400 });
    await expect(readWorldUpdate(admin.actor, workspaceId, { part: "operations", batchId: "" }))
      .rejects.toMatchObject({ status: 400 });
  });

  it("requires the current member and never accepts a client-supplied visibility scope", async () => {
    const [{ workspaceId, owner, partner }] = await seedCommitmentOrganizations(["startup"]);
    const command = { kind: "CHAT", recipientId: partner.memberId, body: "Ready?", requestId: randomUUID() };
    await expect(commandWorld(owner.actor, workspaceId, { memberId: partner.memberId, command }))
      .rejects.toMatchObject({ status: 409 });
    await expect(readWorld(owner.actor, workspaceId, { workspaceId, visibleCircleIds: [] }))
      .rejects.toMatchObject({ status: 400 });
    expect((await worldInboxSignal(partner.actor, workspaceId)).event).toBeNull();
    const reply = await commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command });
    expect(reply).toMatchObject({ id: (await worldInboxSignal(partner.actor, workspaceId)).event });
    const inbox = await readWorldUpdate(partner.actor, workspaceId, { part: "inbox" });
    expect(inbox.changes.inbox).toEqual((await readWorld(partner.actor, workspaceId)).inbox);
    const map = await readWorldMap(partner.actor, workspaceId);
    expect(map).toMatchObject({ viewer: { id: partner.memberId }, people: [], roles: [], actions: [], agents: [], inbox: { items: [] } });
    expect(JSON.stringify(map)).not.toContain(command.body);
    expect(inbox.changes).not.toHaveProperty("people");
    await expect(readWorldUpdate(partner.actor, workspaceId, { part: "agents", circleIds: ["other"] }))
      .rejects.toMatchObject({ status: 400 });
    vi.stubEnv("CORGTEX_WORLD", "0");
    await expect(readWorldMap(owner.actor, workspaceId)).rejects.toMatchObject({ status: 404 });
    await expect(readWorld(owner.actor, workspaceId)).rejects.toMatchObject({ status: 404 });
    await expect(commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command }))
      .rejects.toMatchObject({ status: 404 });
    await expect(worldInboxSignal(owner.actor, workspaceId)).rejects.toMatchObject({ status: 404 });
  });

  it("checks the assignee's visible discussion on completion even with Today disabled", async () => {
    vi.stubEnv("CORGTEX_MEMBER_HOME", "0");
    const [{ workspaceId, owner, partner }] = await seedCommitmentOrganizations(["startup"]);
    const task = await createAction(owner.actor, {
      workspaceId, title: "Inspect proof", assigneeMemberId: owner.memberId, isPrivate: false,
    });
    const read = () => readWorldTask(owner.actor, workspaceId, task.id);
    const complete = (expectedDiscussionRevision?: string) => commandWorld(owner.actor, workspaceId, {
      memberId: owner.memberId, command: { kind: "COMPLETE", actionId: task.id, completedVia: "Checked",
        expectedVersion: task.version, expectedUpdatedAt: task.updatedAt.toISOString(), expectedDiscussionRevision },
    });
    const first = await read();
    const thread = { workspaceId, parentType: "ACTION", parentId: task.id, entryType: "REACTION" };
    await postDeliberationEntry(partner.actor, { ...thread, bodyMd: "Personal", targetMemberId: owner.memberId });
    expect((await read()).discussionRevision).toBe(first.discussionRevision);
    const entry = await postDeliberationEntry(partner.actor, { ...thread, bodyMd: "Check the cover" });
    const second = await read();
    expect(second.discussion).toEqual([{ id: entry.id, body: "Check the cover", mine: false, resolved: false }]);
    expect(await readWorldTask(partner.actor, workspaceId, task.id)).toMatchObject({ discussion: [], discussionRevision: null });
    await expect(complete()).rejects.toMatchObject({ status: 409 });
    await expect(complete(first.discussionRevision!)).rejects.toMatchObject({ status: 409 });
    await updateDeliberationEntry(partner.actor, { workspaceId, entryId: entry.id, bodyMd: "Check page two" });
    await expect(complete(second.discussionRevision!)).rejects.toMatchObject({ status: 409 });
    const latest = await read();
    expect(latest.discussion[0].body).toBe("Check page two");
    expect(await complete(latest.discussionRevision!)).toEqual({ id: task.id, status: "COMPLETED" });
  });

  it("loads details on demand, advances the native checklist and transfers ownership into Focus", async () => {
    const [{ workspaceId, owner, partner, admin }] = await seedCommitmentOrganizations(["startup"]);
    const input = { workspaceId, title: "Inspect delivery", bodyMd: "Check the carrier reference.", assigneeMemberId: owner.memberId };
    const action = await createAction(owner.actor, { ...input, isPrivate: false });
    const personal = await createAction(owner.actor, { ...input, title: "Private draft", isPrivate: true });
    const params = { workspaceId, actionId: action.id };
    await createActionChecklistItem(owner.actor, { ...params, title: "Inspect crate" });
    const snapshot = await readWorld(owner.actor, workspaceId);
    const map = await readWorldMap(owner.actor, workspaceId);
    expect(map).toMatchObject({ circles: snapshot.circles, flows: snapshot.flows, batches: snapshot.batches, actions: [] });
    const viewer = { memberId: owner.memberId, workspaceId, accessRevision: snapshot.accessRevision };
    expect(map.accessRevision).toBe(snapshot.accessRevision);
    expect(await worldInboxSignal(owner.actor, workspaceId)).toMatchObject(viewer);
    expect((await worldInboxSignal(partner.actor, workspaceId)).accessRevision).not.toBe(snapshot.accessRevision);
    for (const part of ["agents", "operations"]) {
      const update = await readWorldUpdate(owner.actor, workspaceId, { part });
      expect(update).toMatchObject(viewer);
      expect(snapshot).toMatchObject(update.changes);
      expect(update.changes).not.toHaveProperty("actions");
    }
    expect(JSON.stringify(snapshot)).not.toMatch(/Private draft|carrier reference|Inspect crate/);
    await expect(readWorldTask(owner.actor, workspaceId, personal.id)).rejects.toMatchObject({ status: 404 });
    const detail = await readWorldTask(owner.actor, workspaceId, action.id);
    expect(detail).toMatchObject(viewer);
    expect(detail).toMatchObject({ total: 1, done: 0, next: { title: "Inspect crate" }, body: input.bodyMd });
    const step = { kind: "STEP", checklistItemId: detail.next!.id, actionId: action.id,
      expectedUpdatedAt: detail.updatedAt, expectedVersion: detail.version };
    await expect(commandWorld(owner.actor, workspaceId, { memberId: owner.memberId,
      command: { ...step, completedVia: "Too early" } })).rejects.toMatchObject({ status: 400 });
    await commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command: step });
    const current = await readWorldTask(owner.actor, workspaceId, action.id);
    expect(current).toMatchObject({ done: 1, next: null });
    const result = await commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command: {
      kind: "OFFER", requestId: randomUUID(), recipientId: partner.memberId, body: "Can you sign?",
      actionId: action.id, expectedVersion: current.version, expectedUpdatedAt: current.updatedAt,
    } });
    expect(result).toHaveProperty("id");
    if (!("id" in result)) throw Error("Missing offer");
    expect((await readWorld(admin.actor, workspaceId)).inbox.items).toEqual([]);
    expect((await readWorld(partner.actor, workspaceId)).inbox.items[0]).toMatchObject({ status: "pending" });
    const decision = await commandWorld(partner.actor, workspaceId, { memberId: partner.memberId,
      command: { kind: "ACCEPT", offerId: result.id, requestId: randomUUID() } });
    if (!("id" in decision)) throw Error("Missing acceptance");
    const request = { part: "inbox", peerId: owner.memberId, watch: result.id, acceptance: decision.id };
    const update = await readWorldUpdate(partner.actor, workspaceId, request);
    const world = await readWorld(partner.actor, workspaceId, { peerId: owner.memberId });
    expect(update.changes).toEqual({ inbox: world.inbox });
    expect(update.assignment).toEqual(world.actions.find(a => a.id === action.id));
    expect(update.assignment).toMatchObject({ id: action.id, assigneeId: partner.memberId, canComplete: true });
    expect(JSON.stringify(update)).not.toMatch(/Private draft|carrier reference|Inspect crate/);
    expect((await readWorldUpdate(partner.actor, workspaceId, { ...request, acceptance: result.id })).assignment).toBeUndefined();
    expect((await readWorldUpdate(admin.actor, workspaceId, { part: "inbox", acceptance: decision.id })).assignment).toBeUndefined();
    expect((await readWorldUpdate(owner.actor, workspaceId, { part: "inbox", acceptance: decision.id })).assignment).toBeUndefined();
    const task = (await readActionFocus(partner.actor, workspaceId)).items[0];
    expect(task.id).toBe(action.id);
    const finish = (completedVia: string) => commandWorld(partner.actor, workspaceId, {
      memberId: partner.memberId, command: { kind: "COMPLETE", actionId: task.id,
        expectedVersion: task.version, expectedUpdatedAt: task.updatedAt, completedVia },
    });
    await expect(finish("  ")).rejects.toMatchObject({ status: 400 });
    await expect(finish("a".repeat(2001))).rejects.toMatchObject({ status: 400 });
    const outcome = "Crate intact. Signed receipt 315.";
    expect(await finish("  " + outcome + "  ")).toEqual({ id: task.id, status: "COMPLETED" });
    await expect(finish("Replace the receipt")).rejects.toMatchObject({ status: 404 });
    expect((await readWorldUpdate(partner.actor, workspaceId, request)).assignment).toBeUndefined();
    expect(await getAction(owner.actor, params)).toMatchObject({ completedVia: outcome, status: "COMPLETED" });
    const after = await readWorld(owner.actor, workspaceId);
    expect(after.actions).toEqual([]);
    expect(JSON.stringify(after)).not.toContain(outcome);
  });
});
