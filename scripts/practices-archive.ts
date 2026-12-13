// Local correctness rehearsal. Timings describe two domain readers, not production load.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "@corgtex/shared";
import { searchPractices, submitPractice, type PracticeSearchItem } from "@corgtex/domain";
import { runWithPracticeClock } from "../packages/domain/src/practices";
import { checkCommitmentFixtureTarget, seedCommitmentOrganizations } from "../packages/domain/src/testing/commitment-fixtures";

const now = "2027-03-01T09:00:00.000Z";
const endsAt = "2027-03-29T09:00:00.000Z";
const query = "cafe north";
const id = (n: number) => "20000000-0000-4000-8000-" + String(n).padStart(12, "0");
const matches = Array.from({ length: 25 }, (_, i) => id((i + 1) * 20));
const claimed = id(500);

async function run() {
  checkCommitmentFixtureTarget();
  assert.equal(process.env.MODEL_PROVIDER, "fake");
  assert.equal(process.env.CORGTEX_MEMBER_HOME, "1");
  assert.equal(process.env.CORGTEX_PRACTICES, "1");
  const [{ workspaceId, people, owner, partner, observer, admin }] = await seedCommitmentOrganizations(["cooperative"]);
  assert.equal(people.length, 500);

  async function template(n: number, title: string) {
    const caseId = id(n);
    await submitPractice(admin.actor, workspaceId, {
      caseId, requestId: randomUUID(), expectedVersion: 0, step: {
        kind: "OPEN", method: "SHIFT", title, terms: "One volunteer for the Saturday café",
        source: "Member rota 4", fallback: "Leave the counter closed", endsAt,
        leadId: owner.memberId, eligibleIds: [partner.memberId, observer.memberId],
      },
    });
    return prisma.practiceTurn.findFirstOrThrow({ where: { workspaceId, caseId, version: 1 } });
  }
  const south = await template(1, "South counter");
  const north = await template(20, "North counter");
  // Every twentieth ID matches. The last one moves to the front when claimed.
  for (let start = 1; start <= 500; start += 50) {
    const data = Array.from({ length: 50 }, (_, i) => start + i).filter(n => n !== 1 && n !== 20).map(n => {
      const row = n % 20 === 0 ? north : south;
      return { ...row, caseId: id(n), requestId: randomUUID(), step: row.step!, state: row.state!, epochs: row.epochs! };
    });
    await prisma.practiceTurn.createMany({ data });
  }
  assert.equal(await prisma.practiceTurn.count({ where: { workspaceId, isCurrent: true } }), 500);
  await submitPractice(partner.actor, workspaceId, {
    caseId: claimed, requestId: randomUUID(), expectedVersion: 1, step: { kind: "CLAIM" },
  });
  console.log("Synthetic cooperative · 500 member records · 500 shifts (2 templates, 498 copies) · 1 domain claim · frozen clock");

  async function round(covered: boolean) {
    const expected = covered ? [claimed, ...matches.slice(0, -1)] : matches;
    async function read(who: typeof owner, eligible: boolean) {
      const rows: Omit<PracticeSearchItem, "signal">[] = [];
      for (let page = 1; page <= 3; page++) {
        const found = await searchPractices(who.actor, workspaceId, { query, page });
        assert.equal(found.page, page);
        assert.equal(found.now, now);
        assert.equal(found.nextChangeAt, endsAt);
        assert.equal(found.total, expected.length);
        assert.equal(found.activeTotal, covered ? 1 : 0);
        assert.equal(found.hasMore, page < 3);
        assert.deepEqual(found.items.map(item => item.caseId), expected.slice((page - 1) * 12, page * 12));
        for (const { signal, ...row } of found.items) {
          const active = covered && row.caseId === claimed;
          assert.equal(row.version, row.caseId === claimed ? 2 : 1);
          assert.equal(row.phase, active ? "ACTIVE" : "OPEN");
          assert.equal(row.applies, active ? "TERMS" : "FALLBACK");
          assert.equal(row.owner, active ? partner.actor.user.displayName : null);
          assert.equal(signal, eligible && !active ? "CLAIM" : null);
          rows.push(row);
        }
      }
      assert.equal(new Set(rows.map(row => row.caseId)).size, expected.length);
      return rows;
    }
    const start = performance.now();
    const [substitute, peer] = await Promise.all([read(observer, true), read(people[3], false)]);
    assert.deepEqual(substitute, peer);
    console.log(JSON.stringify({
      round: covered ? "claimed" : "claimant removed", concurrentReaders: 2, pagesPerReader: 3,
      matchesPerReader: peer.length, active: peer.filter(r => r.phase === "ACTIVE").length,
      elapsedMs: Math.round(performance.now() - start),
    }));
  }

  await round(true);
  assert.equal((await searchPractices(partner.actor, workspaceId, { query })).items[0].signal, "MINE");
  await prisma.member.update({ where: { workspaceId, id: partner.memberId }, data: { isActive: false } });
  await assert.rejects(searchPractices(partner.actor, workspaceId, { query }), { status: 403 });
  console.log("Former claimant denied · 499 active members remain");
  await round(false);
}

runWithPracticeClock(now, run).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
