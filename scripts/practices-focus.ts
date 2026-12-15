// Run with tsx scripts/practices-focus.ts --built against the local test app.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type Locator, type Page } from "playwright";
import { hashPassword, prisma, sessionCookieName, sha256 } from "@corgtex/shared";
import { createAction, createActionChecklistItem } from "../packages/domain/src/actions";
import { createSession } from "../packages/domain/src/auth";
import { postDeliberationEntry } from "../packages/domain/src/deliberation";
import { renderFocusSuggestion } from "../packages/domain/src/focus-suggestion";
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
  const notes = "Cancel a sample booking and check that the slot reopens. Try the web form or the app.";
  const second = await assign(14, "Test the cancellation link", notes);
  const comparison = "Compare last month’s scheduling costs with the new quote";
  const third = await assign(21, "Review the trial budget", comparison + ".");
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
    const aiCalls: string[] = [];
    desktop.on("request", request => {
      if (request.url().endsWith("/suggest")) aiCalls.push(request.url());
    });
    const task = (page: Page, id: string) => page.locator('[data-focus-task="' + id + '"]');
    const message = (page: Page) => page.locator("textarea[name=message]");
    const intent = (card: Locator) => card.locator("form[data-intent]").getAttribute("data-intent");
    const choice = (page: Page, value: string) => page.locator('button[data-intent-choice="' + value + '"]');
    async function checkReplies(page: Page) {
      assert.equal(await page.locator("[data-focus-task] select").count(), 0);
      // Inspect layout rows independently of the button's hover animation.
      const rows = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLButtonElement>("[data-replies] button"), node => node.offsetTop));
      assert.equal(new Set(rows).size, 1, "Keep quick replies on one line");
      for (const value of ["question", "call", "comment"]) {
        const option = choice(page, value);
        assert.ok(await option.isVisible() && await option.isEnabled(), value + " must be available directly");
        assert.equal(await option.getAttribute("type"), "button");
        assert.ok((await option.innerText()).trim(), value + " needs a visible label");
        assert.ok(await option.evaluate(el => el.getBoundingClientRect().height >= 44), value + " needs a touch target");
      }
    }
    async function compose(page: Page, value: string) {
      if (!["question", "call", "comment"].includes(value)) await page.locator("[data-task-actions]").click();
      await choice(page, value).click();
      assert.equal(await intent(page.locator("[data-focus-task]")), value);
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
    const discussion = (parentId = first.id) => prisma.deliberationEntry.findMany({
      where: { workspaceId, parentType: "ACTION", parentId }, orderBy: { createdAt: "asc" },
      select: { authorUserId: true, bodyMd: true },
    });
    const card = task(desktop, first.id);
    await card.waitFor();
    assert.equal(await desktop.locator("[data-focus-task]:visible").count(), 1);
    assert.equal(await card.locator("h1").innerText(), first.title);
    assert.equal(await card.locator("[data-suggest]").count(), 0, "Fake provider must not offer AI");
    assert.equal(await intent(card), "question");
    await checkReplies(desktop);
    assert.equal(await choice(desktop, "question").getAttribute("aria-pressed"), "true");
    assert.ok(await message(desktop).isVisible() && await message(desktop).isEditable());
    await capture(desktop, "01-question");
    const draft = await message(desktop).inputValue();
    assert.ok(draft.trim());
    const question = "Can you confirm when the last booking should end on Saturday?";
    await message(desktop).fill(question);
    const more = card.locator("[data-task-actions]");
    await more.press("Enter");
    await choice(desktop, "edit").waitFor();
    await choice(desktop, "edit").press("Escape");
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    assert.ok(await more.evaluate(el => el === document.activeElement));
    assert.equal(await message(desktop).inputValue(), question);
    await choice(desktop, "call").press("Enter");
    assert.equal(await choice(desktop, "question").getAttribute("aria-pressed"), "false");
    assert.equal(await choice(desktop, "call").getAttribute("aria-pressed"), "true");
    assert.notEqual(await message(desktop).inputValue(), question);
    await compose(desktop, "comment");
    assert.equal(await message(desktop).inputValue(), "");
    assert.ok(await card.locator("[data-submit-task]").isDisabled());
    await message(desktop).fill("Checking the booking sheet.");
    await compose(desktop, "call");
    await compose(desktop, "comment");
    assert.equal(await message(desktop).inputValue(), "Checking the booking sheet.");
    await compose(desktop, "question");
    assert.equal(await message(desktop).inputValue(), question);
    await desktop.setViewportSize({ width: 320, height: 640 });
    await checkReplies(desktop);
    await capture(desktop, "02-question-phone");
    await desktop.setViewportSize({ width: 1280, height: 860 });
    assert.deepEqual(await discussion(), []);
    await capture(desktop, "02-draft");
    await submit(desktop, "question");
    assert.ok((await card.innerText()).includes(question));
    assert.deepEqual(await discussion(), [{ authorUserId: userId, bodyMd: question }]);
    assert.equal(await intent(card), "wait");
    assert.deepEqual(aiCalls, [], "Asking once must not automatically request another question");
    await capture(desktop, "09-wait");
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

    // Only simulate availability and the model response. The task, draft and queue use the real app.
    const taskUrl = (id: string) => origin + "/api/workspaces/" + workspaceId + "/focus/" + id;
    const endpoint = taskUrl(second.id);
    const suggestion = renderFocusSuggestion({
      issue: "choice", quote: "the web form", alternative: "the app",
    }, { title: second.title, notes }, "en");
    const plan = renderFocusSuggestion({ issue: "plan", quote: comparison },
      { title: third.title, notes: comparison + "." }, "en");
    const requests: unknown[] = [];
    await desktop.route(url => [endpoint, taskUrl(third.id)].includes(url.href), async route => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch({ headers: await route.request().allHeaders(), maxRedirects: 0 });
      if (!response.ok()) return route.fulfill({ response });
      await route.fulfill({ response, json: { ...await response.json(), canSuggest: true } });
    });
    let finishSuggestion!: () => void;
    const delayed = new Promise<void>(resolve => { finishSuggestion = resolve; });
    await desktop.route(endpoint + "/suggest", async route => {
      requests.push({ method: route.request().method(), body: route.request().postDataJSON() });
      if (requests.length === 3) await delayed;
      return requests.length === 2 ? route.fulfill({ status: 503, json: {} }) : route.fulfill({ json: suggestion });
    });
    await desktop.route(taskUrl(third.id) + "/suggest", route => route.fulfill({ json: plan }));
    await move(desktop, "skip");
    const next = task(desktop, second.id);
    await next.waitFor();
    assert.equal(await prisma.actionFocus.count({ where: { workspaceId } }), 0);
    await compose(desktop, "call");
    const privateDraft = "Could we test this together on a short call tomorrow?";
    await message(desktop).fill(privateDraft);
    assert.ok((await next.innerText()).includes(notes), "Keep instructions visible during composition");
    await capture(desktop, "08-context");
    assert.deepEqual(requests, [], "Opening a task or editing a draft must not call AI");
    await next.locator("[data-suggest]").click();
    await next.locator("[data-dismiss-suggestion]").waitFor();
    assert.equal(await next.locator("[data-intent-choice]:visible").count(), 0, "Keep the AI preview separate");
    assert.deepEqual(requests, [{ method: "POST", body: {
      expectedVersion: second.version, expectedUpdatedAt: second.updatedAt.toISOString(), locale: "en",
    } }]);
    const preview = await next.innerText();
    assert.ok(preview.includes(notes) && preview.includes(suggestion.reason));
    assert.ok(preview.replace(notes, "").includes(suggestion.quote), "Show the supporting excerpt with the draft");
    assert.equal(await message(desktop).inputValue(), suggestion.draft);
    await capture(desktop, "07-assist");
    const viewport = desktop.viewportSize()!;
    await desktop.setViewportSize({ width: 320, height: 640 });
    const button = next.locator("[data-submit-task]");
    await button.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const bottom = document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 1);
      if (rect.bottom > innerHeight || !el.contains(bottom)) throw new Error("Task action obscured on small phones");
    });
    await desktop.setViewportSize(viewport);
    await message(desktop).fill("Which platform should we test first?");
    await desktop.locator("button[data-queue]").click();
    await desktop.locator("button[data-queue]").click();
    assert.equal(await message(desktop).inputValue(), "Which platform should we test first?");
    await next.locator("[data-dismiss-suggestion]").click();
    assert.equal(await intent(next), "call");
    assert.equal(await message(desktop).inputValue(), privateDraft);
    await next.locator("[data-suggest]").click();
    await next.locator("[data-assist-error]").waitFor();
    assert.ok(await message(desktop).isEditable());
    assert.equal(await message(desktop).inputValue(), privateDraft);
    assert.equal(requests.length, 2);
    const pending = desktop.waitForRequest(endpoint + "/suggest");
    const aborted = desktop.waitForEvent("requestfailed", request => request.url() === endpoint + "/suggest");
    await next.locator("[data-suggest]").click();
    await pending;
    assert.ok(await next.locator("[data-submit-task]").isDisabled());
    await message(desktop).fill("Draft while waiting");
    await aborted;
    finishSuggestion();
    assert.ok(await next.locator("[data-submit-task]").isEnabled());
    assert.equal(await message(desktop).inputValue(), "Draft while waiting");
    await message(desktop).fill(privateDraft);
    await move(desktop, "skip");
    const budget = task(desktop, third.id);
    await budget.waitFor();
    await compose(desktop, "call");
    assert.notEqual(await message(desktop).inputValue(), privateDraft);
    const budgetDraft = "Could we review the budget on Wednesday?";
    await message(desktop).fill(budgetDraft);
    await budget.locator("[data-suggest]").click();
    await budget.locator("[data-dismiss-suggestion]").waitFor();
    assert.equal(await intent(budget), "comment");
    assert.equal(await budget.locator("[data-submit-task]").innerText(), "Post update");
    assert.equal(await message(desktop).inputValue(), plan.draft);
    assert.ok(plan.draft.includes(comparison) && await message(desktop).isEditable());
    await capture(desktop, "10-plan");
    await message(desktop).fill("Compare the quote against the last two months.");
    await budget.locator("[data-dismiss-suggestion]").click();
    assert.equal(await intent(budget), "call");
    assert.equal(await message(desktop).inputValue(), budgetDraft);
    assert.deepEqual(await discussion(third.id), []);
    await desktop.locator("button[data-queue]").click();
    await desktop.locator('button[data-pick="' + second.id + '"]').click();
    await next.waitFor();
    assert.equal(await message(desktop).inputValue(), privateDraft, "Restore this task's draft after a skip");
    assert.deepEqual(await discussion(second.id), [], "Preview, editing and skipping must not post a reply");
    await move(desktop, "PRIORITY");
    // A fresh signed-in browser must see personal ordering, but the same shared deadlines.
    const phone = await open("es", 320, "actions");
    await task(phone, second.id).waitFor();
    await checkReplies(phone);
    await capture(phone, "03-priority-es");
    await move(phone, "NORMAL");
    await phone.reload();
    await task(phone, first.id).waitFor();
    assert.equal(await intent(task(phone, first.id)), "wait");
    const before = Date.now();
    await submit(phone, "REMIND");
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
    // A committed reply with a lost response must be checked on reload.
    // Opening and closing Queue cannot make the same draft submittable again.
    await phone.route(endpoint, async route => {
      if (route.request().method() !== "POST") return route.fallback();
      const response = await route.fetch({ headers: await route.request().allHeaders(), maxRedirects: 0 });
      assert.equal(response.status(), 201);
      await route.abort("failed");
    });
    await compose(phone, "comment");
    await message(phone).fill("I tested the web form.");
    await phone.locator("[data-submit-task]").click();
    await phone.locator("[data-task-focus] [role=alert]").waitFor();
    assert.ok(await phone.locator("[data-queue]").isDisabled());
    assert.ok(await phone.locator("[data-submit-task]").isDisabled());
    assert.deepEqual((await discussion(second.id)).map(entry => entry.bodyMd), ["I tested the web form."]);

    // New tasks arrive in due-date order. Use the same session and the real
    // conversation, checklist, revision checks and queue with no AI overrides.
    const keys = await assign(1, "Open the workshop", "Waiting for the venue keys.");
    const setup = await assign(2, "Prepare the repair desk");
    const steps = ["Set up the benches", "Check the step-free route"];
    for (const title of steps) await createActionChecklistItem(owner.actor, { workspaceId, actionId: setup.id, title });
    const room = await assign(3, "Choose a room for Saturday", "We need space for two benches.");
    const reply = (bodyMd: string) => postDeliberationEntry(owner.actor, {
      workspaceId, parentType: "ACTION", parentId: room.id, entryType: "REACTION", bodyMd,
    });
    const confirmed = "Confirmed: Use the lobby for both benches.";
    await reply(confirmed);
    const callsBefore = aiCalls.length;
    await desktop.setViewportSize({ width: 390, height: 844 });
    await desktop.reload();
    const blocked = task(desktop, keys.id);
    await blocked.waitFor();
    assert.equal(await intent(blocked), "question");
    await checkReplies(desktop);
    assert.match(await message(desktop).inputValue(), /venue keys/i);
    await capture(desktop, "11-blocked");
    await move(desktop, "skip");
    assert.deepEqual(await discussion(keys.id), []);

    const checklist = task(desktop, setup.id);
    await checklist.waitFor();
    assert.equal(await intent(checklist), "step");
    assert.ok((await checklist.innerText()).includes(steps[0]));
    await capture(desktop, "12-checklist");
    await checklist.locator("[data-submit-task]").click();
    await checklist.getByText(steps[1]).first().waitFor();
    const savedSteps = await prisma.actionChecklistItem.findMany({
      where: { workspaceId, actionId: setup.id }, orderBy: { sortOrder: "asc" },
      select: { completedAt: true },
    });
    assert.deepEqual(savedSteps.map(step => Boolean(step.completedAt)), [true, false]);
    assert.equal(await intent(checklist), "step");
    const finalStep = desktop.waitForResponse(response =>
      response.url() === taskUrl(setup.id) && response.request().method() === "PATCH");
    await checklist.locator("[data-submit-task]").click();
    assert.ok((await finalStep).ok());
    assert.equal(await prisma.actionChecklistItem.count({
      where: { workspaceId, actionId: setup.id, completedAt: null },
    }), 0);
    assert.equal((await prisma.action.findUniqueOrThrow({ where: { id: setup.id } })).status, "OPEN");
    await move(desktop, "skip");

    const answered = task(desktop, room.id);
    await answered.waitFor();
    assert.equal(await intent(answered), "note");
    assert.ok((await answered.innerText()).includes(confirmed));
    assert.match(await message(desktop).inputValue(), /use the lobby for both benches/i);
    assert.ok(await message(desktop).isEditable());
    assert.deepEqual((await discussion(room.id)).map(entry => entry.bodyMd), [confirmed]);
    await capture(desktop, "13-answer");
    await message(desktop).fill("Let's use the lobby and leave the ramp clear.");
    await compose(desktop, "call");
    await compose(desktop, "note");
    assert.equal(await message(desktop).inputValue(), "Let's use the lobby and leave the ramp clear.");
    const correction = "The lobby is now closed for repairs.";
    await reply(correction);
    const stale = desktop.waitForResponse(response =>
      response.url() === taskUrl(room.id) && response.request().method() === "PATCH");
    await answered.locator("[data-submit-task]").click();
    assert.equal((await stale).status(), 409);
    await desktop.locator("[data-task-focus] [role=alert]").waitFor();
    assert.deepEqual((await discussion(room.id)).map(entry => entry.bodyMd), [confirmed, correction]);
    const currentRoom = () => prisma.action.findUniqueOrThrow({ where: { id: room.id } });
    assert.equal((await currentRoom()).bodyMd, room.bodyMd);
    const replacement = "Confirmed: Use the studio for both benches.";
    await reply(replacement);
    await desktop.reload();
    await desktop.locator("button[data-queue]").click();
    await desktop.locator('[data-pick="' + room.id + '"]').click();
    await answered.waitFor();
    assert.equal(await message(desktop).inputValue(), "Use the studio for both benches.");
    const finalNote = "Use the studio and leave the entrance clear.";
    await message(desktop).fill(finalNote);
    await submit(desktop, "note");
    assert.equal((await currentRoom()).bodyMd, room.bodyMd + "\n\n" + finalNote);
    assert.equal((await currentRoom()).status, "OPEN");
    assert.notEqual(await intent(answered), "note");
    assert.deepEqual((await discussion(room.id)).map(entry => entry.bodyMd), [confirmed, correction, replacement]);
    await capture(desktop, "14-saved");
    await answered.locator("[data-task-actions]").click();
    await choice(desktop, "edit").waitFor();
    assert.equal(await choice(desktop, "note").count(), 0, "A saved note must not be offered again");
    assert.equal(aiCalls.length, callsBefore, "Local preparations must not send discussion or checklist content to AI");
    assert.deepEqual(errors, []);
    console.log("Two sessions, private queue, draft recovery, simulated AI, checklist progress, stale replies and completion passed.");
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
