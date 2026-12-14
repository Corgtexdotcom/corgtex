// Local PostgreSQL rehearsal. No running worker, browser, external services or real accounts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "@corgtex/shared";
import {
  finalizeExpiredPractices, getCommitmentThread, listCommitments, listPractices,
  searchPractices, submitCommitment, submitPractice, updateAction,
  type PracticeSetup, type PracticeStep,
} from "@corgtex/domain";
import { spendingStatus } from "../apps/web/app/[locale]/workspaces/[workspaceId]/practices/find/spending";
import { readMemberDay } from "../apps/web/lib/member-day";
import { runWithPracticeClock } from "../packages/domain/src/practices";
import { checkCommitmentFixtureTarget, seedCommitmentOrganizations } from "../packages/domain/src/testing/commitment-fixtures";
import { checkDirectory, days, instant, type Schedule } from "./practices-quarter-checks";

type Group = Awaited<ReturnType<typeof seedCommitmentOrganizations>>[number];
type Person = Group["owner"];
type Event = { day: number; label: string; run: () => Promise<void> };
const where = { profile: "setup", day: 0, check: "local test database" };
const name = (person: Person) => {
  const label = person.actor.user.displayName;
  assert.ok(label);
  return label;
};

async function rehearse(group: Group) {
  const { workspaceId, profile, owner, partner, observer, admin, people } = group;
  const events: Event[] = [];
  const plans: Schedule[] = [];
  const stats = {
    profile, startingMembers: group.size, endingMembers: 0, daysChecked: 0, practiceWrites: 0,
    confirmedRefusals: 0, expiryReceipts: 0, activeRecordDays: 0, fallbackRecordDays: 0,
    daysPastDue: 0, actionsPublished: 0, spendingChecks: 0,
  };
  const at = (day: number, label: string, run: Event["run"]) => events.push({ day, label, run });
  const view = (person: Person, tab: "today" | "team") =>
    readMemberDay(person.actor, workspaceId, tab, { page: 1, work: 1 });
  const reject = async (operation: Promise<unknown>, code: string) => {
    await assert.rejects(operation, { code });
    stats.confirmedRefusals++;
  };
  const activate = async (person: Person, isActive: boolean) => {
    await prisma.member.update({ where: { workspaceId, id: person.memberId }, data: { isActive } });
    if (!isActive) await reject(searchPractices(person.actor, workspaceId, { query: "" }), "NOT_A_MEMBER");
  };

  // Keep the forecast separate from the product. A delayed expiry receipt must
  // never keep a mandate alive. All worker calls are scoped to this new workspace.
  function practice(openDay: number, expiryDay: number, eligible: Person[],
    setup: Omit<PracticeSetup, "endsAt" | "leadId" | "eligibleIds">, changes: Schedule["changes"]) {
    const caseId = randomUUID();
    let version = 0;
    plans.push({ caseId, fallback: setup.fallback, changes });
    const step = (day: number, who: Person, input: PracticeStep, refused?: string) =>
      at(day, setup.method + " " + input.kind + (refused ? " rejects " + refused : ""), async () => {
        const write = submitPractice(who.actor, workspaceId, {
          caseId, requestId: randomUUID(), expectedVersion: version, step: input,
        });
        if (refused) return reject(write, refused);
        const result = await write;
        assert.equal(result.version, ++version);
        stats.practiceWrites++;
      });
    step(openDay, admin, {
      ...setup, kind: "OPEN", endsAt: instant(expiryDay), leadId: owner.memberId,
      eligibleIds: eligible.map(p => p.memberId),
    });
    return step;
  }

  switch (profile) {
    case "startup": {
      const step = practice(1, 42, [partner], {
        method: "ADVICE", title: "Booking service", terms: "One offline export", source: "Budget delegation",
        fallback: "Keep the current booking form", ceilingCents: 30_000,
      }, [[1, "OPEN"], [12, "ACTIVE"], [42, "EXPIRED"]]);
      const quote = { kind: "QUOTE", recurring: false, evidence: "One-time export", amountCents: 27_000 } as const;
      step(2, owner, { ...quote, amountCents: 30_100 }, "OUT_OF_SCOPE");
      step(3, owner, { ...quote, recurring: true }, "OUT_OF_SCOPE");
      step(4, owner, quote);
      step(5, partner, { kind: "ADVISE", evidence: "Confirm the export format" });
      step(7, owner, { ...quote, amountCents: 29_500, evidence: "Revised export format" });
      step(8, owner, { kind: "DECIDE", evidence: "Rely on old advice" }, "INVALID_STATE");
      at(9, "fresh advice required", async () => {
        assert.equal((await view(partner, "today")).rows[0]?.signal, "ADVISE");
        const [record] = (await searchPractices(partner.actor, workspaceId, { query: "booking" })).items;
        assert.equal(spendingStatus(record, 29_500), "advise");
        stats.spendingChecks++;
      });
      step(11, partner, { kind: "ADVISE", evidence: "Revised format works" });
      at(11, "lead can record a decision", async () => {
        const [record] = (await searchPractices(owner.actor, workspaceId, { query: "booking" })).items;
        assert.equal(spendingStatus(record, 29_500), "decide");
        stats.spendingChecks++;
      });
      step(12, owner, { kind: "DECIDE", evidence: "One export approved" });
      at(13, "authorized cost", async () => {
        const [row] = (await view(observer, "team")).rows;
        assert.ok(row.kind === "practice" && row.amountCents === 29_500 && row.ceilingCents === 30_000);
      });
      break;
    }
    case "consultancy": {
      let threadId: string;
      let actionId: string;
      at(1, "private offer", async () => {
        ({ threadId } = await submitCommitment(owner.actor, {
          kind: "OFFER", requestId: randomUUID(), workspaceId, partnerMemberId: partner.memberId,
          title: "Review the delivery plan", terms: "Earlier proposal at noon",
        }));
      });
      at(3, "counteroffer", async () => {
        await submitCommitment(partner.actor, { kind: "COUNTER", requestId: randomUUID(), workspaceId,
          threadId, expectedVersion: 1, terms: "Deliver the review by January 26" });
        await reject(getCommitmentThread(observer.actor, workspaceId, threadId), "NOT_FOUND");
        assert.equal((await view(observer, "team")).workTotal, 0);
      });
      at(8, "acceptance and retry", async () => {
        const command = { kind: "ACCEPT", requestId: randomUUID(), workspaceId, threadId, expectedVersion: 2 } as const;
        await reject(submitCommitment(partner.actor, { ...command, expectedVersion: 1 }), "VERSION_CONFLICT");
        const accepted = await submitCommitment(owner.actor, command);
        assert.ok(accepted.actionId);
        actionId = accepted.actionId;
        assert.equal((await submitCommitment(owner.actor, command)).actionId, actionId);
        assert.equal(await prisma.action.count({ where: { workspaceId } }), 1);
        stats.actionsPublished++;
      });
      // Commitment terms are free text. A human sets the actual due date on the Action.
      at(12, "schedule accepted work", async () => {
        await updateAction(owner.actor, { workspaceId, actionId, dueAt: new Date(instant(26)), expectedVersion: 1 });
      });
      at(30, "late delivery", async () => {
        await updateAction(owner.actor, { workspaceId, actionId, status: "COMPLETED", completedVia: "Delivered the review" });
      });
      at(45, "second offer", async () => {
        ({ threadId } = await submitCommitment(owner.actor, {
          workspaceId, kind: "OFFER", requestId: randomUUID(), partnerMemberId: partner.memberId,
          title: "Second review", terms: "Check again in April",
        }));
      });
      at(50, "peer unavailable", async () => {
        await activate(partner, false);
        assert.equal((await view(owner, "today")).rows[0]?.signal, "PAUSED");
      });
      at(55, "withdraw while paused", async () => {
        await submitCommitment(owner.actor, { workspaceId, threadId, kind: "WITHDRAW", requestId: randomUUID(), expectedVersion: 1 });
      });
      at(56, "return without assignment", async () => {
        await activate(partner, true);
        assert.equal((await view(partner, "today")).total, 0);
      });
      for (let day = 1; day <= days; day++) {
        at(day, "private thread status", async () => {
          const latest = (await listCommitments(owner.actor, workspaceId)).items.find(t => t.threadId === threadId);
          assert.equal(latest?.kind, day < 3 ? "OFFER" : day < 8 ? "COUNTER" : day < 45 ? "ACCEPT" : day < 55 ? "OFFER" : "WITHDRAW");
          if ((day >= 8 && day <= 30) || [1, 45, 55, 90].includes(day)) {
            const team = await view(observer, "team");
            assert.doesNotMatch(JSON.stringify(team), /Earlier proposal|Second review|Check again in April|threadId/);
            assert.equal(team.workTotal, day >= 8 && day < 30 ? 1 : 0);
            if (team.workTotal) {
              const [task] = team.tasks;
              assert.equal(task.id, actionId);
              assert.equal(task.owner, name(owner));
              assert.equal(task.due, day < 12 ? null : instant(26));
              if (task.due && task.due < team.now) stats.daysPastDue++;
            }
          }
        });
      }
      at(90, "one published action resolved late", async () => {
        assert.equal(stats.daysPastDue, 3);
        assert.equal(await prisma.action.count({ where: { workspaceId } }), 1);
        assert.equal((await prisma.action.findUniqueOrThrow({ where: { workspaceId, id: actionId } })).status, "COMPLETED");
      });
      break;
    }
    case "factory": {
      const step = practice(1, 63, [partner, observer], {
        method: "SHIFT", title: "Packing cover", terms: "Cover the evening line", source: "Training roster",
        fallback: "Pause the evening line",
      }, [[1, "OPEN"], [3, "ACTIVE", name(partner)], [28, "OPEN"], [35, "ACTIVE", name(observer)], [63, "EXPIRED"]]);
      step(3, partner, { kind: "CLAIM" });
      at(28, "claimant departs", () => activate(partner, false));
      at(32, "claimant returns", () => activate(partner, true));
      step(33, partner, { kind: "CLAIM" }, "FORBIDDEN");
      step(35, observer, { kind: "CLAIM" });
      at(36, "replacement sees responsibility", async () => {
        assert.equal((await view(observer, "today")).rows[0]?.signal, "MINE");
      });
      break;
    }
    case "cooperative": {
      const step = practice(1, 49, [partner, observer], {
        method: "CONSENT", title: "Pickup trial", terms: "Move to 18:00", source: "Access meeting",
        fallback: "Collect at 17:00",
      }, [[1, "OPEN"], [21, "ACTIVE"], [49, "EXPIRED"]]);
      const yes = { kind: "RESPOND", choice: "YES", evidence: "Staffed" } as const;
      step(6, partner, yes);
      step(9, observer, { kind: "RESPOND", choice: "BLOCK", evidence: "Last bus at 17:45" });
      step(12, owner, { kind: "DECIDE", evidence: "Proceed despite objection" }, "INVALID_STATE");
      step(15, owner, { kind: "REVISE", terms: "17:00 to 18:30", evidence: "Retain the earlier slot" });
      step(17, observer, { ...yes, evidence: "Earlier slot works" });
      step(18, owner, { kind: "DECIDE", evidence: "Count earlier vote" }, "INVALID_STATE");
      step(20, partner, yes);
      step(21, owner, { kind: "DECIDE", evidence: "Four weeks with both windows" });
      at(49, "automatic fallback before receipt", async () => {
        assert.equal((await view(admin, "team")).total, 0);
        const [trial] = (await listPractices(admin.actor, workspaceId)).items;
        assert.ok(trial.events.some(e => e.step.kind === "RESPOND" && e.step.choice === "BLOCK"));
        assert.equal(trial.state.terms, "17:00 to 18:30");
        assert.equal(trial.events.some(e => e.step.kind === "EXPIRE"), false);
      });
      break;
    }
    case "community": {
      const newcomer: Person = { memberId: randomUUID(), actor: { kind: "user", user: {
        id: randomUUID(), displayName: "Rowan Hill", email: "new-" + workspaceId + "@example.test",
      } } };
      const desk = { method: "SHIFT", title: "Repair desk", terms: "One session", source: "Training roster", fallback: "Close the desk" } as const;
      const first = practice(1, 30, [partner], desk, [[1, "OPEN"], [30, "EXPIRED"]]);
      first(2, partner, { kind: "PASS" });
      at(22, "new member joins", async () => {
        const user = newcomer.actor.user;
        await prisma.member.create({ data: { id: newcomer.memberId, workspace: { connect: { id: workspaceId } },
          kind: "HUMAN", role: "CONTRIBUTOR", joinedAt: new Date(instant(22)), isActive: true,
          user: { create: { id: user.id, email: user.email, displayName: user.displayName, passwordHash: "disabled$commitment-fixture" } },
        } });
        assert.equal((await view(newcomer, "today")).total, 0);
      });
      first(23, newcomer, { kind: "CLAIM" }, "FORBIDDEN");
      const second = practice(31, 90, [newcomer, observer], { ...desk, source: "Updated training roster" },
        [[31, "OPEN"], [45, "ACTIVE", name(newcomer)], [54, "OPEN"], [63, "ACTIVE", name(observer)], [90, "EXPIRED"]]);
      second(45, newcomer, { kind: "CLAIM" });
      second(54, newcomer, { kind: "RELEASE" });
      second(63, observer, { kind: "CLAIM" });
      break;
    }
    case "federation": {
      const delegates = people.slice(1, 1 + group.teamCount);
      const last = delegates.at(-1)!;
      const setup = { method: "BALLOT", rule: "NO_BLOCK", title: "Trail markers", terms: "Paint only",
        source: "Chapter charter", fallback: "Keep existing signs" } as const;
      const step = practice(1, 85, delegates, setup, [[1, "OPEN"], [33, "REVIEW"], [40, "STOPPED"]]);
      const yes = { kind: "RESPOND", choice: "YES", evidence: "Visible on the chapter route" } as const;
      const block = { kind: "RESPOND", choice: "BLOCK", evidence: "Tactile markers required" } as const;
      for (const person of delegates.slice(0, -1)) step(10, person, yes);
      step(15, owner, { kind: "DECIDE", evidence: "Ignore missing seat" }, "INVALID_STATE");
      step(28, last, block);
      at(33, "delegate leaves", () => activate(last, false));
      at(36, "delegate returns", () => activate(last, true));
      step(37, owner, { kind: "DECIDE", evidence: "Reuse earlier electorate" }, "INVALID_STATE");
      step(40, admin, { kind: "STOP", evidence: "Reconfirm all seats" });
      const repeat = practice(55, 90, delegates, setup, [[55, "OPEN"], [85, "DECLINED"]]);
      for (const person of delegates.slice(0, -1)) repeat(69, person, yes);
      repeat(74, last, block);
      at(75, "objection visible", async () => assert.equal((await view(admin, "team")).rows[0]?.signal, "BLOCKED"));
      repeat(85, owner, { kind: "DECIDE", evidence: "The adopted rule preserves the block" });
    }
  }

  for (let day = 1; day <= days; day++) {
    where.day = day;
    await runWithPracticeClock(instant(day), async () => {
      for (const event of events.filter(event => event.day === day)) {
        where.check = event.label;
        await event.run();
      }
      if (plans.length) {
        where.check = "directory forecast";
        const result = await searchPractices(admin.actor, workspaceId, { query: "" });
        checkDirectory(day, plans, result);
        if (profile === "startup") {
          where.check = "spending status for €295 and €500";
          const expected = day < 4 ? "quote" : day < 7 ? "requote" : day < 12 ? "pending"
            : day < 42 ? "recorded" : "inactive";
          assert.equal(spendingStatus(result.items[0], 29_500), expected);
          assert.equal(spendingStatus(result.items[0], 50_000), day < 42 ? "over" : "inactive");
          stats.spendingChecks += 2;
        }
        stats.activeRecordDays += result.activeTotal;
        stats.fallbackRecordDays += result.total - result.activeTotal;
        // A worker may arrive days late or run twice. Check reads first.
        if (day % 7 === 0 || day === days) {
          where.check = "expiry and duplicate retry";
          const due = result.items.filter(item => item.phase === "EXPIRED").length - stats.expiryReceipts;
          assert.equal(await finalizeExpiredPractices(25, workspaceId), due);
          assert.equal(await finalizeExpiredPractices(25, workspaceId), 0);
          stats.expiryReceipts += due;
        }
      }
      stats.daysChecked++;
    });
  }
  where.check = "quarter totals";
  assert.equal(stats.daysChecked, days);
  stats.endingMembers = await prisma.member.count({ where: { workspaceId, isActive: true } });
  assert.equal(stats.endingMembers, group.size + Number(profile === "community"));
  assert.equal(await prisma.practiceTurn.count({ where: { workspaceId } }), stats.practiceWrites + stats.expiryReceipts);
  return stats;
}

async function run() {
  where.check = "seed fictional organizations";
  const groups = await seedCommitmentOrganizations();
  assert.deepEqual(groups.map(group => group.profile).sort(),
    ["community", "consultancy", "cooperative", "factory", "federation", "startup"]);
  const results = [];
  for (const group of groups) {
    where.profile = group.profile;
    where.day = 0;
    where.check = "configure scenario";
    results.push(await rehearse(group));
  }
  console.log(JSON.stringify({
    ok: true, from: instant(1), through: instant(days), days,
    organizationDays: results.reduce((total, group) => total + group.daysChecked, 0), results,
  }));
}

async function main() {
  checkCommitmentFixtureTarget();
  where.check = "fake model provider";
  assert.equal(process.env.MODEL_PROVIDER, "fake");
  for (const flag of ["CORGTEX_MEMBER_HOME", "CORGTEX_PRACTICES", "CORGTEX_COMMITMENTS"]) {
    where.check = flag;
    assert.equal(process.env[flag], "1");
  }
  try {
    await run();
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(error => {
  // Avoid leaking raw query data, generated IDs and connection strings.
  const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,50}$/.test(error.code) ? error.code : "REHEARSAL_FAILED";
  const condition = where.check === "directory forecast" && error instanceof assert.AssertionError
    && !error.generatedMessage && /^[a-z ]{1,40}$/.test(error.message) ? error.message : undefined;
  console.error(JSON.stringify({ ok: false, ...where, code, condition }));
  process.exitCode = 1;
});
