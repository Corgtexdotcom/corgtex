import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@corgtex/shared";
import { practiceOutcome, previewRule } from "./practice-preview";
import type { PracticeSetup, PracticeStep } from "./practice-types";
import { finalizeExpiredPractices, listPractices, runWithPracticeClock, submitPractice } from "./practices";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";

type Team = Awaited<ReturnType<typeof seedCommitmentOrganizations>>[number];
const start = "2027-03-01T09:00:00.000Z";
const end = "2027-03-29T09:00:00.000Z";
let teams: Team[];

function scenario(profile: Team["profile"]) {
  const team = teams.find(t => t.profile === profile)!;
  const { workspaceId, admin, owner, partner, observer } = team;
  const caseId = randomUUID();
  const send = (person: Team["owner"], expectedVersion: number, step: PracticeStep, requestId = randomUUID()) =>
    submitPractice(person.actor, workspaceId, { caseId, requestId, expectedVersion, step });
  const opening = (setup: Partial<PracticeSetup> = {}): PracticeStep => ({
    kind: "OPEN", method: "SHIFT", title: "Saturday repair table", terms: "Saturday 10–12 UTC",
    source: "Workshop rota agreement", fallback: "Leave the repair table closed",
    leadId: owner.memberId, eligibleIds: [partner.memberId], endsAt: end, ...setup,
  });
  const open = (setup?: Partial<PracticeSetup>) => send(admin, 0, opening(setup));
  const read = async (person = observer) => {
    const { items } = await listPractices(person.actor, workspaceId, { caseId });
    expect(items).toHaveLength(1);
    return items[0];
  };
  const count = () => prisma.practiceTurn.count({ where: { workspaceId, caseId } });
  return { ...team, caseId, send, opening, open, read, count };
}

describe("workspace practices under a fixed clock", () => {
  beforeAll(async () => { teams = await seedCommitmentOrganizations(); });

  it("keeps a volunteer slot vacant after a pass, release or stop", () => runWithPracticeClock(start, async () => {
    const { owner, partner, observer, admin, send, open, read, count } = scenario("community");
    await open();
    await expect(send(observer, 1, { kind: "CLAIM" })).rejects.toMatchObject({ status: 403 });
    await send(partner, 1, { kind: "PASS" });
    const vacant = await read();
    expect(vacant.state).toMatchObject({ phase: "OPEN", passed: [partner.memberId] });
    expect(vacant.state.ownerId).toBeUndefined();
    await send(partner, 2, { kind: "CLAIM" });
    await expect(send(owner, 3, { kind: "RELEASE" })).rejects.toMatchObject({ status: 403 });
    await send(partner, 3, { kind: "RELEASE" });
    expect((await read()).state.ownerId).toBeUndefined();
    await send(admin, 4, { kind: "STOP", evidence: "Workshop closed for repairs" });
    await expect(send(partner, 5, { kind: "CLAIM" })).rejects.toMatchObject({ status: 409 });
    expect((await read()).state.phase).toBe("STOPPED");
    expect(await count()).toBe(5);
  }));

  it("allows one dispatch volunteer to win a race and never revives a revoked qualification", () => runWithPracticeClock(start, async () => {
    const { owner, partner, observer, workspaceId, open, send, read, count } = scenario("factory");
    await open({
      title: "Extra dispatch", terms: "One qualified packer for Thursday", source: "Packing team shift rule",
      fallback: "Use the regular dispatch crew", eligibleIds: [partner.memberId, observer.memberId],
    });
    const results = await Promise.allSettled([partner, observer].map(person => send(person, 1, { kind: "CLAIM" })));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "VERSION_CONFLICT" } });
    const [winner, other] = results[0].status === "fulfilled" ? [partner, observer] : [observer, partner];
    expect((await read(owner)).state).toMatchObject({ phase: "ACTIVE", ownerId: winner.memberId });
    const where = { id: winner.memberId };
    await prisma.member.update({ where, data: { isActive: false } });
    await expect(listPractices(winner.actor, workspaceId)).rejects.toMatchObject({ status: 403 });
    await prisma.member.update({ where, data: { isActive: true } });
    const reopened = await read(owner);
    expect(reopened.state.phase).toBe("OPEN");
    expect(reopened.state.ownerId).toBeUndefined();
    await expect(send(winner, 2, { kind: "CLAIM" })).rejects.toMatchObject({ status: 403 });
    await send(other, 2, { kind: "CLAIM" });
    expect((await read(owner)).state.ownerId).toBe(other.memberId);
    expect(await count()).toBe(3);
  }));

  it("records a single advised decision within a one-time €300 mandate", () => runWithPracticeClock(start, async () => {
    const { owner, partner, send, open, read, count } = scenario("startup");
    await open({
      method: "ADVICE", title: "Booking trial", terms: "One month only", ceilingCents: 30_000,
      source: "Reversible experiments agreement", fallback: "Return to the existing calendar",
    });
    const quote = { kind: "QUOTE" as const, amountCents: 27_000, recurring: false, evidence: "Fixed price offer" };
    for (const invalid of [{ amountCents: 30_100 }, { amountCents: 1, recurring: true }]) {
      await expect(send(owner, 1, { ...quote, ...invalid })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    }
    await expect(send(owner, 1, { ...quote, amountCents: 1.5 })).rejects.toMatchObject({ status: 400 });
    const decide = { kind: "DECIDE" as const, evidence: "The supplier confirmed cancellation at month end" };
    await send(owner, 1, quote);
    await expect(send(owner, 2, decide)).rejects.toMatchObject({ status: 409 });
    await send(partner, 2, { kind: "ADVISE", evidence: "Check cancellation before starting" });
    await expect(send(owner, 3, { ...decide, evidence: " " })).rejects.toMatchObject({ status: 400 });
    const key = randomUUID();
    const [first, retry] = await Promise.all([send(owner, 3, decide, key), send(owner, 3, decide, key)]);
    expect(first).toEqual(retry);
    expect(first.version).toBe(4);
    await expect(send(owner, 3, { ...decide, evidence: "Altered reason" }, key))
      .rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    const record = await read();
    expect(record.state).toMatchObject({
      phase: "ACTIVE", amountCents: 27_000, ceilingCents: 30_000, leadId: owner.memberId,
      advice: { [partner.memberId]: "Check cancellation before starting" },
    });
    expect(record.events.map(event => event.step.kind)).toEqual(["OPEN", "QUOTE", "ADVISE", "DECIDE"]);
    expect(record.events.at(-1)).toMatchObject({ actorId: owner.memberId, step: decide });
    expect(await count()).toBe(4);
  }));

  it("preserves the bus objection, requires renewed consent and restores the fallback at expiry", async () => {
    const { owner, partner, people, workspaceId, open, send, read, count } = scenario("cooperative");
    const transport = people[2];
    const objection = { kind: "RESPOND" as const, choice: "BLOCK" as const, evidence: "The last bus leaves at 17:15" };
    const assent = { kind: "RESPOND" as const, choice: "YES" as const, evidence: "The team can cover this window" };
    const revision = { kind: "REVISE" as const, terms: "16:00–17:00 and 18:00–19:00 UTC", evidence: "Retain the early pickup" };
    const decision = { kind: "DECIDE" as const, evidence: "Both delegates support a four-week trial" };
    const fallback = "Return to 16:00–17:00 UTC only";
    await runWithPracticeClock(start, async () => {
      await open({
        method: "CONSENT", title: "Pickup trial", source: "Member access agreement", fallback,
        terms: "18:00–19:00 UTC only", eligibleIds: [partner.memberId, transport.memberId],
      });
      await send(partner, 1, assent);
      await send(transport, 2, objection);
      await expect(send(owner, 3, decision)).rejects.toMatchObject({ status: 409 });
      await send(owner, 3, revision);
      expect((await read()).state.decisions).toEqual({});
      await send(transport, 4, assent);
      await expect(send(owner, 5, decision)).rejects.toMatchObject({ status: 409 });
      await send(partner, 5, assent);
      await send(owner, 6, decision);
    });
    await runWithPracticeClock("2027-03-29T08:59:59.999Z", async () => {
      expect(await finalizeExpiredPractices(25, workspaceId)).toBe(0);
      expect((await read()).state.phase).toBe("ACTIVE");
    });
    await runWithPracticeClock(end, async () => {
      expect((await read()).state.phase).toBe("EXPIRED");
      await expect(send(owner, 7, decision)).rejects.toMatchObject({ status: 409 });
      expect(await finalizeExpiredPractices(25, workspaceId)).toBe(1);
      expect(await finalizeExpiredPractices(25, workspaceId)).toBe(0);
      const handoff = await read();
      expect(handoff.state).toMatchObject({
        phase: "EXPIRED", terms: revision.terms, fallback, endsAt: end, eligibleIds: [partner.memberId, transport.memberId],
      });
      expect(handoff.events[2]).toMatchObject({ actorId: transport.memberId, step: objection });
      expect(handoff.events[3]).toMatchObject({ actorId: owner.memberId, step: revision });
      expect(handoff.events.at(-1)?.step.kind).toBe("EXPIRE");
      expect(await count()).toBe(8);
    });
  });

  it("never treats a silent chapter or incompatible block as a binding majority", () => runWithPracticeClock(start, async () => {
    const { owner, people, open, send, read, count } = scenario("federation");
    const delegates = people.slice(1, 7);
    await open({
      method: "BALLOT", title: "Shared trail markers", terms: "Adopt the yellow route marker",
      source: "Chapter council charter", fallback: "Keep each chapter's current signs",
      eligibleIds: delegates.map(p => p.memberId), rule: "MAJORITY",
    });
    const result = { kind: "DECIDE" as const, evidence: "Chapter roll call" };
    for (const [index, person] of delegates.slice(0, 5).entries()) {
      await send(person, index + 1, { kind: "RESPOND", choice: "YES", evidence: "Chapter consulted" });
    }
    expect(practiceOutcome((await read()).state)).toBe("REVIEW");
    await expect(send(owner, 6, result)).rejects.toMatchObject({ status: 409 });
    await send(delegates[5], 6, { kind: "RESPOND", choice: "BLOCK", evidence: "Conflict with existing signs" });
    const { state } = await read();
    const votes = state.eligibleIds.map(id => state.decisions[id]);
    expect(previewRule("NO_BLOCK", votes)).toBe("UNMET");
    expect(previewRule("MAJORITY", votes)).toBe("REVIEW");
    await expect(send(owner, 7, result)).rejects.toMatchObject({ status: 409 });
    expect((await read()).state).toMatchObject({ phase: "OPEN", rule: "MAJORITY", decisions: { [delegates[5].memberId]: "BLOCK" } });
    expect(await count()).toBe(7);
  }));

  it("paginates simultaneous review shifts and revokes a mandate after a role change", () => runWithPracticeClock(start, async () => {
    const { owner, partner, admin, workspaceId, caseId, open, opening, send } = scenario("consultancy");
    const outsider = scenario("startup").owner;
    await expect(send(owner, 0, opening())).rejects.toMatchObject({ status: 403 });
    await expect(send(outsider, 0, opening())).rejects.toMatchObject({ status: 403 });
    await expect(open({ eligibleIds: [outsider.memberId] })).rejects.toMatchObject({ status: 403 });
    await expect(open({ source: " " })).rejects.toMatchObject({ status: 400 });
    const review = {
      title: "Proposal review", source: "Delivery team agreement",
      terms: "Friday 12:00–14:00 UTC", fallback: "Keep the existing Wednesday handoff",
    };
    await open(review);
    await expect(listPractices(outsider.actor, workspaceId, { caseId })).rejects.toMatchObject({ status: 403 });
    await send(partner, 1, { kind: "CLAIM" });
    const ids = [caseId];
    for (let i = 0; i < 20; i++) {
      const next = scenario("consultancy");
      await next.open({ ...review, title: `Review session ${i + 1}` });
      ids.push(next.caseId);
    }
    const first = await listPractices(admin.actor, workspaceId);
    const unseen = ids.find(id => !first.items.some(item => item.caseId === id))!;
    expect(first.through).toBe(first.items[0].caseId);
    await runWithPracticeClock("2027-03-02T09:00:00.000Z", async () => {
      await submitPractice(admin.actor, workspaceId, {
        caseId: unseen, expectedVersion: unseen === caseId ? 2 : 1, requestId: randomUUID(),
        step: { kind: "STOP", evidence: "Session cancelled" },
      });
      await scenario("consultancy").open();
    });
    const second = await listPractices(admin.actor, workspaceId, { page: 2, through: first.through });
    expect(second.items[0]).toMatchObject({ caseId: unseen, state: { phase: "STOPPED" } });
    await expect(listPractices(admin.actor, workspaceId, { through: randomUUID() })).rejects.toMatchObject({ status: 404 });
    expect(first.items).toHaveLength(20);
    expect(first.hasMore).toBe(true);
    expect(second.hasMore).toBe(false);
    expect([...first.items, ...second.items].map(item => item.caseId).sort()).toEqual(ids.sort());
    // All original openings share a timestamp. The UUID tie-breaker can put
    // the first claimed shift on page two, where we explicitly stopped it.
    const ongoing = scenario("consultancy");
    await ongoing.open(review);
    await ongoing.send(partner, 1, { kind: "CLAIM" });
    expect((await ongoing.read()).state.phase).toBe("ACTIVE");
    const where = { id: owner.memberId };
    await prisma.member.update({ where, data: { role: "FACILITATOR" } });
    await prisma.member.update({ where, data: { role: "CONTRIBUTOR" } });
    expect((await ongoing.read()).state.phase).toBe("REVIEW");
    const stopped = await listPractices(admin.actor, workspaceId, { caseId: unseen });
    expect(stopped.items[0].state.phase).toBe("STOPPED");
  }));
});
