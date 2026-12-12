// Run with tsx against a disposable local test database and the development web app.
// Session tokens stay in memory. The resulting screenshots contain only fictional data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { hashPassword, prisma } from "@corgtex/shared";
import { clearSession, createSession } from "../packages/domain/src/auth";
import { createAction, updateAction } from "../packages/domain/src/actions";
import { SELF_SERVE_WORKSPACE_TOUR_KEY, SELF_SERVE_WORKSPACE_TOUR_VERSION } from "../packages/domain/src/onboarding";
import { seedCommitmentOrganizations } from "../packages/domain/src/testing/commitment-fixtures";

const origin = "http://127.0.0.1:3174";
const artifacts = ".artifacts/commitments";
const title = "Review the library proposal";
const original = "Review the library proposal on Friday 18 December 2026, 10:00–12:00 UTC. Keep the Wednesday handoff.";
const agreed = "Review the library proposal on Friday 18 December 2026, 12:00–14:00 UTC. Keep the Wednesday 10:00–12:00 UTC handoff.";

async function capture(page: Page, name: string) {
  const overflow = await page.evaluate(() => {
    const content = document.querySelector(".ws-main-content");
    return Math.max(document.documentElement.scrollWidth - innerWidth, content ? content.scrollWidth - content.clientWidth : 0);
  });
  assert.ok(overflow <= 1, `${name} overflows horizontally by ${overflow} pixels`);
  await page.screenshot({ path: `${artifacts}/${name}.png`, fullPage: true, caret: "initial" });
  console.log(`Passed ${name}`);
}

async function main() {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.MODEL_PROVIDER, "fake");
  assert.equal(process.env.CORGTEX_COMMITMENTS, "1");
  const [team] = await seedCommitmentOrganizations(["consultancy"]);
  const { workspaceId, owner, partner, observer } = team;
  const actions = `/workspaces/${workspaceId}/actions`;
  const offers = actions + "/commitments";
  await mkdir(artifacts, { recursive: true });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  const sessions: string[] = [];
  const errors: string[] = [];
  async function login(role: "owner" | "partner" | "observer", width: number) {
    const userId = team[role].actor.user.id;
    await prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash: hashPassword(randomUUID()),
        email: `${role}.${workspaceId.slice(0, 8)}@example.test`,
        // Two colleagues have the same name. The card must distinguish them.
        displayName: role === "owner" ? "Finn Alder" : "Gia Birch",
      },
    });
    await prisma.userWorkspaceOnboardingState.create({ data: {
      userId, workspaceId, tourKey: SELF_SERVE_WORKSPACE_TOUR_KEY,
      tourVersion: SELF_SERVE_WORKSPACE_TOUR_VERSION, completedAt: new Date(),
    } });
    const { token } = await createSession(userId);
    sessions.push(token);
    const context = await browser.newContext({ viewport: { width, height: 925 }, locale: "en-US", serviceWorkers: "block" });
    await context.addCookies([{ name: "corgtex_session", value: token, url: origin }]);
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text().slice(0, 400)); });
    page.on("pageerror", error => errors.push(error.message));
    return page;
  }

  async function visit(page: Page, path = offers, locale = "en") {
    const response = await page.goto(origin + "/" + locale + path, { waitUntil: "load", timeout: 120_000 });
    assert.equal(response?.status(), 200);
    if (path === offers) await page.locator('form[data-kind="OFFER"]').waitFor();
  }
  const form = (page: Page, kind: string) => page.locator(`form[data-kind="${kind}"]`);
  const submit = (page: Page, kind: string) => form(page, kind).getByRole("button").click();

  try {
    const a = await login("owner", 1390);
    const b = await login("partner", 390);
    const c = await login("observer", 1390);
    await createAction(owner.actor, {
      workspaceId, title: "Wednesday handoff", bodyMd: "Wednesday 10:00–12:00 UTC", isPrivate: false, assigneeMemberId: owner.memberId,
    });
    await visit(a, actions);
    await a.getByRole("link", { name: "Commitments", exact: true }).click();
    const offer = form(a, "OFFER");
    await offer.locator("select").selectOption(partner.memberId);
    await offer.locator('input[name="title"]').fill(title);
    await offer.locator("textarea").fill(original);
    await submit(a, "OFFER");
    await form(a, "WITHDRAW").waitFor();
    await a.locator("article").getByText(/partner\..+@example\.test/).first().waitFor();
    await capture(a, "01-sent");

    await visit(c);
    assert.equal(await c.locator("article").count(), 0);
    assert.equal(await prisma.action.count({ where: { workspaceId } }), 1);
    await visit(b);
    await form(b, "ACCEPT").waitFor();
    await capture(b, "02-mobile");
    await b.locator("article summary").press("Enter");
    await form(b, "COUNTER").locator("textarea").fill(agreed);
    await submit(b, "COUNTER");
    await form(b, "WITHDRAW").waitFor();

    // If the development server has already refreshed this tab, only version 2 should be visible.
    // Otherwise the stale sender must not be able to withdraw the new counteroffer.
    if (await form(a, "WITHDRAW").isVisible()) {
      await submit(a, "WITHDRAW");
      await form(a, "WITHDRAW").getByRole("alert").waitFor();
      console.log("Stale withdrawal rejected");
    } else {
      await a.locator("article p").filter({ hasText: agreed }).waitFor();
      console.log("Counteroffer already refreshed");
    }
    await visit(a);
    await a.locator("article p").filter({ hasText: agreed }).waitFor();
    await capture(a, "03-review");
    await submit(a, "ACCEPT");
    const link = a.getByRole("link", { name: "Open action", exact: true });
    await link.waitFor();
    await capture(a, "04-accepted");
    const href = await link.getAttribute("href");
    assert.ok(href?.startsWith(actions + "/"));
    const published = await prisma.action.findFirstOrThrow({ where: { workspaceId, title } });
    assert.equal(published.bodyMd, agreed);
    assert.equal(published.assigneeMemberId, owner.memberId);
    assert.equal(await prisma.action.count({ where: { workspaceId } }), 2);
    assert.equal(await prisma.event.count({ where: { workspaceId, aggregateId: published.id, type: "action.published" } }), 1);

    await visit(c);
    assert.equal(await c.locator("article").count(), 0);
    await c.getByRole("link", { name: "View open workspace actions" }).click();
    const work = c.getByText(title, { exact: true }).first();
    await work.waitFor();
    await c.getByText("Wednesday handoff", { exact: true }).first().waitFor();
    await capture(c, "05-workspace");
    await visit(c, href!);
    await c.getByText(agreed, { exact: true }).first().waitFor();
    assert.ok(!(await c.locator("body").innerText()).includes(original));
    await capture(c, "06-handoff");
    await b.setViewportSize({ width: 320, height: 850 });
    await visit(b, offers, "es");
    await b.getByRole("link", { name: "Ver acción", exact: true }).waitFor();
    await capture(b, "07-es");

    await updateAction(observer.actor, {
      workspaceId, actionId: published.id, expectedVersion: published.version, bodyMd: "A proposed new time is awaiting confirmation.",
    });
    await visit(c, href!);
    await c.getByText(/differs from the accepted offer/).waitFor();
    await capture(c, "08-changed");
    await visit(a);
    await a.locator("article p").filter({ hasText: agreed }).waitFor();
    // End the departing user's browser session before revoking membership.
    await a.context().close();
    await prisma.member.update({ where: { id: owner.memberId }, data: { isActive: false } });
    await visit(c, href!);
    await c.getByText(/has no active owner/).waitFor();
    await capture(c, "09-departure");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await Promise.all(sessions.map(token => clearSession(token)));
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
