import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { prisma, runWithMcpOrigin } from "@corgtex/shared";
import { submitCommitment } from "./commitments";
import { getMemberBrief } from "./member-brief";
import type { PracticeSetup, PracticeStep } from "./practice-types";
import { listPractices, runWithPracticeClock, submitPractice } from "./practices";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";

const start = "2027-02-04T09:00:00.000Z";
const endsAt = "2027-02-06T14:00:00.000Z";
const today = { view: "today", practices: true, commitments: true } as const;
const team = { ...today, view: "team" } as const;
type Person = Awaited<ReturnType<typeof seedCommitmentOrganizations>>[number]["owner"];

async function setup() {
  const [studio] = await seedCommitmentOrganizations(["startup"]);
  const { workspaceId, partner, owner, admin } = studio;
  const read = (person: Person, options: Parameters<typeof getMemberBrief>[2] = today) =>
    getMemberBrief(person.actor, workspaceId, options);
  const send = (person: Person, caseId: string, expectedVersion: number, step: PracticeStep) =>
    submitPractice(person.actor, workspaceId, { caseId, expectedVersion, requestId: randomUUID(), step });
  const open = (input: Partial<PracticeSetup> = {}) => send(admin, randomUUID(), 0, {
    kind: "OPEN", method: "SHIFT", title: "Borrowing desk", terms: "Saturday morning", source: "Roster 3",
    fallback: "Leave the desk closed", endsAt, leadId: owner.memberId, eligibleIds: [partner.memberId], ...input,
  });
  const offer = () => submitCommitment(owner.actor, {
    workspaceId, requestId: randomUUID(), kind: "OFFER", title: "Peer-only proposal",
    terms: "Private draft hours", partnerMemberId: partner.memberId,
  });
  return { ...studio, read, send, open, offer };
}

describe("member brief in a real workspace", () => {
  it("replaces a consent receipt with a fresh request and keeps the outcome even after a missed revision", () =>
    runWithPracticeClock(start, async () => {
      const { workspaceId, owner, partner, observer, open, read, send } = await setup();
      const { caseId } = await open({ method: "CONSENT", eligibleIds: [partner.memberId, observer.memberId] });
      await send(partner, caseId, 1, { kind: "RESPOND", choice: "BLOCK", evidence: "Missing driver" });
      const first = await read(partner);
      expect(first.total).toBe(0);
      expect(first.consents?.items).toMatchObject([{ id: caseId, choice: "BLOCK", consentRevision: 1, phase: "OPEN" }]);
      expect(JSON.stringify(first)).not.toContain("Missing driver");
      expect((await read(owner)).items[0]).toMatchObject({ signal: "REVISE" });
      expect(await read(partner, team)).not.toHaveProperty("consents");
      expect(await read(partner, { ...today, practices: false })).not.toHaveProperty("consents");
      await send(owner, caseId, 2, { kind: "REVISE", terms: "Sunday", evidence: "Driver available" });
      const revised = await read(partner);
      expect(revised).not.toHaveProperty("consents");
      expect(revised.items).toMatchObject([{ id: caseId, signal: "RESPOND", consentRevision: 2, terms: "Sunday" }]);
      await runWithPracticeClock(endsAt, async () => {
        const closed = await read(partner);
        expect(closed.total).toBe(0);
        expect(closed.consents?.items).toMatchObject([{ id: caseId, choice: null, phase: "EXPIRED", consentRevision: 2 }]);
        expect(await read(observer)).not.toHaveProperty("consents");
      });
      await send(partner, caseId, 3, { kind: "RESPOND", choice: "YES", evidence: "Can collect" });
      await send(observer, caseId, 4, { kind: "RESPOND", choice: "YES", evidence: "Confirmed" });
      await send(owner, caseId, 5, { kind: "DECIDE", evidence: "Agreed" });
      expect((await read(partner)).consents?.items).toMatchObject([{ choice: "YES", phase: "ACTIVE", consentRevision: 2 }]);
      const where = { id: partner.memberId, workspaceId };
      await prisma.member.update({ where, data: { role: "FACILITATOR" } });
      await prisma.member.update({ where, data: { role: "CONTRIBUTOR" } });
      expect(await read(partner)).not.toHaveProperty("consents");
      expect((await read(observer)).consents?.items[0].phase).toBe("REVIEW");
    }));

  it("pages stopped revisions by case without carrying forward a response or mixing ballots", () =>
    runWithPracticeClock(start, async () => {
      const { owner, partner, observer, open, read, send } = await setup();
      const ids: string[] = [];
      for (let i = 0; i < 4; i++) {
        const { caseId } = await open({ method: "CONSENT" });
        ids.push(caseId);
        await send(partner, caseId, 1, { kind: "RESPOND", choice: "YES", evidence: "Available" });
        await send(owner, caseId, 2, { kind: "REVISE", terms: "Sunday", evidence: "Road closed" });
        await send(owner, caseId, 3, { kind: "STOP", evidence: "No driver" });
      }
      const first = await read(partner);
      const second = await read(partner, { ...today, consents: 2 });
      expect(first).not.toHaveProperty("votes");
      expect(first.consents?.more).toBe(true);
      expect(second.consents?.more).toBe(false);
      const items = [...first.consents!.items, ...second.consents!.items];
      expect(items.map(item => item.id)).toEqual(ids.sort());
      expect(items.every(item => item.choice === null && item.phase === "STOPPED")).toBe(true);
      expect(await read(observer)).not.toHaveProperty("consents");
    }));

  it("follows my latest choice and the effective result through expiry and revoked seats", () =>
    runWithPracticeClock(start, async () => {
      const { workspaceId, owner, partner, observer, open, read, send } = await setup();
      const { caseId } = await open({ method: "BALLOT", rule: "ALL_RESPOND", eligibleIds: [partner.memberId, observer.memberId] });
      const respond = (person: Person, version: number, choice: "ABSTAIN" | "YES" | "NO") =>
        send(person, caseId, version, { kind: "RESPOND", choice, evidence: "Participant rationale" });
      await respond(partner, 1, "NO");
      await respond(partner, 2, "ABSTAIN");
      const page = await read(partner);
      expect(page.total).toBe(0);
      expect(page.votes).toEqual({ more: false, items: [{
        id: caseId, version: 3, title: "Borrowing desk", terms: "Saturday morning", fallback: "Leave the desk closed",
        choice: "ABSTAIN", phase: "OPEN", endsAt,
      }] });
      expect(await read(observer)).not.toHaveProperty("votes");
      expect(await read(partner, team)).not.toHaveProperty("votes");
      expect(await read(partner, { ...today, practices: false })).not.toHaveProperty("votes");
      await respond(observer, 3, "YES");
      await send(owner, caseId, 4, { kind: "DECIDE", evidence: "Complete" });
      const phase = async () => (await read(partner)).votes?.items[0].phase;
      expect(await phase()).toBe("ACTIVE");
      await runWithPracticeClock(endsAt, async () => { expect(await phase()).toBe("EXPIRED"); });
      for (const { memberId } of [observer, partner]) {
        const where = { id: memberId, workspaceId };
        await prisma.member.update({ where, data: { role: "FACILITATOR" } });
        await prisma.member.update({ where, data: { role: "CONTRIBUTOR" } });
        if (memberId === observer.memberId) expect(await phase()).toBe("REVIEW");
      }
      expect(await read(partner)).not.toHaveProperty("votes");
    }));

  it("pages tied timestamps by case, omitting other voters and consent replies", () =>
    runWithPracticeClock(start, async () => {
      const { partner, observer, open, read, send } = await setup();
      const ids: string[] = [];
      for (let i = 0; i < 6; i++) {
        const voter = i ? partner : observer;
        const { caseId } = await open({ eligibleIds: [voter.memberId],
          ...(i === 1 ? { method: "CONSENT" } : { method: "BALLOT", rule: "MAJORITY" }) });
        await send(voter, caseId, 1, { kind: "RESPOND", choice: "YES", evidence: "OK" });
        if (i > 1) ids.push(caseId);
      }
      const first = (await read(partner)).votes;
      const last = (await read(partner, { ...today, votes: 2 })).votes;
      expect(first?.more).toBe(true);
      expect(first?.items).toHaveLength(3);
      expect(last?.more).toBe(false);
      expect([...(first?.items ?? []), ...(last?.items ?? [])].map(vote => vote.id)).toEqual(ids.sort());
    }));

  it("notifies only the last continuous holder until the planned end without restoring a duty", async () =>
    runWithPracticeClock(start, async () => {
      const { workspaceId, partner, owner, observer, admin, open, read, send } = await setup();
      const { caseId } = await open({ eligibleIds: [partner.memberId, observer.memberId] });
      await send(partner, caseId, 1, { kind: "CLAIM" });
      await send(partner, caseId, 2, { kind: "RELEASE" });
      await send(observer, caseId, 3, { kind: "CLAIM" });
      const reason = "Road closed";
      await send(owner, caseId, 4, { kind: "STOP", evidence: reason });
      for (const viewer of [partner, owner, admin]) expect(await read(viewer)).not.toHaveProperty("shiftStops");
      expect(await read(observer, team)).not.toHaveProperty("shiftStops");
      expect(await read(observer, { ...today, practices: false })).not.toHaveProperty("shiftStops");
      const notice = await read(observer);
      expect(notice).toMatchObject({ total: 0, items: [], hasMore: false });
      expect(notice.shiftStops).toEqual({ more: false, items: [{
        id: caseId, title: "Borrowing desk", terms: "Saturday morning", fallback: "Leave the desk closed",
        reason, endedAt: start, endsAt, version: 5,
      }] });
      await runWithPracticeClock(endsAt, async () => {
        expect(await read(observer)).not.toHaveProperty("shiftStops");
      });
      const where = { id: observer.memberId, workspaceId };
      await prisma.member.update({ where, data: { role: "FACILITATOR" } });
      await prisma.member.update({ where, data: { role: "CONTRIBUTOR" } });
      expect(await read(observer)).not.toHaveProperty("shiftStops");
    }));

  it("pages same-time closures by case after excluding unclaimed shifts", async () =>
    runWithPracticeClock(start, async () => {
      const { partner, admin, open, read, send } = await setup();
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        const { caseId } = await open();
        if (i) {
          await send(partner, caseId, 1, { kind: "CLAIM" });
          ids.push(caseId);
        }
        await send(admin, caseId, i ? 2 : 1, { kind: "STOP", evidence: "Closed " + i });
      }
      const first = (await read(partner)).shiftStops;
      const last = (await read(partner, { ...today, stops: 2 })).shiftStops;
      expect(first?.more).toBe(true);
      expect(first?.items).toHaveLength(3);
      expect(last?.more).toBe(false);
      expect([...(first?.items ?? []), ...(last?.items ?? [])].map(r => r.id)).toEqual(ids.sort());
    }));

  it("keeps private negotiations out of Team and other members' inboxes, including counts", () =>
    runWithPracticeClock(start, async () => {
      const { workspaceId, owner, partner, observer, admin, read, open, offer } = await setup();
      const { threadId } = await offer();
      const shift = await open();
      const inbox = await read(partner);
      expect(inbox).toMatchObject({ now: start, memberId: partner.memberId, total: 2, hasMore: false });
      expect(inbox.items).toMatchObject([
        { id: threadId, signal: "REPLY", offer: "OFFER", isOwner: false },
        { id: shift.caseId, signal: "CLAIM", phase: "OPEN" },
      ]);
      expect((await read(owner)).items).toMatchObject([{ id: threadId, signal: "WAITING", isOwner: true }]);
      expect((await read(observer)).total).toBe(0);
      expect((await read(admin)).total).toBe(0);
      for (const person of [owner, partner, observer, admin]) {
        const handoff = await read(person, team);
        expect(handoff.total).toBe(1);
        expect(handoff.items).toMatchObject([{ kind: "practice", id: shift.caseId, signal: "VACANT" }]);
        expect(JSON.stringify(handoff)).not.toMatch(/Private draft|Peer-only|@example.test|requestId|eligibleIds|epochs|decisions/);
      }
      expect((await read(partner, { ...today, practices: false })).total).toBe(1);
      expect((await read(partner, { ...today, commitments: false })).items).toMatchObject([{ id: shift.caseId }]);
      expect((await read(partner, { ...team, practices: false })).total).toBe(0);
      const reply = { workspaceId, threadId, expectedVersion: 1, requestId: randomUUID() };
      await submitCommitment(partner.actor, { ...reply, kind: "COUNTER", terms: "Revised hours" });
      const counter = await read(owner);
      expect(counter.items).toMatchObject([{
        signal: "REPLY", id: threadId, version: 2, isOwner: true, offer: "COUNTER", terms: "Revised hours",
      }]);
      expect(JSON.stringify(counter)).not.toContain("Private draft");
      await submitCommitment(owner.actor, { ...reply, requestId: randomUUID(), expectedVersion: 2, kind: "DECLINE" });
      expect((await read(owner)).total).toBe(0);
      expect((await read(partner)).total).toBe(1);
    }));

  it("suppresses stale claims after a role change and excludes expired trials before a worker runs", () =>
    runWithPracticeClock(start, async () => {
      const { partner, owner, observer, read, send, open } = await setup();
      const shift = await open({ eligibleIds: [partner.memberId, observer.memberId] });
      const trial = await open({ method: "CONSENT", title: "Later collection" });
      await send(partner, shift.caseId, 1, { kind: "CLAIM" });
      await send(partner, trial.caseId, 1, { kind: "RESPOND", choice: "BLOCK", evidence: "Last bus at 17:45" });
      expect((await read(partner)).items).toMatchObject([{ signal: "MINE", owner: partner.actor.user.displayName }]);
      expect((await read(owner)).items).toMatchObject([{ signal: "REVISE" }]);
      const board = await read(observer, team);
      expect(board.items).toMatchObject([{ signal: "BLOCKED" }, { signal: "COVERED" }]);
      expect(JSON.stringify(board)).not.toContain("Last bus");
      const where = { id: partner.memberId };
      await prisma.member.update({ where, data: { role: "FACILITATOR" } });
      await prisma.member.update({ where, data: { role: "CONTRIBUTOR" } });
      expect((await read(partner)).items).toMatchObject([{ id: trial.caseId, signal: "REVIEW" }]);
      expect((await read(observer)).items).toMatchObject([{ id: shift.caseId, signal: "CLAIM" }]);
      expect((await read(observer, team)).items).toMatchObject([
        { id: trial.caseId, signal: "REVIEW" }, { id: shift.caseId, signal: "VACANT", owner: null },
      ]);
      await runWithPracticeClock(endsAt, async () => {
        expect((await read(observer)).total).toBe(0);
        expect((await read(owner, team)).total).toBe(0);
      });
    }));

  it("denies other workspaces, agents, MCP sessions, disabled members and support identities", async () => {
    const { owner, observer, workspaceId, read } = await setup();
    const [outside] = await seedCommitmentOrganizations(["startup"]);
    await expect(read(outside.owner)).rejects.toMatchObject({ status: 403 });
    await expect(getMemberBrief({ kind: "agent", authProvider: "bootstrap", label: "test", workspaceIds: [workspaceId] },
      workspaceId, team)).rejects.toMatchObject({ status: 403 });
    await expect(runWithMcpOrigin({ kind: "agent", id: randomUUID(), workspaceId }, () => read(observer)))
      .rejects.toMatchObject({ status: 403 });
    await expect(getMemberBrief({ kind: "user", user: { ...owner.actor.user, isSupportAccount: true } },
      workspaceId, today)).rejects.toMatchObject({ status: 403 });
    await prisma.user.update({ where: { id: owner.actor.user.id }, data: { isSupportAccount: true } });
    await expect(read(owner, team)).rejects.toMatchObject({ status: 403 });
    await prisma.member.update({ where: { id: observer.memberId }, data: { isActive: false } });
    await expect(read(observer)).rejects.toMatchObject({ status: 403 });
  });

  it("excludes managed support even when the user has an active FULL grant and ordinary member credentials", () =>
    runWithPracticeClock(start, async () => {
      const { owner, partner, admin, workspaceId, read, open, offer, send } = await setup();
      const shift = await open();
      await offer();
      await prisma.workspaceSupportGrant.create({ data: {
        workspaceId, userId: partner.actor.user.id, grantedByUserId: admin.actor.user.id, role: "FULL",
      } });
      await expect(read(partner)).rejects.toMatchObject({ status: 403 });
      await expect(read(partner, team)).rejects.toMatchObject({ status: 403 });
      await expect(listPractices(partner.actor, workspaceId)).rejects.toMatchObject({ status: 403 });
      await expect(send(partner, shift.caseId, 1, { kind: "CLAIM" })).rejects.toMatchObject({ status: 403 });
      await expect(open()).rejects.toMatchObject({ status: 403 });
      expect((await read(owner)).items).toMatchObject([{ signal: "REVIEW" }, { signal: "PAUSED", peer: null }]);
    }));

  it("distinguishes duplicate labels without ever adding directory emails to a handoff", () =>
    runWithPracticeClock(start, async () => {
      const { owner, partner, observer, admin, workspaceId, read, open, send } = await setup();
      const names = [owner.actor.user.id, partner.actor.user.id];
      await prisma.user.updateMany({ where: { id: { in: names } }, data: { displayName: "Alex" } });
      await prisma.user.update({ where: { id: admin.actor.user.id }, data: { displayName: "   " } });
      await prisma.user.update({ where: { id: observer.actor.user.id }, data: { displayName: observer.actor.user.email } });
      const shift = await open();
      await send(partner, shift.caseId, 1, { kind: "CLAIM" });
      const [row] = (await read(observer, team)).items;
      expect(row).toMatchObject({ kind: "practice", lead: expect.stringMatching(/^Alex #/), owner: expect.stringMatching(/^Alex #/) });
      if (row.kind !== "practice") throw new Error("Expected a shift");
      expect(row.owner).not.toBe(row.lead);
      const directory = async () => {
        const board = await listPractices(observer.actor, workspaceId, { caseId: shift.caseId });
        expect(JSON.stringify(board.members)).not.toContain("@");
        return new Map(board.members.map(m => [m.id, m.name]));
      };
      const labels = await directory();
      expect(labels.get(owner.memberId)).toBe(row.lead);
      expect(labels.get(partner.memberId)).toBe(row.owner);
      expect(labels.get(admin.memberId)).toMatch(/^#[0-9a-f]{10}$/);
      expect(labels.get(observer.memberId)).toMatch(/^#[0-9a-f]{10}$/);
      await prisma.member.update({ where: { id: admin.memberId }, data: { isActive: false } });
      const remaining = await directory();
      expect(remaining.has(admin.memberId)).toBe(false);
      expect(remaining.get(observer.memberId)).toBe(labels.get(observer.memberId));
      expect((await read(observer, team)).items).toEqual([row]);
      await prisma.user.update({ where: { id: owner.actor.user.id }, data: { displayName: owner.actor.user.email } });
      expect(JSON.stringify(await read(observer, team))).not.toContain("@");
    }));

  it("keeps the same eligibility as Actions until a profile is named, and excludes system accounts", async () => {
    const { admin, owner, partner, observer, workspaceId, read } = await setup();
    for (const person of [admin, owner, partner, observer]) {
      await prisma.user.update({ where: { id: person.actor.user.id }, data: { displayName: null } });
    }
    await prisma.member.update({ where: { id: partner.memberId }, data: { kind: "SYSTEM" } });
    await prisma.user.update({ where: { id: owner.actor.user.id }, data: { email: `SUPPORT+${randomUUID()}@example.test` } });
    await prisma.user.update({ where: { id: observer.actor.user.id }, data: { displayName: "Example System" } });
    await expect(read(admin)).rejects.toMatchObject({ status: 403 });
    await expect(listPractices(admin.actor, workspaceId)).rejects.toMatchObject({ status: 403 });
    await prisma.user.update({ where: { id: admin.actor.user.id }, data: { displayName: "Teo" } });
    const board = await listPractices(admin.actor, workspaceId);
    expect(board.members.map(m => m.id)).toContain(admin.memberId);
    for (const person of [owner, partner, observer]) {
      expect(board.members.map(m => m.id)).not.toContain(person.memberId);
      await expect(read(person, team)).rejects.toMatchObject({ status: 403 });
    }
  });

  it("counts and ranks across source windows before slicing pages, including an older incoming reply", () =>
    runWithPracticeClock(start, async () => {
      const { owner, partner, workspaceId, read, offer, open } = await setup();
      const oldest = await offer();
      const outgoing = Array.from({ length: 101 }, (_, i) => ({
        workspaceId, actorMemberId: partner.memberId, ownerMemberId: partner.memberId, partnerMemberId: owner.memberId,
        kind: "OFFER" as const, title: "Request " + i, terms: "Pending", threadId: randomUUID(), version: 1,
        createdAt: new Date("2099-02-05T09:00:00Z"), requestId: randomUUID(),
      }));
      await prisma.commitmentTurn.createMany({ data: outgoing });
      for (let i = 0; i < 26; i++) await open({ title: "Shift " + i });
      const next = await open({ method: "CONSENT", title: "Location", endsAt: "2027-02-07T09:00:00.000Z" });
      const first = await read(partner);
      expect(first).toMatchObject({ page: 1, hasMore: true, total: 129 });
      expect(first.items).toHaveLength(20);
      expect(first.items.slice(0, 2)).toMatchObject([{ id: oldest.threadId, signal: "REPLY" }, { id: next.caseId, signal: "RESPOND" }]);
      const ids = first.items.map(item => item.id);
      for (let page = 2; page <= 7; page++) {
        const result = await read(partner, { ...today, page });
        expect(result.hasMore).toBe(page < 7);
        ids.push(...result.items.map(row => row.id));
      }
      expect(new Set(ids).size).toBe(129);
      expect(ids.slice(28).sort()).toEqual(outgoing.map(row => row.threadId).sort());
      const second = await read(partner, { ...team, page: 2 });
      expect(second).toMatchObject({ total: 27, hasMore: false });
      expect(second.items).toHaveLength(7);
    }));
});
