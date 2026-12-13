// Compare the same fictional records before and after a local pg_dump / pg_restore.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { hashPassword, prisma, sha256, type HumanActor } from "@corgtex/shared";
import { createSession } from "../packages/domain/src/auth";
import { listActionsWithStatusCounts } from "../packages/domain/src/actions";
import { listCommitments } from "../packages/domain/src/commitments";
import { finalizeExpiredPractices, listPractices } from "../packages/domain/src/practices";
import { checkCommitmentFixtureTarget } from "../packages/domain/src/testing/commitment-fixtures";

async function verify() {
  checkCommitmentFixtureTarget();
  assert.equal(process.env.MODEL_PROVIDER, "fake");
  const { workspaceId, observerId, cases, newId } = JSON.parse(
    await readFile(".artifacts/practices/restore.json", "utf8"),
  ) as { workspaceId: string; observerId: string; cases: Record<string, string>; newId: string };
  assert.ok(workspaceId && observerId && newId);
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { slug: true } });
  assert.equal(workspace.slug, "fixture-consultancy-" + workspaceId);
  const members = await prisma.member.findMany({ where: { workspaceId }, include: { user: true } });
  assert.equal(members.length, 20);
  assert.ok(members.every(m => m.user.email.endsWith("@example.test") && m.user.passwordHash === "disabled$commitment-fixture"));
  assert.equal(await prisma.session.count({ where: {
    userId: { in: members.map(m => m.userId) }, expiresAt: { gt: new Date() },
  } }), 0);
  function actor(id: string): HumanActor {
    const member = members.find(m => m.id === id);
    assert.ok(member);
    const { id: userId, displayName, email } = member.user;
    return { kind: "user", user: { id: userId, displayName, email } };
  }
  const reader = actor(observerId);
  const board = await listPractices(reader, workspaceId);
  assert.equal(board.items.length, 5);
  const load = (caseId: string) => {
    const item = board.items.find(row => row.caseId === caseId);
    assert.ok(item);
    assert.deepEqual(item.events.map(e => e.version), Array.from({ length: item.version }, (_, i) => i + 1));
    return item;
  };
  assert.equal(load(cases.shift).state.phase, "OPEN");
  assert.equal(load(cases.shift).state.ownerId, undefined);
  assert.equal(load(cases.advice).state.phase, "ACTIVE");
  assert.equal(load(cases.advice).state.amountCents, 27000);
  assert.equal(load(cases.consent).state.phase, "EXPIRED");
  assert.equal(load(cases.consent).events.filter(e => e.step.kind === "EXPIRE").length, 1);
  assert.ok(JSON.stringify(load(cases.consent).events).includes("17:45"));
  assert.equal(load(cases.ballot).state.decisions[observerId], "BLOCK");
  assert.equal(load(cases.ballot).state.phase, "OPEN");
  assert.equal(load(newId).state.phase, "STOPPED");
  assert.equal(await finalizeExpiredPractices(25, workspaceId), 0);
  assert.equal((await listCommitments(reader, workspaceId)).items.length, 0);
  const owner = actor(load(cases.advice).state.leadId);
  const commitments = (await listCommitments(owner, workspaceId)).items;
  assert.equal(commitments.length, 1);
  assert.equal(commitments[0].kind, "ACCEPT");
  const { items, statusCounts } = await listActionsWithStatusCounts(reader, workspaceId, { status: "OPEN" });
  assert.equal(statusCounts.OPEN, 2);
  const actions = items.map(({ id, title, bodyMd, assigneeMemberId }) => ({ id, title, bodyMd, assigneeMemberId }));
  assert.ok(actions.some(a => a.title === "Wednesday handoff"));
  assert.ok(actions.some(a => a.id === commitments[0].actionId && a.bodyMd?.includes("12:00–14:00 UTC")));
  const history = await prisma.commitmentTurn.findMany({ where: { workspaceId }, orderBy: { version: "asc" } });
  assert.deepEqual(history.map(turn => turn.kind), ["OFFER", "COUNTER", "ACCEPT"]);
  const inventory = JSON.stringify({ cases: board.items, members: board.members, commitments, history, actions });
  // Optional check of the original links against the restarted, optimized app.
  // A disabled feature should leave already accepted work intact.
  if (process.argv.includes("--web") || process.argv.includes("--disabled")) {
    const origin = "http://127.0.0.1:3174";
    assert.equal(process.env.APP_URL, origin);
    const disabled = process.argv.includes("--disabled");
    const userId = reader.user.id;
    const where = { id: userId };
    const base = "/en/workspaces/" + workspaceId;
    try {
      await prisma.user.update({ where, data: { passwordHash: hashPassword(randomUUID()) } });
      const { token } = await createSession(userId);
      await prisma.session.update({ where: { tokenHash: sha256(token) }, data: { expiresAt: new Date(Date.now() + 120_000) } });
      const read = async (path: string, status: number) => {
        const response = await fetch(origin + path, { redirect: "error", signal: AbortSignal.timeout(30_000),
          headers: { cookie: "__Host-corgtex_session=" + token } });
        assert.equal(response.status, status, "Unexpected status for " + path);
        return response.text();
      };
      const work = await read(base + "/actions?status=OPEN&scope=workspace", 200);
      assert.ok(work.includes("Wednesday handoff") && work.includes("Review the library proposal"));
      const detail = await read(base + "/actions/" + commitments[0].actionId, 200);
      assert.ok(detail.includes("12:00–14:00 UTC"));
      const route = "/api/workspaces/" + workspaceId + "/practices?case=";
      const data = await read(route + cases.consent, disabled ? 404 : 200);
      const links = ["/practices", "/actions/commitments"].map(suffix =>
        [base, "/workspaces/" + workspaceId].some(prefix => work.includes('href="' + prefix + suffix + '"')));
      assert.deepEqual(links, [!disabled, !disabled]);
      const api = "/api/workspaces/" + workspaceId;
      const showDay = !disabled && process.env.CORGTEX_MEMBER_HOME === "1";
      const search = await fetch(origin + api + "/practices/search", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
        headers: { cookie: "__Host-corgtex_session=" + token, origin, "Content-Type": "application/json" },
        body: JSON.stringify({ query: "collection", page: 1 }),
      });
      assert.equal(search.status, showDay ? 200 : 404);
      assert.match(search.headers.get("cache-control") ?? "", /no-store/);
      if (showDay) {
        const result = await search.json();
        assert.equal(result.items.find((i: { caseId: string }) => i.caseId === cases.consent)?.applies, "FALLBACK");
        assert.equal(result.items.some((i: { caseId: string }) => i.caseId === commitments[0].threadId), false);
      }
      for (const view of ["today", "team"]) {
        const linked = [base, "/workspaces/" + workspaceId].some(prefix => work.includes('href="' + prefix + "/" + view + '"'));
        assert.equal(linked, showDay, "Check the navigation flag for " + view);
        const summary = await read(api + "/member-day?view=" + view, showDay ? 200 : 404);
        if (showDay) {
          assert.deepEqual(Object.keys(JSON.parse(summary)).sort(), ["now", "revision"]);
          const page = await read(base + "/" + view, 200);
          assert.ok(page.includes('data-member-day="' + view + '"'));
          assert.ok(page.includes('href="' + base + '/practices/find"'));
          assert.ok(!page.includes(commitments[0].threadId));
        }
      }
      const handoff = api + "/practices/" + cases.consent + "/handoff?format=json&locale=en&version="
        + load(cases.consent).version + "&phase=EXPIRED";
      const portable = await read(handoff, disabled ? 404 : 200);
      if (!disabled) assert.equal(JSON.parse(portable).applies, "FALLBACK");
      if (!disabled) {
        assert.deepEqual(JSON.parse(data).items, [load(cases.consent)]);
        const restored = await read(base + "/practices?case=" + newId, 200);
        assert.ok(restored.includes('data-phase="STOPPED"'));
        const inbox = await read(base + "/actions/commitments", 200);
        assert.ok(!inbox.includes("Review the library proposal"));
      }
    } finally {
      await prisma.$transaction([
        prisma.session.updateMany({ where: { userId }, data: { expiresAt: new Date() } }),
        prisma.user.update({ where, data: { passwordHash: "disabled$commitment-fixture" } }),
      ]);
    }
  }
  console.log(createHash("sha256").update(inventory).digest("hex"));
}

verify().catch(error => {
  console.error(error instanceof Error ? error.message : "Unable to verify the fictional workspace.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
