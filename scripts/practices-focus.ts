// Run with tsx scripts/practices-focus.ts --built against the local test app.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { hashPassword, prisma, sessionCookieName, sha256 } from "@corgtex/shared";
import { createAction } from "../packages/domain/src/actions";
import { createSession } from "../packages/domain/src/auth";
import { completeUserWorkspaceOnboarding } from "../packages/domain/src/onboarding";
import { checkCommitmentFixtureTarget, seedCommitmentOrganizations } from "../packages/domain/src/testing/commitment-fixtures";

const origin = "http://127.0.0.1:3174";
const folder = ".artifacts/task-focus";
const day = 86_400_000;

async function capture(page: Page, name: string) {
  const original = page.viewportSize()!;
  const height = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll(".ws-main, .ws-main-content, [data-focus-task]")];
    if (document.documentElement.scrollWidth > innerWidth + 1 || nodes.some(n => n.scrollWidth > n.clientWidth + 1)) {
      throw new Error("Horizontal overflow at " + innerWidth + "px");
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    nodes.forEach(n => n.scrollTo({ top: 0, behavior: "instant" }));
    return Math.max(document.documentElement.scrollHeight, ...nodes.map(n => innerHeight + n.scrollHeight - n.clientHeight));
  });
  if (height > original.height) await page.setViewportSize({ ...original, height });
  await page.screenshot({ path: folder + "/" + name + ".png", fullPage: true, animations: "disabled" });
  if (height > original.height) await page.setViewportSize(original);
  console.log("Verified", name, original.width);
}

async function main() {
  checkCommitmentFixtureTarget();
  const built = process.argv.includes("--built");
  assert.deepEqual(process.argv.slice(2), built ? ["--built"] : []);
  assert.equal(process.env.APP_URL, origin);
  assert.equal(process.env.MODEL_PROVIDER, "fake");
  assert.equal(process.env.CORGTEX_MEMBER_HOME, "1");
  await mkdir(folder, { recursive: true });
  const [{ workspaceId, owner, partner }] = await seedCommitmentOrganizations(["startup"]);
  const { memberId, actor } = partner;
  const userId = actor.user.id;
  const today = Date.now();
  const due = (days: number) => new Date(today + days * day);
  const assign = (days: number, title: string, bodyMd?: string) => createAction(owner.actor, {
    workspaceId, assigneeMemberId: memberId, isPrivate: false, title, bodyMd, dueAt: due(days),
  });
  const first = await assign(7, "Confirm Saturday’s booking hours");
  const second = await assign(14, "Test the cancellation link", "Cancel a sample booking and check that the slot reopens.");
  const third = await assign(21, "Review the trial budget", "Compare last month’s scheduling costs with the new quote.");
  await completeUserWorkspaceOnboarding(actor, { workspaceId });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  const errors: string[] = [];

  async function open(locale: "en" | "es", width: number, from: "today" | "actions") {
    const { token } = await createSession(userId);
    const expiresAt = new Date(Date.now() + 10 * 60_000);
    await prisma.session.update({ where: { tokenHash: sha256(token) }, data: { expiresAt } });
    const context = await browser.newContext({ locale, viewport: { width, height: 860 }, serviceWorkers: "block" });
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.addCookies([{
      name: built ? "__Host-corgtex_session" : sessionCookieName(), secure: built,
      value: token, url: built ? "https://127.0.0.1:3174/" : origin,
      expires: Math.floor(expiresAt.getTime() / 1000), httpOnly: true, sameSite: "Lax",
    }]);
    const page = await context.newPage();
    page.setDefaultTimeout(built ? 20_000 : 120_000);
    page.on("pageerror", error => errors.push(error.message));
    const base = origin + "/" + locale + "/workspaces/" + workspaceId;
    assert.equal((await page.goto(base + "/" + from))?.status(), 200);
    await page.locator("a[data-focus-link]").click();
    await page.waitForURL(base + "/today?focus=1");
    return page;
  }

  try {
    await prisma.user.update({ where: { id: userId }, data: { passwordHash: hashPassword(randomUUID()) } });
    const desktop = await open("en", 1280, "today");
    const task = (page: Page, id: string) => page.locator('[data-focus-task="' + id + '"]');
    const work = (page: Page) => page.locator("button[data-work-on]");
    const message = (page: Page) => page.locator("textarea[name=message]");
    async function compose(page: Page, intent: string) {
      await work(page).click();
      await page.locator("select[name=intent]").selectOption(intent);
    }
    async function submit(page: Page, intent: string) {
      await page.locator("button[data-submit-task]").click();
      await page.locator('[data-focus-notice="' + intent + '"]').waitFor();
    }
    async function move(page: Page, placement: string) {
      await page.locator("button[data-organize]").click();
      await page.locator('button[data-move="' + placement + '"]').click();
      await page.locator('[data-focus-notice="' + placement + '"]').waitFor();
    }
    const action = () => prisma.action.findUniqueOrThrow({ where: { id: first.id } });
    const discussion = () => prisma.deliberationEntry.findMany({
      where: { workspaceId, parentType: "ACTION", parentId: first.id }, orderBy: { createdAt: "asc" },
      select: { authorUserId: true, bodyMd: true },
    });
    const card = task(desktop, first.id);
    await card.waitFor();
    assert.equal(await desktop.locator("[data-focus-task]:visible").count(), 1);
    assert.equal(await card.locator("h1").innerText(), first.title);
    await capture(desktop, "01-question");
    await compose(desktop, "question");
    const draft = await message(desktop).inputValue();
    assert.ok(draft.trim());
    const question = "Can you confirm when the last booking should end on Saturday?";
    await message(desktop).fill(question);
    assert.deepEqual(await discussion(), []);
    await capture(desktop, "02-draft");
    await submit(desktop, "question");
    assert.ok((await card.innerText()).includes(question));
    assert.deepEqual(await discussion(), [{ authorUserId: userId, bodyMd: question }]);
    await compose(desktop, "call");
    assert.ok((await message(desktop).inputValue()).trim());
    assert.notEqual(await message(desktop).inputValue(), draft);
    const call = "Could we talk for ten minutes tomorrow at 10:00 UTC to agree on hours?";
    await message(desktop).fill(call);
    await submit(desktop, "call");
    assert.deepEqual((await discussion()).map(entry => entry.bodyMd), [question, call]);
    assert.equal(await prisma.meeting.count({ where: { workspaceId } }), 0);
    await desktop.emulateMedia({ media: "print" });
    assert.equal(await card.isVisible(), false);
    await desktop.emulateMedia({ media: null });

    await move(desktop, "skip");
    await task(desktop, second.id).waitFor();
    assert.equal(await prisma.actionFocus.count({ where: { workspaceId } }), 0);
    await move(desktop, "PRIORITY");
    // A fresh signed-in browser must see personal ordering, but the same shared deadlines.
    const phone = await open("es", 320, "actions");
    await task(phone, second.id).waitFor();
    await capture(phone, "03-priority-es");
    await move(phone, "NORMAL");
    await phone.reload();
    await task(phone, first.id).waitFor();
    const before = Date.now();
    await move(phone, "REMIND");
    await task(phone, second.id).waitFor();
    const reminder = await prisma.actionFocus.findFirstOrThrow({ where: { workspaceId, actionId: first.id, memberId } });
    const when = reminder.remindAt!.getTime();
    assert.ok(when >= before + 2 * day && when <= Date.now() + 2 * day);
    await move(phone, "BACKLOG");
    await task(phone, third.id).waitFor();
    await phone.reload();
    await task(phone, third.id).waitFor();
    await phone.locator("button[data-queue]").click();
    const pick = (id: string, placement: string) => phone.locator('button[data-pick="' + id + '"][data-placement="' + placement + '"]');
    await pick(first.id, "REMIND").waitFor();
    await pick(second.id, "BACKLOG").waitFor();
    const leftEdges = await phone.locator("[data-pick] strong").evaluateAll(items =>
      items.map(item => Math.round(item.getBoundingClientRect().left)));
    assert.equal(new Set(leftEdges).size, 1, "All task titles should align in the queue");
    await capture(phone, "04-queue-es");
    await pick(second.id, "BACKLOG").click();
    await task(phone, second.id).waitFor();
    await move(phone, "NORMAL");
    await phone.locator("button[data-queue]").click();
    await pick(first.id, "REMIND").click();
    await task(phone, first.id).waitFor();
    await phone.locator("button[data-organize]").click();
    assert.equal(await phone.locator('button[data-move="skip"]').count(), 0);
    await phone.locator('button[data-move="NORMAL"]').click();
    await phone.locator('[data-focus-notice="NORMAL"]').waitFor();
    assert.equal(await prisma.actionFocus.count({ where: { workspaceId } }), 0);
    for (const original of [first, second, third]) {
      const saved = await prisma.action.findUniqueOrThrow({ where: { id: original.id } });
      assert.equal(saved.version, original.version);
      assert.equal(saved.priority, original.priority);
      assert.deepEqual(saved.dueAt, original.dueAt);
      assert.equal(saved.status, "OPEN");
    }

    await compose(phone, "edit");
    const title = "Publish Saturday’s booking hours";
    const body = "The last appointment must finish by 16:00 UTC. Update the booking form and opening hours.";
    const date = due(6).toISOString().slice(0, 10);
    await phone.locator("input[name=title]").fill(title);
    await phone.locator("textarea[name=bodyMd]").fill(body);
    await phone.locator("input[name=dueAt]").fill(date);
    await capture(phone, "05-edit-es");
    await submit(phone, "edit");
    const edited = await action();
    assert.equal(edited.title, title);
    assert.equal(edited.bodyMd, body);
    assert.equal(edited.dueAt?.toISOString(), date + "T00:00:00.000Z");
    await compose(phone, "start");
    await submit(phone, "start");
    assert.equal((await action()).status, "IN_PROGRESS");
    await compose(phone, "complete");
    const note = "The booking form now stops taking appointments at 16:00 UTC.";
    await message(phone).fill(note);
    await capture(phone, "06-complete-es");
    await submit(phone, "complete");
    await task(phone, second.id).waitFor();
    const completed = await action();
    assert.equal(completed.status, "COMPLETED");
    assert.equal(completed.completedVia, note);
    await phone.reload();
    await task(phone, second.id).waitFor();
    await phone.locator("button[data-queue]").click();
    await pick(second.id, "NORMAL").waitFor();
    assert.equal(await phone.locator('[data-pick="' + first.id + '"]').count(), 0);
    await pick(second.id, "NORMAL").click();
    await move(phone, "skip");
    await task(phone, third.id).waitFor();
    await move(phone, "skip");
    assert.equal(await phone.locator("[data-focus-task]").count(), 0);
    await phone.locator("button[data-queue]").click();
    await pick(second.id, "NORMAL").click();
    await task(phone, second.id).waitFor();
    assert.deepEqual(errors, []);
    console.log("Two sessions, private queue, editable discussion, task updates and completion passed.");
  } finally {
    await browser.close().catch(() => undefined);
    await prisma.$transaction([
      prisma.session.updateMany({ where: { userId }, data: { expiresAt: new Date() } }),
      prisma.user.update({ where: { id: userId }, data: { passwordHash: "disabled$commitment-fixture" } }),
    ]);
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "Task focus walkthrough failed.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
