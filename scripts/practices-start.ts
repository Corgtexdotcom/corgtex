// Run with tsx scripts/practices-start.ts --built against the local test app.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { hashPassword, prisma, sha256, type HumanActor } from "@corgtex/shared";
import { createSession } from "../packages/domain/src/auth";
import { completeUserWorkspaceOnboarding, getUserWorkspaceOnboardingState } from "../packages/domain/src/onboarding";
import { checkCommitmentFixtureTarget, seedCommitmentOrganizations } from "../packages/domain/src/testing/commitment-fixtures";
import { seedPracticeDemo } from "../packages/domain/src/testing/practice-demo";

const origin = "http://127.0.0.1:3174";
const folder = ".artifacts/first-week";
const ownWork = "[data-work-start] form[data-own-work][data-ready=true]";
const title = "Verify the mobile handoff";
const note = "Open Team at 320 px. Check who owns the action and when it is due. Add any missing context to the notes.";
const methods = ["SHIFT", "ADVICE", "CONSENT", "BALLOT"];

async function capture(page: Page, name: string) {
  const old = page.viewportSize()!;
  const height = await page.evaluate(() => {
    const content = [...document.querySelectorAll(".ws-main, .ws-main-content, [data-work-start], [data-member-day], [data-finder]")];
    if (document.documentElement.scrollWidth > innerWidth || content.some(el => el.scrollWidth > el.clientWidth + 1)) {
      throw new Error("Horizontal overflow at " + innerWidth);
    }
    content.forEach(el => el.scrollTo({ top: 0, behavior: "instant" }));
    window.scrollTo({ top: 0, behavior: "instant" });
    return Math.max(document.documentElement.scrollHeight, ...content.map(el => innerHeight + el.scrollHeight - el.clientHeight));
  });
  if (height > old.height) await page.setViewportSize({ ...old, height });
  await page.screenshot({ path: folder + "/" + name + ".png", fullPage: true, animations: "disabled" });
  if (height > old.height) await page.setViewportSize(old);
  console.log("Verified", name, old.width);
}

async function visit(page: Page, url: string) {
  const response = await page.goto(url);
  assert.equal(response?.status(), 200, "Could not reach " + url);
  assert.equal(page.url(), url);
}

function timing(step: string, start: number) {
  console.log(step, Math.round(performance.now() - start), "ms in local Chromium");
}

async function spending(page: Page, workspaceId: string, caseId: string) {
  await visit(page, origin + "/en/workspaces/" + workspaceId + "/practices/find");
  const record = page.locator(`[data-record="${caseId}"]`);
  const query = "scheduling tool";
  const terms = page.locator("[data-finder][data-ready=true] #practice-terms");
  async function submit(selector: string, value: string) {
    const field = page.locator(selector);
    await field.fill(value);
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/practices/search") && r.request().method() === "POST"),
      field.press("Enter"),
    ]);
    assert.equal(response.status(), 200);
    assert.deepEqual(response.request().postDataJSON(), { query, page: 1 }, "The proposed amount must stay in this tab.");
    assert.equal(new URL(page.url()).search, "");
  }

  await terms.waitFor();
  await submit("#practice-terms", query);
  await page.locator("[data-finder] [role=status] strong").waitFor();
  assert.equal(await page.locator("[data-record]").count(), 1);
  await record.locator("[data-check-spending]").click();
  for (const [amount, status, image] of [["500", "over", "06-over"], ["270", "quote", "07-quote"]]) {
    const start = performance.now();
    await submit("[data-spending] input", amount);
    const result = record.locator(`[data-spending-result="${status}"]`);
    await result.waitFor();
    timing("Check €" + amount, start);
    assert.ok((await result.innerText()).includes("€" + amount + ".00"));
    assert.ok((await result.locator("a").getAttribute("href"))?.endsWith("/practices?case=" + caseId));
    await capture(page, image);
  }
}

async function main() {
  checkCommitmentFixtureTarget();
  assert.deepEqual(process.argv.slice(2), ["--built"]);
  assert.equal(process.env.APP_URL, origin);
  assert.equal(process.env.MODEL_PROVIDER, "fake");
  for (const flag of ["CORGTEX_MEMBER_HOME", "CORGTEX_COMMITMENTS", "CORGTEX_PRACTICES"]) {
    assert.equal(process.env[flag], "1", flag);
  }
  await mkdir(folder, { recursive: true });
  const [startup] = await seedCommitmentOrganizations(["startup"]);
  const { workspaceId, admin, partner } = startup;
  const peers = {
    workspaceId, id: { in: startup.people.filter(p => p.memberId !== admin.memberId).map(p => p.memberId) },
  };
  const { team, cases } = await seedPracticeDemo();
  const base = origin + "/en/workspaces/" + workspaceId;
  const es = origin + "/es/workspaces/" + workspaceId;
  const errors: string[] = [];
  const userIds: string[] = [];
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, headless: true });

  async function signedIn(actor: HumanActor, width: number, locale = "en-US") {
    const userId = actor.user.id;
    userIds.push(userId);
    await prisma.user.update({ where: { id: userId }, data: { passwordHash: hashPassword(randomUUID()) } });
    const { token } = await createSession(userId);
    const expiresAt = new Date(Date.now() + 10 * 60_000);
    await prisma.session.update({ where: { tokenHash: sha256(token) }, data: { expiresAt } });
    const context = await browser.newContext({ locale, serviceWorkers: "block", viewport: { width, height: 860 } });
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.addCookies([{
      name: "__Host-corgtex_session", secure: true, value: token, url: "https://127.0.0.1:3174/",
      expires: Math.floor(expiresAt.getTime() / 1000), httpOnly: true, sameSite: "Lax",
    }]);
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on("pageerror", error => errors.push(page.url().slice(origin.length) + " · " + error.message));
    return page;
  }

  try {
    await prisma.member.updateMany({ where: peers, data: { isActive: false } });
    assert.equal(await prisma.member.count({ where: { workspaceId, isActive: true } }), 1);
    assert.equal(await prisma.userWorkspaceOnboardingState.count({ where: { workspaceId } }), 0);
    const founder = await signedIn(admin.actor, 1280);
    const load = performance.now();
    await visit(founder, base + "?onboarding=setup");
    const first = founder.locator("[data-work-first] button");
    await first.waitFor();
    timing("Setup visible", load);
    await founder.screenshot({ path: folder + "/00-setup.png", animations: "disabled" });
    const open = performance.now();
    await first.click();
    const form = founder.locator(ownWork);
    await form.waitFor();
    timing("Setup to first form", open);
    assert.equal(founder.url(), base + "/today?start=welcome");
    assert.ok((await getUserWorkspaceOnboardingState(admin.actor, { workspaceId })).completedAt);
    assert.equal(await founder.locator("[data-start-path=offer]").count(), 0);
    for (const method of methods) assert.equal(await founder.locator("[data-start-path=" + method + "]").count(), 0);
    await founder.locator('[data-start-path=members][href$="/settings?tab=members"]').waitFor();

    const dueAt = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    await form.locator("input[name=title]").fill(title);
    await form.locator("textarea[name=bodyMd]").fill(note);
    await form.locator("input[name=dueAt]").fill(dueAt);
    await capture(founder, "01-founder");
    const publish = performance.now();
    await form.locator("button[type=submit]").click();
    await founder.getByRole("heading", { name: title, exact: true }).waitFor();
    timing("Publish to action detail", publish);
    const actions = await prisma.action.findMany({ where: { workspaceId } });
    assert.equal(actions.length, 1);
    const action = actions[0];
    assert.equal(founder.url(), base + "/actions/" + action.id);
    assert.equal(action.authorUserId, admin.actor.user.id);
    assert.equal(action.assigneeMemberId, admin.memberId);
    assert.equal(action.isPrivate, false);
    assert.equal(action.status, "OPEN");
    assert.equal(action.title, title);
    assert.equal(action.bodyMd, note);
    assert.equal(action.dueAt?.toISOString(), dueAt + "T00:00:00.000Z");
    const work = `[data-member-day][data-ready=true] [data-work="${action.id}"]`;
    await visit(founder, base + "/today");
    assert.equal(await founder.locator(work + " strong").innerText(), title);
    await capture(founder, "02-today");

    // Activate an existing fictional colleague. Never invite a new account.
    await prisma.member.update({ where: { id: partner.memberId, workspaceId }, data: { isActive: true } });
    await completeUserWorkspaceOnboarding(partner.actor, { workspaceId });
    const member = await signedIn(partner.actor, 320, "es-ES");
    await visit(member, es + "/today?start=1");
    await member.locator(ownWork).waitFor();
    await member.locator("[data-start-path=offer]").waitFor();
    for (const method of methods) assert.equal(await member.locator("[data-start-path=" + method + "]").count(), 0);
    await capture(member, "03-member-es");
    await member.locator("[data-start-path=team]").click();
    const task = member.locator(work);
    assert.equal(await task.locator("strong").innerText(), title);
    assert.ok((await task.innerText()).includes(admin.actor.user.displayName!));
    assert.equal(await task.locator("time").getAttribute("datetime"), action.dueAt?.toISOString());
    assert.ok(!(await task.innerText()).includes(note));
    await capture(member, "04-team-es");
    await task.click();
    await member.getByText(note, { exact: true }).first().waitFor();
    await visit(member, es + "/practices?start=SHIFT");
    await member.locator("[data-print-instructions]").waitFor({ state: "attached" });
    assert.equal(await member.locator("[data-new-practice]").count(), 0);

    // Reopen Today because the roster changed while the founder was away.
    await visit(founder, base + "/today");
    await founder.locator("[data-member-day][data-ready=true] [data-start-work]").click();
    await founder.locator(ownWork).waitFor();
    for (const method of methods) await founder.locator("[data-start-path=" + method + "]").waitFor();
    await founder.locator("[data-start-path=SHIFT]").click();
    const practice = founder.locator("details[open] form[data-step=OPEN][data-ready=true]");
    assert.equal(await practice.locator("select[name=method]").inputValue(), "SHIFT");
    assert.equal(founder.url(), base + "/practices?start=SHIFT");
    assert.equal(await practice.locator("input[name=title]").inputValue(), "");
    assert.ok(await practice.locator("input[name=title]").getAttribute("placeholder"));
    await capture(founder, "05-shift");
    // SHIFT is also the default. Prove that each shortcut sets only the method.
    for (const method of ["ADVICE", "CONSENT", "BALLOT"]) {
      await visit(founder, base + "/today?start=1");
      await founder.locator(ownWork).waitFor();
      await founder.locator("[data-start-path=" + method + "]").click();
      assert.equal(await practice.locator("select[name=method]").inputValue(), method);
      for (const name of ["title", "terms", "leadId", "source", "fallback", "endsAt"]) {
        assert.equal(await practice.locator("[name=" + name + "]").inputValue(), "");
      }
      assert.equal(await practice.locator("input[name=ceiling]").count(), method === "ADVICE" ? 1 : 0);
      assert.equal(await practice.locator("select[name=rule]").count(), method === "BALLOT" ? 1 : 0);
    }
    assert.equal(await prisma.practiceTurn.count({ where: { workspaceId } }), 0);
    assert.equal(await prisma.memberInviteRequest.count({ where: { workspaceId } }), 0);
    assert.equal(await prisma.member.count({ where: { workspaceId } }), startup.size);

    await completeUserWorkspaceOnboarding(team.observer.actor, { workspaceId: team.workspaceId });
    await spending(await signedIn(team.observer.actor, 320), team.workspaceId, cases.advice);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close().catch(() => undefined);
    // Leave records for inspection, restore only our startup cohort and disable this run's accounts.
    await prisma.$transaction([
      prisma.session.updateMany({ where: { userId: { in: userIds } }, data: { expiresAt: new Date() } }),
      prisma.user.updateMany({ where: { id: { in: userIds } }, data: { passwordHash: "disabled$commitment-fixture" } }),
      prisma.member.updateMany({ where: peers, data: { isActive: true } }),
    ]);
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "The first-week walkthrough failed.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
