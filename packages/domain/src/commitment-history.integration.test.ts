import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { prisma, runWithSupportOrigin } from "@corgtex/shared";
import { updateAction } from "./actions";
import { getActionCommitmentThreadId, getCommitmentThread, listCommitments, submitCommitment } from "./commitments";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";

async function offered() {
  const [team] = await seedCommitmentOrganizations(["startup"]);
  const { workspaceId, owner, partner } = team;
  const offer = {
    workspaceId, kind: "OFFER" as const, requestId: randomUUID(), partnerMemberId: partner.memberId,
    title: "Review the proposal", terms: "Friday 10:00–12:00 UTC",
  };
  const first = await submitCommitment(owner.actor, offer);
  const threadId = first.threadId;
  const reply = { workspaceId, threadId, requestId: randomUUID(), expectedVersion: 1 };
  return { ...team, first, offer, threadId, reply };
}

describe("private commitment history", () => {
  it("resolves one stable link across counteroffer, acceptance retry and inbox pagination", async () => {
    const { workspaceId, owner, partner, first, offer, reply, threadId } = await offered();
    const read = () => getCommitmentThread(owner.actor, workspaceId, threadId);
    expect((await read()).history).toEqual([first]);
    const counter = await submitCommitment(partner.actor, { ...reply, kind: "COUNTER", terms: "Friday 12:00–14:00 UTC" });
    expect((await read()).current).toEqual(counter);
    const accept = { ...reply, expectedVersion: 2, requestId: randomUUID(), kind: "ACCEPT" as const };
    const accepted = await submitCommitment(owner.actor, accept);
    await submitCommitment(owner.actor, accept);
    await prisma.commitmentTurn.createMany({ data: Array.from({ length: 51 }, () => ({
      ...offer, threadId: randomUUID(), requestId: randomUUID(), version: 1,
      actorMemberId: owner.memberId, ownerMemberId: owner.memberId,
    })) });
    expect((await listCommitments(owner.actor, workspaceId)).items.some(item => item.threadId === threadId)).toBe(false);
    const focused = await read();
    expect(focused.history).toEqual([first, counter, accepted]);
    expect(focused.current).toMatchObject({ kind: "ACCEPT", terms: counter.terms, actionId: expect.any(String) });
    expect(focused.members.map(m => m.id).sort()).toEqual([owner.memberId, partner.memberId].sort());
    expect((await getCommitmentThread(partner.actor, workspaceId, threadId)).history).toEqual(focused.history);
    expect(JSON.stringify(focused)).not.toContain(accept.requestId);
    expect(await prisma.action.count({ where: { workspaceId } })).toBe(1);
  });

  it("separates the readable result from the two parties' private history after a handoff", async () => {
    const { workspaceId, owner, partner, observer, admin, threadId, reply } = await offered();
    const accepted = await submitCommitment(partner.actor, { ...reply, kind: "ACCEPT" });
    const actionId = accepted.actionId!;
    const read = () => getCommitmentThread(partner.actor, workspaceId, threadId);
    const link = (person: typeof owner) => getActionCommitmentThreadId(person.actor, workspaceId, actionId);
    const assigned = await updateAction(admin.actor, {
      workspaceId, actionId, expectedVersion: 1, assigneeMemberId: observer.memberId,
    });
    const assignee = observer.actor.user.displayName;
    expect((await read()).work.get(actionId)).toEqual({ status: "OPEN", assignee, hasResult: false });
    await updateAction(observer.actor, {
      workspaceId, actionId, expectedVersion: assigned.version, status: "COMPLETED", completedVia: "Proof N-21",
    });
    const detail = await read();
    expect(detail.current).toEqual(accepted);
    expect(detail.work.get(actionId)).toEqual({ status: "COMPLETED", assignee, hasResult: true });
    expect((await listCommitments(owner.actor, workspaceId)).work).toEqual(detail.work);
    expect(await link(owner)).toBe(threadId);
    expect(await link(partner)).toBe(threadId);
    expect(await link(observer)).toBeNull();
    expect(await link(admin)).toBeNull();
    await prisma.action.update({ where: { id: actionId }, data: { archivedAt: new Date() } });
    expect((await read()).work.size).toBe(0);
    await prisma.member.update({ where: { id: partner.memberId }, data: { isActive: false } });
    expect(await link(partner)).toBeNull();
  });

  it.each(["WITHDRAW", "DECLINE"] as const)("allows %s while the other member is absent and keeps the offer closed on return", async kind => {
    const { workspaceId, owner, partner, observer, first, threadId, reply } = await offered();
    const counter = await submitCommitment(partner.actor, { ...reply, kind: "COUNTER", terms: "Friday afternoon" });
    const [remaining, absent] = kind === "WITHDRAW" ? [partner, owner] : [owner, partner];
    const where = { id: absent.memberId };
    await prisma.member.update({ where, data: { isActive: false } });
    const close = { ...reply, expectedVersion: 2, requestId: randomUUID(), kind };
    const opposite = kind === "WITHDRAW" ? "DECLINE" as const : "WITHDRAW" as const;
    await expect(submitCommitment(observer.actor, close)).rejects.toMatchObject({ status: 404 });
    await expect(submitCommitment(absent.actor, { ...close, kind: opposite })).rejects.toMatchObject({ status: 403 });
    await expect(submitCommitment(remaining.actor, { ...close, kind: opposite })).rejects.toMatchObject({ status: 403 });
    await expect(submitCommitment(remaining.actor, { ...close, expectedVersion: 1 })).rejects.toMatchObject({ status: 409 });
    await expect(submitCommitment(remaining.actor, { ...close, kind: "ACCEPT" })).rejects.toMatchObject({ status: 403 });
    await expect(submitCommitment(remaining.actor, { ...close, kind: "COUNTER", terms: "Saturday" })).rejects.toMatchObject({ status: 403 });
    const closed = await submitCommitment(remaining.actor, close);
    expect(closed).toMatchObject({ kind, version: 3, terms: counter.terms, actionId: null });
    expect(await submitCommitment(remaining.actor, close)).toEqual(closed);
    await expect(getCommitmentThread(absent.actor, workspaceId, threadId)).rejects.toMatchObject({ status: 403 });
    await prisma.member.update({ where, data: { isActive: true } });
    for (const expectedVersion of [2, 3]) {
      await expect(submitCommitment(owner.actor, { ...reply, requestId: randomUUID(), expectedVersion, kind: "ACCEPT" }))
        .rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    }
    expect((await getCommitmentThread(absent.actor, workspaceId, threadId)).history).toEqual([first, counter, closed]);
    expect(await prisma.action.count({ where: { workspaceId } })).toBe(0);
    expect(await prisma.event.count({ where: { workspaceId, type: "action.published" } })).toBe(0);
  });

  it("gives outsiders, administrators and unrelated tenants the same answer as an unknown link", async () => {
    const { workspaceId, threadId, observer, admin, owner } = await offered();
    const [elsewhere] = await seedCommitmentOrganizations(["consultancy"]);
    const unavailable = { status: 404, code: "NOT_FOUND", message: "Offer unavailable." };
    for (const person of [observer, admin]) {
      await expect(getCommitmentThread(person.actor, workspaceId, threadId)).rejects.toMatchObject(unavailable);
    }
    for (const id of [randomUUID(), "invalid"]) {
      await expect(getCommitmentThread(owner.actor, workspaceId, id)).rejects.toMatchObject(unavailable);
    }
    await expect(getCommitmentThread(elsewhere.owner.actor, elsewhere.workspaceId, threadId)).rejects.toMatchObject(unavailable);
    await expect(getCommitmentThread(elsewhere.owner.actor, workspaceId, threadId)).rejects.toMatchObject({ status: 403 });
    await expect(getCommitmentThread({ kind: "agent", authProvider: "bootstrap", label: "test", workspaceIds: [workspaceId] },
      workspaceId, threadId)).rejects.toMatchObject({ status: 403 });
  });

  it("revokes a departed viewer immediately and prevents a grant from reviving their offer", async () => {
    const { workspaceId, owner, partner, admin, threadId, offer, reply } = await offered();
    const where = { id: partner.memberId };
    const read = () => getCommitmentThread(partner.actor, workspaceId, threadId);
    await prisma.member.update({ where, data: { isActive: false } });
    await expect(read()).rejects.toMatchObject({ status: 403 });
    // Named support accounts get a HUMAN admin membership even though isSupportAccount is false.
    await prisma.workspaceSupportGrant.create({ data: {
      workspaceId, userId: partner.actor.user.id, grantedByUserId: admin.actor.user.id, role: "FULL",
    } });
    await prisma.member.update({ where, data: { isActive: true, role: "ADMIN" } });
    await runWithSupportOrigin(undefined, async () => {
      await expect(read()).rejects.toMatchObject({ status: 403 });
      await expect(listCommitments(partner.actor, workspaceId)).rejects.toMatchObject({ status: 403 });
      await expect(submitCommitment(partner.actor, { ...reply, kind: "ACCEPT" })).rejects.toMatchObject({ status: 403 });
      await expect(submitCommitment(partner.actor, { ...reply, kind: "DECLINE" })).rejects.toMatchObject({ status: 403 });
    });
    const retained = await getCommitmentThread(owner.actor, workspaceId, threadId);
    expect(retained.members.map(m => m.id)).toEqual([owner.memberId]);
    expect(retained.history).toHaveLength(1);
    const inbox = await listCommitments(owner.actor, workspaceId);
    expect(inbox.members.map(m => m.id)).not.toContain(partner.memberId);
    await expect(submitCommitment(owner.actor, { ...offer, requestId: randomUUID() })).rejects.toMatchObject({ status: 403 });
    await expect(submitCommitment(owner.actor, { ...reply, kind: "WITHDRAW" })).resolves.toMatchObject({ kind: "WITHDRAW" });
    await expect(read()).rejects.toMatchObject({ status: 403 });
    expect(await prisma.action.count({ where: { workspaceId } })).toBe(0);
  });
});
