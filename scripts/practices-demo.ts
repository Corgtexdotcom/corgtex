// Run with tsx. Each launch creates a fresh fictional workspace in the guarded local test database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, type Browser, type Page } from "playwright";
import { hashPassword, prisma, sessionCookieName, sha256 } from "@corgtex/shared";
import { createSession } from "../packages/domain/src/auth";
import { completeUserWorkspaceOnboarding } from "../packages/domain/src/onboarding";
import { listPractices } from "../packages/domain/src/practices";
import { seedPracticeDemo } from "../packages/domain/src/testing/practice-demo";
import { exercisePractices } from "./practices-replay";
import { exerciseMemberDay } from "./practices-member-day";
import { exerciseFinder } from "./practices-find";

const roles = ["owner", "partner", "observer", "admin"] as const;
const duration = 30 * 60_000;

async function waitForExit(browser: Browser, expiresAt: Date) {
  console.log("Close the browser or press Ctrl+C to end. Run the same command again for a fresh studio.");
  await new Promise<void>(resolve => {
    const timer = setTimeout(done, Math.max(0, expiresAt.getTime() - Date.now()));
    function done() {
      clearTimeout(timer);
      process.off("SIGINT", done);
      process.off("SIGTERM", done);
      browser.off("disconnected", done);
      resolve();
    }
    browser.once("disconnected", done);
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
  });
}

async function main() {
  const replay = process.argv.includes("--replay");
  const memberDay = process.argv.includes("--member-day");
  const find = process.argv.includes("--find");
  const headless = process.argv.includes("--headless") || replay || memberDay || find;
  const built = process.argv.includes("--built");
  assert.ok(process.argv.slice(2).every(arg => ["--headless", "--replay", "--built", "--measure", "--member-day", "--find"].includes(arg)));
  assert.ok([memberDay, replay, find].filter(Boolean).length <= 1, "Use a fresh studio for each replay.");
  if (memberDay || find) assert.equal(process.env.CORGTEX_MEMBER_HOME, "1");
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.MODEL_PROVIDER, "fake");
  assert.equal(process.env.CORGTEX_COMMITMENTS, "1");
  assert.equal(process.env.CORGTEX_PRACTICES, "1");
  const origin = "http://127.0.0.1:3174";
  assert.ok(process.env.APP_URL === origin, "The demo requires the local development app on port 3174.");
  const { team, cases } = await seedPracticeDemo();
  const { workspaceId, observer } = team;
  const board = await listPractices(observer.actor, workspaceId, {});
  assert.equal(board.items.length, 4);
  const trial = board.items.find(row => row.caseId === cases.consent)!;
  assert.equal(trial.state.phase, "EXPIRED");
  assert.ok(trial.events.some(({ step }) => step.kind === "RESPOND" && step.choice === "BLOCK" && step.evidence.includes("17:45")));
  assert.ok(trial.state.terms.includes("17:00–18:30") && trial.state.fallback.includes("17:00"));
  const vote = board.items.find(row => row.caseId === cases.ballot)!.state;
  assert.equal(Object.keys(vote.decisions).length, 5);
  assert.equal(vote.decisions[observer.memberId], "BLOCK");
  assert.equal(board.items.find(row => row.caseId === cases.advice)!.state.ceilingCents, 30_000);
  assert.equal(board.items.find(row => row.caseId === cases.shift)!.state.ownerId, undefined);

  const base = `${origin}/en/workspaces/${workspaceId}`;
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    headless, handleSIGINT: false, handleSIGTERM: false,
  });
  const userIds = roles.map(role => team[role].actor.user.id);
  const expiresAt = new Date(Date.now() + duration);

  async function signedIn(role: typeof roles[number]) {
    const { actor } = team[role];
    const userId = actor.user.id;
    await completeUserWorkspaceOnboarding(actor, { workspaceId });
    await prisma.user.update({ where: { id: userId }, data: { passwordHash: hashPassword(randomUUID()) } });
    const { token } = await createSession(userId);
    await prisma.session.update({ where: { tokenHash: sha256(token) }, data: { expiresAt } });
    const context = await browser.newContext({
      locale: "en-US", serviceWorkers: "block",
      viewport: { width: role === "partner" ? 390 : 1280, height: 860 },
    });
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addCookies([{
      name: built ? "__Host-corgtex_session" : sessionCookieName(), secure: built,
      value: token, url: built ? "https://127.0.0.1:3174/" : origin, expires: Math.floor(expiresAt.getTime() / 1000),
      httpOnly: true, sameSite: "Lax",
    }]);
    console.log(`${actor.user.displayName} · ${role}`);
    const page = await context.newPage();
    page.setDefaultTimeout(45_000);
    return page;
  }

  async function visit(page: Page, path: string) {
    const result = await page.goto(base + path, { waitUntil: "load", timeout: 150_000 });
    assert.equal(result?.status(), 200, `Could not open ${path}`);
    assert.ok(page.url().startsWith(base + "/"), "The browser did not reach the seeded workspace.");
  }

  try {
    const ownerPage = await signedIn("owner");
    await visit(ownerPage, "/actions");
    await ownerPage.getByText("Wednesday handoff", { exact: true }).first().waitFor();
    await visit(ownerPage, "/actions/commitments");
    await ownerPage.locator('form[data-kind="REPLY"] textarea[name="terms"]:enabled').waitFor();
    await ownerPage.locator("article p").filter({ hasText: "12:00–14:00 UTC" }).waitFor();

    const reviewer = await signedIn("partner");
    await visit(reviewer, `/practices?case=${cases.shift}`);
    await reviewer.locator(`article[data-ready="true"][data-case-id="${cases.shift}"] button[data-step="CLAIM"]`).waitFor();

    const reader = await signedIn("observer");
    await visit(reader, "/actions/commitments");
    await reader.locator('form[data-kind="OFFER"]').waitFor();
    assert.equal(await reader.getByText("Review the library proposal", { exact: true }).count(), 0);
    await visit(reader, `/practices?case=${cases.consent}`);
    await reader.locator(`article[data-case-id="${cases.consent}"][data-phase="EXPIRED"]`).waitFor();

    const admin = await signedIn("admin");
    await visit(admin, "/practices");
    for (const caseId of Object.values(cases)) {
      await admin.locator(`article[data-case-id="${caseId}"]`).waitFor({ state: "attached" });
    }
    console.log("Verified four local accounts, a private counteroffer and four practices.");
    if (find) await exerciseFinder({ ownerPage, reader, reviewer, admin, team, cases, base });
    if (memberDay) {
      await exerciseMemberDay({ ownerPage, reader, reviewer, admin, team, cases, base }, process.argv.includes("--measure"));
    }
    if (replay) {
      await exercisePractices({ ownerPage, reader, reviewer, admin, team, cases, base }, process.argv.includes("--measure"));
    }
    if (!headless) {
      console.log(`Open the following links inside the signed-in Chromium windows. Access ends at ${expiresAt.toISOString()}.`);
      console.log(`Existing work    ${base}/actions?scope=workspace&status=OPEN`);
      console.log(`Counteroffer     ${base}/actions/commitments`);
      for (const [name, id] of Object.entries(cases)) console.log(`${name.padEnd(17)}${base}/practices?case=${id}`);
      if (process.env.CORGTEX_MEMBER_HOME === "1") {
        console.log(`My requests      ${base}/today`);
        console.log(`Shared handoff   ${base}/team`);
        console.log(`Find a practice  ${base}/practices/find`);
        await visit(ownerPage, "/today");
      } else {
        await visit(ownerPage, "/actions");
      }
      await ownerPage.bringToFront();
      await waitForExit(browser, expiresAt);
    }
  } finally {
    // End only sessions belonging to this run's four fictional accounts. Leave the records for inspection.
    await browser.close().catch(() => undefined);
    await prisma.$transaction([
      prisma.session.updateMany({ where: { userId: { in: userIds } }, data: { expiresAt: new Date() } }),
      prisma.user.updateMany({ where: { id: { in: userIds } }, data: { passwordHash: "disabled$commitment-fixture" } }),
    ]);
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "Could not open the local demo.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
