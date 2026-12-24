// Run against next start with a disposable local corgtex_test database. See practices-demo.md.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type Browser } from "playwright";
import { hashPassword, prisma, sha256 } from "@corgtex/shared";
import { createAction } from "../packages/domain/src/actions";
import { completeUserWorkspaceOnboarding } from "../packages/domain/src/onboarding";
import { checkCommitmentFixtureTarget, seedCommitmentOrganizations } from "../packages/domain/src/testing/commitment-fixtures";

const folder = ".artifacts/release-auth";
const sessionName = "__Host-corgtex_session";
const screens = [
  { locale: "en", width: 1366, height: 912, logout: "Logout" },
  { locale: "es", width: 390, height: 844, logout: "Cerrar sesión" },
] as const;
let stage = "Verify test environment";

async function exercise(browser: Browser, origin: string, screen: typeof screens[number]) {
  const { locale, width, height, logout } = screen;
  const label = locale + "-" + width;
  const [team] = await seedCommitmentOrganizations(["startup"]);
  const { workspaceId, partner, owner } = team;
  const { memberId, actor } = partner;
  const userId = actor.user.id;
  const password = randomUUID();
  const sessions = () => prisma.session.count({ where: { userId } });
  const assign = (title: string, days: number) => createAction(owner.actor, {
    workspaceId, assigneeMemberId: memberId, isPrivate: false, title, dueAt: new Date(Date.now() + days * 86_400_000),
  });
  const first = await assign("Confirm client onboarding hours", 7);
  const second = await assign("Review the new billing workflow", 10);
  await completeUserWorkspaceOnboarding(actor, { workspaceId });

  const context = await browser.newContext({
    locale, viewport: { width, height }, isMobile: width < 500, hasTouch: width < 500, serviceWorkers: "block",
  });
  const errors: string[] = [];
  try {
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.routeWebSocket("**/*", socket => socket.close());
    const page = await context.newPage();
    page.setDefaultTimeout(35_000);
    page.on("pageerror", () => errors.push("Page error during " + stage));
    page.on("response", result => {
      if (result.status() >= 500) errors.push("HTTP " + result.status() + " during " + stage);
    });
    const base = "/workspaces/" + workspaceId;
    const endpoint = origin + "/api" + base + "/focus";
    const status = () => page.evaluate(async url => (await fetch(url, { cache: "no-store" })).status, endpoint);
    const cookie = async () => (await context.cookies()).find(c => c.name === sessionName);
    const pathEnds = (tail: string) => (url: URL) => url.pathname.endsWith(tail);
    const capture = async (name: string) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: folder + "/" + label + "-" + name + ".png", animations: "disabled" });
    };
    async function submit(value: string) {
      const form = page.locator("form:has(input[name=password])");
      await form.locator("input[name=email]").fill(actor.user.email);
      await form.locator("input[name=password]").fill(value);
      await form.locator("button[type=submit]").click();
    }
    async function login() {
      await submit(password);
      await page.waitForURL(pathEnds(base), { waitUntil: "load" });
      await page.locator(".ws-main-content").waitFor();
      const session = await cookie();
      assert.ok(session?.secure && session.httpOnly && session.path === "/" && session.sameSite === "Lax");
      assert.equal(await sessions(), 1);
      assert.ok(await prisma.session.findUnique({ where: { tokenHash: sha256(session.value) } }));
      assert.equal(await status(), 200);
      return session.value;
    }
    async function signedOut() {
      assert.equal(await sessions(), 0);
      // A __Host- deletion without Secure is ignored, even after server-side revocation.
      if (await cookie()) errors.push("Revoked session cookie retained after " + stage);
      assert.equal(await status(), 401);
    }
    async function navigate(slug: string) {
      await page.locator('nav a[href$="/' + slug + '"]:visible').first().click();
      await page.waitForURL(pathEnds(base + "/" + slug));
      await page.locator("a[data-focus-link]").click();
      await page.locator('[data-focus-task="' + first.id + '"]').waitFor();
    }
    async function move(action: string) {
      const button = page.locator('[data-queue-actions] button[data-move="' + action + '"]');
      if (width < 500) await button.tap();
      else await button.click();
      await page.locator('[data-focus-notice="' + action + '"]').waitFor();
    }

    stage = label + " login form";
    await prisma.user.update({ where: { id: userId }, data: { passwordHash: hashPassword(password) } });
    assert.equal((await page.goto(origin + "/" + locale + "/login", { timeout: 90_000 }))?.status(), 200);
    await signedOut();
    await capture("login");
    stage = label + " invalid password";
    await submit(randomUUID());
    const alert = page.locator("form:has(input[name=password]) [role=alert]");
    await alert.waitFor();
    assert.match(await alert.innerText(), /invalid email or password/i);
    assert.ok(pathEnds("/login")(new URL(page.url())));
    await signedOut();

    stage = label + " sign-in and reload";
    const initial = await login();
    await capture("landing");
    assert.equal((await page.reload())?.status(), 200);
    assert.ok(pathEnds(base)(new URL(page.url())));
    assert.ok((await cookie())?.value === initial);
    console.log("Verified", label, "invalid password rejection, sign-in and session persistence");

    // A fresh Page per request misses #418 when streamed content resolves mid-hydration.
    const deep = origin + "/" + locale + base + "/today?focus=1";
    if (process.argv.includes("--reuse")) {
      for (let pass = 0; pass < 10; pass++) {
        for (const view of ["today", "team", "today?focus=1"]) {
          stage = label + " reused tab pass " + (pass + 1) + " " + view;
          const url = origin + "/" + locale + base + "/" + view;
          assert.equal((await page.goto(url))?.status(), 200);
          const panel = view.includes("?") ? "[data-focus-task]" : '[data-member-day="' + view + '"][data-ready=true]';
          await page.locator(panel).waitFor();
          await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
        }
      }
      console.log("Checked", label, "30 navigations in the original signed-in tab");
      await page.goto(origin + "/" + locale + base);
    }

    stage = label + " Today and Focus";
    await navigate("today");
    const toolbar = page.locator("[data-queue-actions]");
    assert.deepEqual(await toolbar.locator("button").evaluateAll(nodes => nodes.map(n => n.getAttribute("data-move"))),
      ["skip", "REMIND", "BACKLOG", "PRIORITY"]);
    assert.equal((await toolbar.innerText()).trim(), "");
    await capture("focus");
    await move("skip");
    await page.locator('[data-focus-task="' + second.id + '"]').waitFor();
    await move("PRIORITY");
    await page.reload();
    await page.locator('[data-focus-task="' + second.id + '"] [data-move=NORMAL][aria-pressed=true]').waitFor();
    await move("REMIND");
    await move("BACKLOG");
    await page.locator("button[data-queue]").click();
    stage = label + " return to an all-parked queue";
    const reminder = page.locator('[data-pick="' + second.id + '"][data-placement=REMIND]');
    await reminder.focus();
    const before = await reminder.innerText();
    const due = second.dueAt!.toISOString();
    const deadline = reminder.locator('time[datetime="' + due + '"]');
    assert.equal(await reminder.locator("time").count(), 2);
    assert.ok((await deadline.innerText()).includes(due.slice(0, 4)));

    stage = label + " retry a failed queue refresh without opening a different card";
    const restore = () => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await page.route(endpoint, route => route.abort("internetdisconnected"), { times: 1 });
    await restore();
    await page.locator("[data-check-task]:focus").press("Enter");
    await reminder.and(page.locator(":focus")).waitFor();
    assert.equal(await reminder.innerText(), before);

    stage = label + " wake the same reminder";
    // Advance only this fixture's reminder. The changed row text proves that
    // the background read and the move between sections have both rendered.
    await prisma.actionFocus.update({
      where: { workspaceId_memberId_actionId: { workspaceId, memberId, actionId: second.id } },
      data: { remindAt: new Date(Date.now() - 1000) },
    });
    await restore();
    await page.waitForFunction(({ id, before }) => {
      const row = document.querySelector<HTMLElement>('[data-pick="' + id + '"]');
      return row && row.innerText !== before && row === document.activeElement;
    }, { id: second.id, before });
    assert.equal(await page.locator("button[data-queue]").getAttribute("aria-expanded"), "true");
    assert.equal(await reminder.locator("time").count(), 1);
    assert.ok(await deadline.isVisible());
    await capture("returned-reminder");
    await page.keyboard.press("Enter");
    await page.locator('[data-focus-task="' + second.id + '"] [data-dismiss-reminder]').click();
    await page.locator("[data-focus-notice=NORMAL]").waitFor();
    stage = label + " restore from backlog";
    await page.locator("button[data-queue]").click();
    await page.locator('[data-pick="' + first.id + '"][data-placement=BACKLOG]').click();
    await move("NORMAL");
    stage = label + " Actions and Focus";
    await navigate("actions");
    console.log("Verified", label, "Today, Actions, Focus and queue persistence");

    stage = label + " second tab";
    const other = await context.newPage();
    other.on("pageerror", () => errors.push("Page error in second tab during " + stage));
    await other.goto(deep);
    await other.locator("[data-focus-task]").waitFor();
    await page.bringToFront();

    stage = label + " workspace logout";
    if (width < 500) await page.locator('button[aria-controls="mobile-more-menu"]:visible').click();
    await page.getByRole("button", { name: logout, exact: true }).click();
    await page.waitForURL(pathEnds("/login"));
    await page.locator("input[name=password]").waitFor();
    await signedOut();
    stage = label + " return to second tab after sign-out";
    await other.bringToFront();
    // Headless Chromium can report both pages focused without firing a focus event.
    await other.evaluate(() => window.dispatchEvent(new Event("focus")));
    await other.locator("[data-focus-task]").waitFor({ state: "detached" });
    assert.equal(await other.evaluate(async url => (await fetch(url)).status, endpoint), 401);
    await other.reload();
    await other.waitForURL(pathEnds("/login"));
    await other.close();
    stage = label + " protected history and deep link";
    await page.goBack();
    await page.waitForURL(pathEnds("/login"));
    await page.locator("input[name=password]").waitFor();
    assert.equal(await page.locator("[data-focus-task]").count(), 0);
    await page.goto(deep);
    await page.waitForURL(pathEnds("/login"));
    await page.locator("input[name=password]").waitFor();
    assert.equal(await page.locator("[data-focus-task]").count(), 0);

    stage = label + " second login";
    assert.ok((await login()) !== initial);
    stage = label + " API logout";
    assert.equal(await page.evaluate(async () => (await fetch("/api/auth/logout", { method: "POST" })).status), 200);
    await signedOut();
    if (errors.length) throw new Error(errors.join(", "));
    console.log("Verified", label, "logout, protected deep link, new session and API logout");
  } finally {
    await context.close().catch(() => undefined);
    await prisma.$transaction([
      prisma.session.updateMany({ where: { userId }, data: { expiresAt: new Date() } }),
      prisma.user.update({ where: { id: userId }, data: { passwordHash: "disabled$commitment-fixture" } }),
    ]);
  }
}

async function main() {
  checkCommitmentFixtureTarget();
  const origin = process.env.APP_URL;
  assert.ok(origin === "http://127.0.0.1:3174" || origin === "http://127.0.0.1:3175");
  assert.equal(process.env.MODEL_PROVIDER, "fake");
  assert.equal(process.env.CORGTEX_MEMBER_HOME, "1");
  await mkdir(folder, { recursive: true });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    for (const screen of screens) await exercise(browser, origin, screen);
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  // Playwright stack traces may include form values. Emit only the test step and safe diagnostics.
  console.error("Failed", stage);
  if (error instanceof Error && /^(Page error|HTTP [0-9]|Revoked session)/.test(error.message)) console.error(error.message);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
