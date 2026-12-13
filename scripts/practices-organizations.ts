// Replay the member views under six different working arrangements. No browser or worker needed.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "@corgtex/shared";
import { createAction, listPractices, searchPractices, submitCommitment, submitPractice,
  type PracticeSearchItem, type PracticeStep } from "@corgtex/domain";
import { runWithPracticeClock } from "../packages/domain/src/practices";
import { checkCommitmentFixtureTarget, seedCommitmentOrganizations } from "../packages/domain/src/testing/commitment-fixtures";
import { readMemberDay } from "../apps/web/lib/member-day";

const start = "2027-03-01T09:00:00.000Z";
const endsAt = "2027-03-29T09:00:00.000Z";
type Organization = Awaited<ReturnType<typeof seedCommitmentOrganizations>>[number];

async function exercise(group: Organization) {
  const { workspaceId, profile, owner, partner, observer, admin, people } = group;
  const caseId = randomUUID();
  let version = 0;
  const record = async (who: typeof owner, step: PracticeStep) => {
    const result = await submitPractice(who.actor, workspaceId, {
      caseId, requestId: randomUUID(), expectedVersion: version, step,
    });
    assert.equal(result.version, ++version);
  };
  const open = { kind: "OPEN", endsAt, leadId: owner.memberId } as const;
  const day = (who: typeof owner, view: "today" | "team" = "today") =>
    readMemberDay(who.actor, workspaceId, view, { page: 1, work: 1 });
  const signal = async (who: typeof owner, expected: string | null, view: "today" | "team" = "today") => {
    const { rows, total } = await day(who, view);
    assert.equal(total, expected ? 1 : 0, profile + " · unexpected count on " + view);
    assert.equal(rows[0]?.signal ?? null, expected, profile + " · expected " + expected + " on " + view);
    assert.doesNotMatch(JSON.stringify(rows), /@example\.test|requestId|eligibleIds/);
  };
  // Some fixtures give the usual observer a seat. Use a member outside the
  // decision for comparison. Each studio has one matching practice or none.
  type Signal = PracticeSearchItem["signal"];
  const parity = async (query: string, participant: typeof owner, expected: Signal, visible: Signal = null) => {
    for (const [who, hint] of [[participant, expected], [people[people.length - 2], visible]] as const) {
      const board = await listPractices(who.actor, workspaceId);
      const found = await searchPractices(who.actor, workspaceId, { query });
      assert.equal(found.now, board.now);
      assert.equal(board.items.length, version ? 1 : 0);
      assert.equal(found.total, board.items.length);
      assert.equal(found.hasMore, false);
      assert.equal(found.activeTotal, board.items.filter(row => row.state.phase === "ACTIVE").length);
      assert.deepEqual(found.items.map(row => row.caseId), board.items.map(row => row.caseId));
      assert.doesNotMatch(JSON.stringify(found.items), /@example\.test|"(requestId|eligibleIds|decisions|advice|threadId)":/);
      for (const hit of found.items) {
        const [linked] = (await listPractices(who.actor, workspaceId, { caseId: hit.caseId })).items;
        assert.equal(hit.version, linked.version);
        assert.equal(hit.phase, linked.state.phase);
        assert.equal(hit.applies, linked.state.phase === "ACTIVE" ? "TERMS" : "FALLBACK");
        assert.equal(hit.terms, linked.state.terms);
        assert.equal(hit.fallback, linked.state.fallback);
        assert.equal(hit.signal, hint);
      }
    }
  };
  switch (profile) {
    case "startup": {
      await record(admin, { ...open, method: "ADVICE", eligibleIds: [partner.memberId], ceilingCents: 30_000,
        title: "Booking widget", terms: "One month only", source: "Budget meeting", fallback: "Keep the existing form" });
      await signal(owner, "QUOTE");
      const quote = { kind: "QUOTE", evidence: "Vendor quote", recurring: false } as const;
      await assert.rejects(record(owner, { ...quote, amountCents: 30_100 }), { code: "OUT_OF_SCOPE" });
      await record(owner, { ...quote, amountCents: 27_000 });
      await signal(partner, "ADVISE");
      await parity("booking meeting", partner, "ADVISE");
      await signal(owner, null);
      await record(partner, { kind: "ADVISE", evidence: "Check export before cancelling" });
      await signal(owner, "DECIDE");
      await record(owner, { kind: "DECIDE", evidence: "One month, export checked" });
      await signal(observer, "ACTIVE", "team");
      return "Over-limit quote refused, advice before decision";
    }
    case "consultancy": {
      await createAction(owner.actor, { workspaceId, title: "Wednesday handoff", bodyMd: "Keep 10:00 UTC",
        assigneeMemberId: owner.memberId, isPrivate: false });
      const send = { workspaceId, requestId: randomUUID() };
      const { threadId } = await submitCommitment(owner.actor, { ...send, kind: "OFFER",
        title: "Private review", terms: "Friday morning", partnerMemberId: partner.memberId });
      const reply = { workspaceId, threadId };
      await submitCommitment(partner.actor, { ...reply, requestId: randomUUID(), expectedVersion: 1, kind: "COUNTER", terms: "Friday evening" });
      await signal(owner, "REPLY");
      await parity("Friday", owner, null);
      await signal(admin, null, "team");
      await submitCommitment(owner.actor, { ...reply, requestId: randomUUID(), expectedVersion: 2, kind: "DECLINE" });
      await signal(partner, null);
      const shared = await day(observer, "team");
      assert.deepEqual(shared.tasks.map(t => t.title), ["Wednesday handoff"]);
      assert.doesNotMatch(JSON.stringify(shared), /Friday|Private review/);
      return "Counteroffer declined, Wednesday intact";
    }
    case "factory":
    case "community": {
      const factory = profile === "factory";
      await record(admin, { ...open, method: "SHIFT", title: factory ? "Packing cover" : "Repair desk",
        terms: "One session", source: "Training roster", fallback: "Leave closed", eligibleIds: [partner.memberId, observer.memberId] });
      await signal(partner, "CLAIM");
      await record(partner, { kind: "PASS" });
      await signal(partner, null);
      await signal(owner, "VACANT", "team");
      await signal(observer, "CLAIM");
      await record(observer, { kind: "CLAIM" });
      await signal(observer, "MINE");
      await parity("training closed", observer, "MINE");
      await signal(partner, "COVERED", "team");
      if (factory) {
        await prisma.member.update({ where: { id: observer.memberId, workspaceId }, data: { isActive: false } });
        await assert.rejects(searchPractices(observer.actor, workspaceId, { query: "packing" }), { status: 403 });
        await parity("packing", partner, null);
        await signal(partner, "VACANT", "team");
        return "Claimant left, slot reopened";
      }
      await record(observer, { kind: "RELEASE" });
      await parity("repair desk", observer, "CLAIM");
      await signal(partner, "VACANT", "team");
      return "Pass, volunteer and release kept distinct";
    }
    case "cooperative": {
      const seats = [partner, observer];
      await record(admin, { ...open, method: "CONSENT", eligibleIds: seats.map(s => s.memberId),
        title: "Pickup trial", terms: "Collect at 18:00", source: "Access meeting", fallback: "Collect at 17:00" });
      await record(partner, { kind: "RESPOND", choice: "YES", evidence: "Team staffed" });
      await record(observer, { kind: "RESPOND", choice: "BLOCK", evidence: "Last bus at 17:45" });
      await signal(owner, "REVISE");
      await record(owner, { kind: "REVISE", terms: "17:00 to 18:30", evidence: "Allow pickup before bus" });
      for (const seat of seats) {
        await signal(seat, "RESPOND");
        await record(seat, { kind: "RESPOND", choice: "YES", evidence: "The earlier start works" });
      }
      await signal(owner, "DECIDE");
      await record(owner, { kind: "DECIDE", evidence: "Try for four weeks" });
      await signal(admin, "ACTIVE", "team");
      await parity("pickup 17:00", partner, null);
      await runWithPracticeClock(endsAt, async () => {
        await parity("pickup 17:00", partner, null);
        await signal(admin, null, "team");
        const { state } = (await listPractices(admin.actor, workspaceId, { caseId })).items[0];
        assert.equal(state.phase, "EXPIRED");
        assert.equal(state.fallback, "Collect at 17:00");
      });
      return "Fresh consent, fallback at the exact deadline";
    }
    case "federation": {
      const delegates = people.slice(1, 1 + group.teamCount);
      await record(admin, { ...open, method: "BALLOT", eligibleIds: delegates.map(p => p.memberId), rule: "NO_BLOCK",
        title: "Shared trail marker", terms: "Paint only", source: "Chapter charter", fallback: "Keep existing signs" });
      for (const seat of delegates.slice(0, -1)) {
        await record(seat, { kind: "RESPOND", choice: "YES", evidence: "Visible on our route" });
      }
      await signal(owner, null);
      const last = delegates[delegates.length - 1];
      await signal(last, "RESPOND");
      await parity("trail signs", last, "RESPOND");
      await record(last, { kind: "RESPOND", choice: "BLOCK", evidence: "The final section needs tactile signs" });
      await signal(owner, "BLOCKED");
      await signal(admin, "BLOCKED", "team");
      await parity("trail signs", last, "BLOCKED", "BLOCKED");
      return "Five yes votes, sixth delegate's block preserved";
    }
  }
}

async function run() {
  checkCommitmentFixtureTarget();
  assert.equal(process.env.MODEL_PROVIDER, "fake");
  for (const key of ["CORGTEX_MEMBER_HOME", "CORGTEX_PRACTICES", "CORGTEX_COMMITMENTS"]) assert.equal(process.env[key], "1");
  const groups = await seedCommitmentOrganizations();
  assert.equal(groups.length, 6);
  for (const group of groups) {
    const outcome = await runWithPracticeClock(start, () => exercise(group));
    console.log([group.profile, group.size, group.teamCount, outcome].join(" · "));
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
