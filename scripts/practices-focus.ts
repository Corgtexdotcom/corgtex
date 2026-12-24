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
  const first = await assign(7, "Confirm client onboarding hours");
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
    const message = (page: Page) => page.locator("textarea[name=message], form[data-intent=comment] textarea[name=other]");
    const intent = (card: Locator) => card.locator("form[data-intent]").getAttribute("data-intent");
    const choice = (page: Page, value: string) => page.locator('button[data-intent-choice="' + value + '"]');
    const answer = (page: Page, value: string) => page.locator('input[name=reply][value="' + value + '"]');
    async function checkReplies(page: Page) {
      assert.equal(await page.locator("[data-focus-task] select").count(), 0);
      assert.equal(await page.locator("[data-replies] input[type=radio]").count(), 3);
      assert.equal(await page.locator("[data-replies] input:checked").count(), 1);
      assert.ok(await page.locator("textarea[name=other]").isEditable());
      for (const key of ["question", "call", "other"]) {
        const row = page.locator('[data-replies] [data-choice="' + key + '"]');
        assert.ok(await row.isVisible() && await answer(page, key).isEnabled(), key + " must be available directly");
        const text = await row.evaluate(el => el.querySelector("textarea")?.value || el.textContent);
        if (key !== "other") assert.ok(text?.includes("?"), key + " must show a full reply");
        assert.ok(await row.evaluate(el => el.getBoundingClientRect().height >= 44), key + " needs a touch target");
      }
    }
    async function compose(page: Page, value: string) {
      if (["question", "call", "comment"].includes(value)) {
        const open = page.locator("[data-open-reply]");
        if (await open.isVisible()) await open.click();
        await answer(page, value === "comment" ? "other" : value).check();
      } else {
        await page.locator("[data-task-actions]").click();
        await choice(page, value).click();
      }
      assert.equal(await intent(page.locator("[data-focus-task]")), value);
    }
    async function submit(page: Page, intent: string) {
      await page.locator("button[data-submit-task]").click();
      await page.locator('[data-focus-notice="' + intent + '"]').waitFor();
    }
    async function checkActions(page: Page, placement = "NORMAL") {
      const toolbar = page.locator('[data-queue-actions][role="group"]');
      const buttons = toolbar.locator("button[data-move]");
      const active = placement !== "REMIND" && placement !== "BACKLOG";
      assert.ok(await toolbar.isVisible());
      assert.equal(await page.locator("[data-organize]").count(), 0);
      const expected = [
        ...(active ? ["skip"] : []),
        placement === "REMIND" ? "NORMAL" : "REMIND",
        placement === "BACKLOG" ? "NORMAL" : "BACKLOG",
        placement === "PRIORITY" ? "NORMAL" : "PRIORITY",
      ];
      assert.deepEqual(await buttons.evaluateAll(nodes => nodes.map(el => el.getAttribute("data-move"))), expected);
      const labels = new Set<string>();
      for (const button of await buttons.all()) {
        assert.equal(await button.getAttribute("type"), "button");
        const label = await button.getAttribute("aria-label");
        assert.ok(label?.trim());
        assert.equal(await button.getAttribute("title"), label);
        labels.add(label!);
        assert.equal((await button.innerText()).trim(), "");
        assert.ok(await button.evaluate(el => {
          const box = el.getBoundingClientRect();
          const title = el.closest("article")!.querySelector("h1")!.getBoundingClientRect();
          return box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth && box.bottom <= title.top;
        }), "Queue icons must fit above the title with a full touch target");
      }
      assert.equal(labels.size, expected.length);
      assert.equal(await toolbar.locator("[aria-pressed]").getAttribute("aria-pressed"), String(placement === "PRIORITY"));
    }
    async function move(page: Page, placement: string, key?: "Space" | "Enter") {
      const button = page.locator('[data-queue-actions] button[data-move="' + placement + '"]');
      if (key) await button.press(key);
      else await button.click();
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
    await checkActions(desktop);
    await checkReplies(desktop);
    assert.ok(await answer(desktop, "question").isChecked());
    assert.doesNotMatch(await card.innerText(), /Recommended/);
    assert.ok(await message(desktop).isVisible() && await message(desktop).isEditable());
    await capture(desktop, "01-question");
    const draft = await message(desktop).inputValue();
    assert.ok(draft.trim());
    const question = "When should the last onboarding call end on Friday?";
    await message(desktop).fill(question);
    const more = card.locator("[data-task-actions]");
    await more.press("Enter");
    await choice(desktop, "edit").waitFor();
    await choice(desktop, "edit").press("Escape");
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    assert.ok(await more.evaluate(el => el === document.activeElement));
    assert.equal(await message(desktop).inputValue(), question);
    await answer(desktop, "question").press("ArrowDown");
    assert.equal(await answer(desktop, "question").isChecked(), false);
    assert.ok(await answer(desktop, "call").isChecked());
    await answer(desktop, "call").press("Enter");
    assert.deepEqual(await discussion(), [], "Confirm only with the explicit post action");
    assert.notEqual(await message(desktop).inputValue(), question);
    const other = desktop.locator("textarea[name=other]");
    await other.fill("  ");
    assert.ok(await answer(desktop, "other").isChecked());
    assert.ok(await card.locator("[data-submit-task]").isDisabled());
    await other.fill("I’ll check with the onboarding team.");
    await capture(desktop, "02-other");
    await compose(desktop, "call");
    await compose(desktop, "comment");
    assert.equal(await message(desktop).inputValue(), "I’ll check with the onboarding team.");
    await compose(desktop, "question");
    assert.equal(await message(desktop).inputValue(), question);
    await desktop.setViewportSize({ width: 320, height: 640 });
    await checkReplies(desktop);
    await checkActions(desktop);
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
    const queueUrl = origin + "/api/workspaces/" + workspaceId + "/focus";
    const taskUrl = (id: string) => queueUrl + "/" + id;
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
    let finishMoveSuggestion!: () => void;
    const delayedMove = new Promise<void>(resolve => { finishMoveSuggestion = resolve; });
    await desktop.route(endpoint + "/suggest", async route => {
      requests.push({ method: route.request().method(), body: route.request().postDataJSON() });
      if (requests.length === 3) await delayed;
      if (requests.length === 4) await delayedMove;
      return requests.length === 2 ? route.fulfill({ status: 503, json: {} }) : route.fulfill({ json: suggestion });
    });
    await desktop.route(taskUrl(third.id) + "/suggest", route => route.fulfill({ json: plan }));
    await move(desktop, "skip", "Space");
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
    assert.equal(await next.locator("[data-replies], [data-open-reply]").count(), 0, "Keep the AI preview separate");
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
    // A connection failure hides both drafts until a fresh check confirms
    // the same assignment. Restoring the edit must not prompt the model again.
    await desktop.route(queueUrl, route => route.abort("internetdisconnected"), { times: 1 });
    await desktop.evaluate(() => window.dispatchEvent(new Event("focus")));
    await desktop.locator("[data-check-task]").waitFor();
    assert.equal(await next.count(), 0);
    await desktop.locator("[data-check-task]").press("Enter");
    await next.locator("[data-dismiss-suggestion]").waitFor();
    assert.equal(await message(desktop).inputValue(), "Which platform should we test first?");
    assert.equal(requests.length, 1);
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
    const movePending = desktop.waitForRequest(endpoint + "/suggest");
    const moveAborted = desktop.waitForEvent("requestfailed", request => request.url() === endpoint + "/suggest");
    await next.locator("[data-suggest]").click();
    await movePending;
    await move(desktop, "PRIORITY", "Enter");
    await moveAborted;
    finishMoveSuggestion();
    await checkActions(desktop, "PRIORITY");
    assert.equal(await message(desktop).inputValue(), privateDraft);
    assert.deepEqual(await discussion(second.id), []);
    // A fresh signed-in browser must see personal ordering, but the same shared deadlines.
    const phone = await open("es", 320, "actions");
    await task(phone, second.id).waitFor();
    await checkActions(phone, "PRIORITY");
    assert.equal(await phone.locator("[data-replies]").count(), 0);
    await capture(phone, "03-priority-es");
    await phone.locator("[data-open-reply]").click();
    await checkReplies(phone);
    await capture(phone, "03-replies-es");
    const pendingReply = "Comprobaré el enlace con el cliente.";
    await message(phone).fill(pendingReply);
    await move(phone, "NORMAL");
    await checkActions(phone);
    // A reminder is available even when the primary action is a team reply.
    await move(phone, "REMIND");
    await task(phone, first.id).waitFor();
    await phone.locator("button[data-queue]").click();
    const pick = (id: string, placement: string) => phone.locator('button[data-pick="' + id + '"][data-placement="' + placement + '"]');
    await pick(second.id, "REMIND").click();
    await task(phone, second.id).waitFor();
    await checkActions(phone, "REMIND");
    assert.equal(await message(phone).inputValue(), pendingReply);
    assert.deepEqual(await discussion(second.id), []);
    // Once it comes back, the bell can snooze it again or the reminder can be dismissed.
    const matured = await prisma.actionFocus.updateMany({
      where: { workspaceId, memberId, actionId: second.id, placement: "REMIND" },
      data: { remindAt: new Date(Date.now() - 1000) },
    });
    assert.equal(matured.count, 1);
    await phone.reload();
    await task(phone, second.id).waitFor();
    await checkActions(phone);
    await phone.locator("[data-dismiss-reminder]").click();
    await phone.locator('[data-focus-notice="NORMAL"]').waitFor();
    assert.equal(await phone.locator("[data-dismiss-reminder]").count(), 0);
    await phone.reload();
    // Reload preserves the explicit pick. Start a fresh pass to test due order.
    await task(phone, second.id).waitFor();
    assert.equal(new URL(phone.url()).searchParams.get("pick"), second.id);
    await phone.goto(new URL("?focus=1", phone.url()).href);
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
    await pick(first.id, "REMIND").waitFor();
    await pick(second.id, "BACKLOG").waitFor();
    const leftEdges = await phone.locator("[data-pick] strong").evaluateAll(items =>
      items.map(item => Math.round(item.getBoundingClientRect().left)));
    assert.equal(new Set(leftEdges).size, 1, "All task titles should align in the queue");
    await capture(phone, "04-queue-es");
    await pick(second.id, "BACKLOG").click();
    await task(phone, second.id).waitFor();
    await checkActions(phone, "BACKLOG");
    await move(phone, "NORMAL");
    await phone.locator("button[data-queue]").click();
    await pick(first.id, "REMIND").click();
    await task(phone, first.id).waitFor();
    await checkActions(phone, "REMIND");
    await move(phone, "NORMAL");
    assert.equal(await prisma.actionFocus.count({ where: { workspaceId } }), 0);
    for (const original of [first, second, third]) {
      const saved = await prisma.action.findUniqueOrThrow({ where: { id: original.id } });
      assert.equal(saved.version, original.version);
      assert.equal(saved.priority, original.priority);
      assert.deepEqual(saved.dueAt, original.dueAt);
      assert.equal(saved.status, "OPEN");
    }

    await compose(phone, "edit");
    const title = "Publish client onboarding hours";
    const body = "Onboarding calls must finish by 16:00 UTC. Update the client portal.";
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
    const note = "The client portal now shows onboarding calls ending at 16:00 UTC.";
    await message(phone).fill(note);
    await capture(phone, "06-complete-es");
    // Completion advances the queue. A lost read should confirm the write
    // without offering to reopen the assignment that just closed.
    await phone.route(queueUrl, route => route.abort("internetdisconnected"), { times: 1 });
    await phone.locator("[data-submit-task]").press("Enter");
    await phone.locator('[data-focus-notice="saved"]').waitFor();
    assert.equal(await phone.locator("[data-check-task], [data-focus-task]").count(), 0);
    await phone.locator("[data-task-focus] [role=alert] a:focus").press("Enter");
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
    // A committed reply with a lost response must be checked on the same assignment.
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
    assert.equal(await phone.locator("[data-queue-actions] button:enabled").count(), 0);
    assert.deepEqual((await discussion(second.id)).map(entry => entry.bodyMd), ["I tested the web form."]);

    await phone.locator("[data-check-task]").press("Enter");
    await phone.locator("[data-task-focus] [role=alert]").waitFor({ state: "hidden" });
    await task(phone, second.id).locator("summary").filter({ hasText: "I tested the web form." }).waitFor();
    await compose(phone, "comment");
    assert.equal(await message(phone).inputValue(), "");
    assert.deepEqual((await discussion(second.id)).map(entry => entry.bodyMd), ["I tested the web form."]);

    // New tasks arrive in due-date order. Use the same session and the real
    // conversation, checklist, revision checks and queue with no AI overrides.
    const launch = await assign(1, "Launch the client portal", "Waiting for the client signoff.");
    const setup = await assign(2, "Prepare the CRM migration");
    const steps = ["Validate the source accounts", "Reconcile the import totals"];
    for (const title of steps) await createActionChecklistItem(owner.actor, { workspaceId, actionId: setup.id, title });
    const billing = await assign(3, "Select a billing data source", "Confirm the source for monthly billing.");
    const reply = (bodyMd: string) => postDeliberationEntry(owner.actor, {
      workspaceId, parentType: "ACTION", parentId: billing.id, entryType: "REACTION", bodyMd,
    });
    const confirmed = "Confirmed: Use the finance export for billing.";
    await reply(confirmed);
    const callsBefore = aiCalls.length;
    await desktop.setViewportSize({ width: 390, height: 844 });
    await desktop.goto(new URL("?focus=1", desktop.url()).href);
    const blocked = task(desktop, launch.id);
    await blocked.waitFor();
    assert.equal(await intent(blocked), "question");
    await checkReplies(desktop);
    assert.match(await message(desktop).inputValue(), /client signoff/i);
    assert.match(await blocked.innerText(), /Recommended/);
    await capture(desktop, "11-blocked");
    await move(desktop, "skip");
    assert.deepEqual(await discussion(launch.id), []);

    const checklist = task(desktop, setup.id);
    await checklist.waitFor();
    assert.equal(await intent(checklist), "step");
    assert.ok((await checklist.innerText()).includes(steps[0]));
    assert.equal(await checklist.locator("[data-replies]").count(), 0);
    assert.ok(await checklist.locator("[data-open-reply]").isVisible());
    await capture(desktop, "12-checklist");
    // The first step commits, but its follow-up read is interrupted. A queue
    // reload would lose the skipped task order and reopen the client portal.
    await desktop.route(queueUrl, route => route.abort("internetdisconnected"), { times: 1 });
    await checklist.locator("[data-submit-task]").press("Enter");
    const retryStep = desktop.locator("[data-check-task]:focus");
    await retryStep.waitFor();
    assert.ok(await desktop.locator('[data-focus-notice="saved"]').isVisible());
    assert.equal(await desktop.locator("[data-focus-task]").count(), 0);
    await desktop.keyboard.press("Enter");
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

    const answered = task(desktop, billing.id);
    await answered.waitFor();
    assert.equal(await intent(answered), "note");
    assert.ok((await answered.innerText()).includes(confirmed));
    assert.match(await message(desktop).inputValue(), /use the finance export for billing/i);
    assert.ok(await message(desktop).isEditable());
    assert.deepEqual((await discussion(billing.id)).map(entry => entry.bodyMd), [confirmed]);
    await capture(desktop, "13-answer");
    await message(desktop).fill("Use the approved finance export for invoicing.");
    await compose(desktop, "call");
    await compose(desktop, "note");
    assert.equal(await message(desktop).inputValue(), "Use the approved finance export for invoicing.");
    const correction = "The finance export is missing this month’s renewals.";
    await reply(correction);
    const stale = desktop.waitForResponse(response =>
      response.url() === taskUrl(billing.id) && response.request().method() === "PATCH");
    await answered.locator("[data-submit-task]").click();
    assert.equal((await stale).status(), 409);
    await desktop.locator("[data-task-focus] [role=alert]").waitFor();
    assert.deepEqual((await discussion(billing.id)).map(entry => entry.bodyMd), [confirmed, correction]);
    const currentBilling = () => prisma.action.findUniqueOrThrow({ where: { id: billing.id } });
    assert.equal((await currentBilling()).bodyMd, billing.bodyMd);
    const replacement = "Confirmed: Use the updated ledger for billing.";
    await reply(replacement);
    await desktop.locator("[data-check-task]").press("Enter");
    await answered.waitFor();
    assert.ok((await answered.innerText()).includes(replacement));
    assert.equal(await message(desktop).inputValue(), "Use the approved finance export for invoicing.");
    assert.equal(await message(desktop).isEditable(), false);
    assert.ok(await answered.locator("[data-review-draft]").isVisible());
    assert.equal(await answered.locator("[data-submit-task], [data-open-reply]").count(), 0);
    await answered.locator("[data-dismiss-suggestion]").press("Enter");
    assert.equal(await message(desktop).inputValue(), "Use the updated ledger for billing.");
    const finalNote = "Use the updated ledger and verify renewal totals.";
    await message(desktop).fill(finalNote);
    await submit(desktop, "note");
    assert.equal((await currentBilling()).bodyMd, billing.bodyMd + "\n\n" + finalNote);
    assert.equal((await currentBilling()).status, "OPEN");
    assert.notEqual(await intent(answered), "note");
    assert.deepEqual((await discussion(billing.id)).map(entry => entry.bodyMd), [confirmed, correction, replacement]);
    await capture(desktop, "14-saved");
    await answered.locator("[data-task-actions]").click();
    await choice(desktop, "edit").waitFor();
    assert.equal(await choice(desktop, "note").count(), 0, "A saved note must not be offered again");
    assert.equal(aiCalls.length, callsBefore, "Local preparations must not send discussion or checklist content to AI");
    assert.deepEqual(errors, []);
    console.log("Two sessions, direct queue actions, draft recovery, simulated AI, checklist progress, stale replies and completion passed.");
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
