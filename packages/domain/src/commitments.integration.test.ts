import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@corgtex/shared";
import { createAction, getAction, listActionsWithStatusCounts } from "./actions";
import { listCommitments, submitCommitment, type CommitmentSummary } from "./commitments";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";

type Organization = Awaited<ReturnType<typeof seedCommitmentOrganizations>>[number];
let teams: Organization[];

function offer(team: Organization, name: string) {
  return {
    workspaceId: team.workspaceId, kind: "OFFER" as const, requestId: randomUUID(),
    title: name, terms: "Friday 10–12", partnerMemberId: team.partner.memberId,
  };
}

function reply(team: Organization, turn: CommitmentSummary) {
  return { workspaceId: team.workspaceId, requestId: randomUUID(), threadId: turn.threadId, expectedVersion: turn.version };
}

describe("member-to-member commitments in synthetic organizations", () => {
  beforeAll(async () => {
    teams = await seedCommitmentOrganizations();
  });

  it("has 785 active members and 31 circles with role assignments", async () => {
    const workspaceId = { in: teams.map(team => team.workspaceId) };
    expect(await prisma.member.count({ where: { workspaceId, isActive: true } })).toBe(785);
    expect(await prisma.circle.count({ where: { workspaceId } })).toBe(31);
    expect(await prisma.roleAssignment.count({ where: { member: { workspaceId } } })).toBe(785);
  });

  it.each(["startup", "consultancy", "factory", "cooperative", "community", "federation"])(
    "%s preserves existing work and publishes one agreed revision through concurrent retries", async profile => {
      const team = teams.find(t => t.profile === profile)!;
      const { workspaceId, owner, partner, observer } = team;
      const wednesday = await createAction(owner.actor, {
        workspaceId, title: "Wednesday handoff", bodyMd: "Wednesday 10–12", isPrivate: false, assigneeMemberId: owner.memberId,
      });
      const initial = offer(team, "Friday cover");
      const first = await submitCommitment(owner.actor, initial);
      expect(first).not.toHaveProperty("requestId");
      expect(first).not.toHaveProperty("workspaceId");
      expect(await submitCommitment(owner.actor, initial)).toEqual(first);
      await expect(submitCommitment(owner.actor, { ...initial, terms: "Saturday" })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
      await expect(submitCommitment(owner.actor, { ...reply(team, first), kind: "ACCEPT" })).rejects.toMatchObject({ status: 403 });
      const counter = await submitCommitment(partner.actor, { ...reply(team, first), kind: "COUNTER", terms: "Friday 12–2" });
      expect((await listCommitments(observer.actor, workspaceId)).items).toEqual([]);
      expect((await listCommitments(owner.actor, workspaceId)).items).toMatchObject([{ version: 2, terms: "Friday 12–2" }]);
      await expect(submitCommitment(partner.actor, { ...reply(team, first), kind: "ACCEPT" })).rejects.toMatchObject({ status: 409 });
      expect(await prisma.action.count({ where: { workspaceId } })).toBe(1);
      const accept = { ...reply(team, counter), kind: "ACCEPT" as const };
      const [done, retry] = await Promise.all([submitCommitment(owner.actor, accept), submitCommitment(owner.actor, accept)]);
      expect(done).toEqual(retry);
      expect(done.actionId).toBeTruthy();
      await expect(submitCommitment(owner.actor, { ...accept, requestId: randomUUID() })).rejects.toMatchObject({ status: 409 });
      expect(await prisma.event.count({ where: { workspaceId, type: "action.published", aggregateId: done.actionId } })).toBe(1);
      expect(await prisma.actionCreationSource.count({ where: { workspaceId, actionId: done.actionId! } })).toBe(1);
      const second = await submitCommitment(owner.actor, offer(team, "Extra weekend cover"));
      const change = await submitCommitment(partner.actor, { ...reply(team, second), kind: "COUNTER", terms: "Saturday 10–12" });
      const decline = { ...reply(team, change), kind: "DECLINE" as const };
      const declined = await submitCommitment(owner.actor, decline);
      expect(await submitCommitment(owner.actor, decline)).toEqual(declined);
      await expect(submitCommitment(owner.actor, { ...reply(team, change), kind: "ACCEPT" })).rejects.toMatchObject({ status: 409 });
      expect(await getAction(observer.actor, { workspaceId, actionId: done.actionId! })).toMatchObject({
        title: "Friday cover", bodyMd: "Friday 12–2", status: "OPEN", assigneeMemberId: owner.memberId,
      });
      await prisma.member.update({ where: { id: owner.memberId }, data: { isActive: false } });
      await expect(submitCommitment(owner.actor, accept)).rejects.toMatchObject({ status: 403 });
      await expect(listCommitments(owner.actor, workspaceId)).rejects.toMatchObject({ status: 403 });
      // The substitute needs only the normal Action view. No private terms are shared.
      const handoff = await listActionsWithStatusCounts(observer.actor, workspaceId, { statuses: ["OPEN"] });
      expect(handoff.total).toBe(2);
      expect(handoff.items.map(row => row.id).sort()).toEqual([wednesday.id, done.actionId].sort());
      expect(await getAction(observer.actor, { workspaceId, actionId: done.actionId! })).toMatchObject({
        title: "Friday cover", bodyMd: "Friday 12–2", status: "OPEN", assigneeMemberId: null, assigneeMember: null,
      });
      // Departure removes the visible assignee, without transferring the duty to the reader.
      expect(await prisma.action.findUnique({ where: { id: done.actionId! } })).toMatchObject({ assigneeMemberId: owner.memberId });
      expect(await getAction(observer.actor, { workspaceId, actionId: wednesday.id })).toMatchObject({ bodyMd: "Wednesday 10–12" });
    });

  it("keeps offers private, requires eligible peers and prevents unapproved effects", async () => {
    const [a, b] = await seedCommitmentOrganizations(["startup", "consultancy"]);
    const { owner, partner, observer, workspaceId } = a;
    const input = offer(a, "Private terms");
    await expect(submitCommitment(owner.actor, { ...input, partnerMemberId: owner.memberId })).rejects.toMatchObject({ status: 400 });
    await expect(submitCommitment(owner.actor, { ...input, partnerMemberId: b.partner.memberId })).rejects.toMatchObject({ status: 403 });
    await expect(submitCommitment({ kind: "agent", authProvider: "bootstrap", label: "test", workspaceIds: [workspaceId] }, input))
      .rejects.toMatchObject({ status: 403 });
    const first = await submitCommitment(owner.actor, input);
    const accept = { ...reply(a, first), kind: "ACCEPT" as const };
    await expect(submitCommitment(observer.actor, accept)).rejects.toMatchObject({ status: 404 });
    await expect(submitCommitment(b.partner.actor, { ...accept, workspaceId: b.workspaceId })).rejects.toMatchObject({ status: 404 });
    await expect(submitCommitment(partner.actor, { ...accept, kind: "WITHDRAW" })).rejects.toMatchObject({ status: 403 });
    await submitCommitment(owner.actor, { ...accept, kind: "WITHDRAW" });
    await expect(submitCommitment(partner.actor, accept)).rejects.toMatchObject({ status: 409 });
    const later = await submitCommitment(owner.actor, offer(a, "Expired offer"));
    await prisma.member.update({ where: { id: owner.memberId }, data: { isActive: false } });
    await expect(submitCommitment(partner.actor, { ...reply(a, later), kind: "ACCEPT" })).rejects.toMatchObject({ status: 403 });
    expect(await prisma.action.count({ where: { workspaceId } })).toBe(0);
    expect(await prisma.event.count({ where: { workspaceId, type: "action.published" } })).toBe(0);
  });

  it("serializes acceptance against withdrawal and publishes only if acceptance wins", async () => {
    const [team] = await seedCommitmentOrganizations(["startup"]);
    const { workspaceId, owner, partner } = team;
    const initial = await submitCommitment(owner.actor, offer(team, "Hand off the booking review"));
    const outcomes = await Promise.allSettled([
      submitCommitment(partner.actor, { ...reply(team, initial), kind: "ACCEPT" }),
      submitCommitment(owner.actor, { ...reply(team, initial), kind: "WITHDRAW" }),
    ]);
    expect(outcomes.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "VERSION_CONFLICT" } });
    const result = (await listCommitments(partner.actor, workspaceId)).items[0];
    expect(result.version).toBe(2);
    const expected = result.kind === "ACCEPT" ? 1 : 0;
    expect(await prisma.action.count({ where: { workspaceId } })).toBe(expected);
    expect(await prisma.event.count({ where: { workspaceId, type: "action.published" } })).toBe(expected);
  });

  it("keeps an older incoming offer ahead of newer outgoing work and makes every page reachable", async () => {
    const [team] = await seedCommitmentOrganizations(["cooperative"]);
    const { workspaceId, owner, partner } = team;
    const received = await submitCommitment(partner.actor, {
      ...offer(team, "Pickup cover"), partnerMemberId: owner.memberId,
    });
    const later = Array.from({ length: 51 }, (_, i) => ({
      ...offer(team, `Additional shift ${i}`), threadId: randomUUID(), version: 1,
      ownerMemberId: owner.memberId, actorMemberId: owner.memberId,
    }));
    await prisma.commitmentTurn.createMany({ data: later });
    const first = await listCommitments(owner.actor, workspaceId);
    const second = await listCommitments(owner.actor, workspaceId, 2);
    expect(first.items[0]).toEqual(received);
    expect(first.hasMore).toBe(true);
    expect(second.hasMore).toBe(false);
    expect(second.items).toHaveLength(2);
    expect(new Set(first.items.concat(second.items).map(row => row.threadId)).size).toBe(52);
    expect(first.members).toHaveLength(500);
  });
});
