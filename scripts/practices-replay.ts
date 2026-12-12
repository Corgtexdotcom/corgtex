import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import type { Page } from "playwright";
import { prisma } from "@corgtex/shared";
import { finalizeExpiredPractices, listPractices } from "../packages/domain/src/practices";
import type { PracticeCommand } from "../packages/domain/src/practice-types";
import type { seedPracticeDemo } from "../packages/domain/src/testing/practice-demo";

type Studio = Awaited<ReturnType<typeof seedPracticeDemo>> & {
  base: string; ownerPage: Page; reviewer: Page; reader: Page; admin: Page;
};
const directory = ".artifacts/practices";

async function capture(page: Page, name: string) {
  const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth - innerWidth,
    ...[...document.querySelectorAll(".ws-main, .ws-main-content")].map(node => node.scrollWidth - node.clientWidth)));
  assert.ok(overflow <= 1, `${name} clipped by ${overflow}px`);
  // Keep the tested width and extend only the capture height. This keeps the
  // fixed phone navigation at the bottom of a long record.
  const size = page.viewportSize()!;
  const height = await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
    const nodes = [...document.querySelectorAll(".ws-main, .ws-main-content")];
    nodes.forEach(node => node.scrollTo({ top: 0, behavior: "instant" }));
    const record = document.querySelector("article[data-case-id]");
    const bottom = record ? Math.ceil(record.getBoundingClientRect().bottom) + 92 : 0;
    return Math.max(document.documentElement.scrollHeight, bottom, ...nodes.map(node => innerHeight + node.scrollHeight - node.clientHeight));
  });
  if (height > size.height) await page.setViewportSize({ ...size, height });
  await page.screenshot({ path: `${directory}/${name}.png`, fullPage: true, caret: "initial" });
  if (height > size.height) await page.setViewportSize(size);
  console.log("Verified", name);
}

// Wait until meaningful content is on screen, beyond the first HTTP byte.
async function measurePage(page: Page, url: string, route: "handoff" | "actions") {
  const samples: number[] = [];
  let failures = 0;
  for (let i = 0; i < 101; i++) {
    const start = performance.now();
    try {
      const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
      assert.equal(response?.status(), 200);
      if (route === "handoff") {
        await page.locator('article[data-phase="EXPIRED"][data-ready="true"]').filter({ hasText: "17:45" }).waitFor({ timeout: 5000 });
      } else {
        for (const title of ["Wednesday handoff", "Review the library proposal"]) {
          await page.getByText(title, { exact: true }).first().waitFor({ timeout: 5000 });
        }
      }
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
      if (i > 0) samples.push(performance.now() - start);
    } catch (e) {
      if (i === 0) throw e;
      failures++;
    }
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = (q: number) => Math.round(sorted[Math.ceil(sorted.length * q) - 1]);
  const result = { route, browser: page.context().browser()?.version(), viewport: page.viewportSize(), warmup: 1,
    attempts: 100, failures, p50ms: rank(.5), p95ms: rank(.95), maxms: rank(1), samples };
  await writeFile(directory + (route === "handoff" ? "/load-times.json" : "/actions-times.json"), JSON.stringify(result));
  console.log("Browser timings", JSON.stringify({ ...result, samples: undefined }));
  assert.equal(failures, 0);
}

export async function exercisePractices(studio: Studio, measure: boolean) {
  const { team, cases, base, ownerPage: lead, reviewer, reader, admin } = studio;
  const { workspaceId, observer, partner, owner } = team;
  const board = base + "/practices";
  const api = new URL(base).origin + "/api/workspaces/" + workspaceId + "/practices";
  const errors: string[] = [];
  const effort: { kind: string; width: number; fields: number; submits: number; documents: number; writes: number }[] = [];
  await mkdir(directory, { recursive: true });
  for (const page of [lead, reviewer, reader, admin]) {
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", response => {
      if (response.request().method() === "POST" && response.request().resourceType() === "document") {
        console.log("Unexpected browser form navigation", response.status());
      }
    });
    page.setDefaultTimeout(90000);
  }
  const form = (page: Page, kind: string) => page.locator(`form[data-step="${kind}"]`);
  const submit = async (page: Page, kind: string, version: number) => {
    console.log("Submitting", kind, version);
    const result = { kind, width: page.viewportSize()!.width, fields: await form(page, kind).locator("input:required, select:required, textarea:required").count(),
      submits: 1, documents: 0, writes: 0 };
    const observe = (request: import("playwright").Request) => {
      if (request.resourceType() === "document") result.documents++;
      if (request.method() === "POST" && request.url() === api) result.writes++;
    };
    page.on("request", observe);
    await form(page, kind).locator('button[type="submit"]').click();
    try {
      await page.locator(`article[data-ready="true"][data-version="${version}"]`).waitFor({ timeout: 25000 });
    } catch (error) {
      console.error(await page.getByRole("alert").allTextContents());
      await page.screenshot({ path: directory + "/incomplete-step.png", fullPage: true });
      throw error;
    }
    page.off("request", observe);
    assert.equal(result.writes, 1);
    effort.push(result);
  };
  async function visit(page: Page, id: string, locale = "en") {
    const res = await page.goto(board.replace("/en/", "/" + locale + "/") + "?case=" + id, { waitUntil: "load" });
    assert.equal(res?.status(), 200);
    await page.locator(`article[data-ready="true"][data-case-id="${id}"]`).waitFor();
  }
  // Playwright's HTTP client treats loopback cookies differently from Chromium.
  // Scope the temporary test session to this local route and refuse redirects.
  async function headers(page: Page) {
    const session = (await page.context().cookies()).find(c => c.name === "__Host-corgtex_session" || c.name === "corgtex_session");
    assert.ok(session && new URL(api).origin === "http://127.0.0.1:3174");
    return { cookie: session.name + "=" + session.value };
  }
  const post = async (page: Page, data: unknown) =>
    page.request.post(api, { data, headers: await headers(page), maxRedirects: 0 });
  const current = async (id: string) => (await listPractices(observer.actor, workspaceId, { caseId: id })).items[0];

  await capture(lead, "01-counteroffer");
  await lead.locator('form[data-kind="ACCEPT"] button[type="submit"]').click();
  await lead.getByRole("link", { name: "Open action", exact: true }).waitFor();
  assert.equal(await prisma.action.count({ where: { workspaceId } }), 2);
  assert.equal(await prisma.event.count({ where: { workspaceId, type: "action.published" } }), 2);
  await lead.goto(base + "/actions?status=OPEN&scope=workspace");
  await lead.getByText("Wednesday handoff", { exact: true }).first().waitFor();
  await lead.getByText("Review the library proposal", { exact: true }).first().waitFor();
  await capture(lead, "02-work");
  await lead.locator(".ws-main-content").getByRole("link", { name: "How we work", exact: true }).click();
  await lead.locator('article[data-method="BALLOT"]').waitFor();

  // A second account cannot commit a volunteer or create a mandate on behalf of the admin.
  const forged = { caseId: cases.shift, requestId: randomUUID(), expectedVersion: 1, step: { kind: "CLAIM" } };
  assert.equal((await post(lead, forged)).status(), 403);
  assert.equal((await post(reviewer, { ...forged, ownerId: owner.memberId })).status(), 400);
  const elsewhere = await lead.request.get(api.replace(workspaceId, randomUUID()), { headers: await headers(lead), maxRedirects: 0 });
  assert.equal(elsewhere.status(), 403);
  assert.equal((await lead.request.post(api, { headers: { ...await headers(lead), origin: "https://other.example.test" }, data: forged, maxRedirects: 0 })).status(), 403);
  const initial = await current(cases.shift);
  assert.equal((await post(lead, { ...forged, caseId: randomUUID(), expectedVersion: 0, step: initial.events[0].step })).status(), 403);
  await capture(reviewer, "03-vacant");
  await submit(reviewer, "PASS", 2);
  assert.equal((await current(cases.shift)).state.ownerId, undefined);
  assert.equal((await post(reviewer, forged)).status(), 409);
  await submit(reviewer, "CLAIM", 3);
  assert.equal((await current(cases.shift)).state.ownerId, partner.memberId);
  await capture(reviewer, "04-claimed");
  const release: PracticeCommand = { ...forged, expectedVersion: 3, step: { kind: "RELEASE" } };
  const replies = await Promise.all([post(reviewer, release), post(reviewer, release)]);
  assert.deepEqual(replies.map(r => r.status()), [200, 200]);
  assert.deepEqual(await replies[0].json(), await replies[1].json());
  assert.equal((await current(cases.shift)).version, 4);
  assert.equal((await current(cases.shift)).state.ownerId, undefined);

  await visit(lead, cases.advice);
  const quote = form(lead, "QUOTE");
  await quote.locator('[name="amount"]').fill("301");
  await quote.locator('[name="evidence"]').fill("Supplier quote for a one-month evaluation.");
  await quote.locator("button").click();
  await quote.getByRole("alert").waitFor();
  assert.equal((await current(cases.advice)).version, 1);
  await capture(lead, "05-limit");
  await quote.locator('[name="amount"]').fill("270,00");
  await submit(lead, "QUOTE", 2);
  assert.equal(await form(lead, "DECIDE").count(), 0);
  await visit(reviewer, cases.advice);
  await form(reviewer, "ADVISE").locator("textarea").fill("Confirm cancellation and export our data before the month ends.");
  await submit(reviewer, "ADVISE", 3);
  await visit(lead, cases.advice);
  await form(lead, "DECIDE").locator("textarea").fill("The supplier confirmed a single payment, export access and no renewal.");
  await submit(lead, "DECIDE", 4);
  assert.equal((await current(cases.advice)).state.amountCents, 27000);
  await visit(reader, cases.advice);
  await capture(reader, "06-decision");

  await visit(reader, cases.consent);
  assert.equal((await current(cases.consent)).state.phase, "EXPIRED");
  const workers = await Promise.all([finalizeExpiredPractices(25, workspaceId), finalizeExpiredPractices(25, workspaceId)]);
  assert.equal(workers[0] + workers[1], 1);
  assert.equal(await finalizeExpiredPractices(25, workspaceId), 0);
  await visit(reader, cases.consent);
  const trial = await current(cases.consent);
  assert.equal(trial.events.at(-1)?.step.kind, "EXPIRE");
  assert.match(await reader.locator("article").innerText(), /17:45/);
  await capture(reader, "07-expired");
  for (const key of ["participants", "history"]) {
    await reader.locator(`details[data-handoff="${key}"][open] summary`).click();
  }
  await reader.pdf({ path: directory + "/trial.pdf", format: "A4", printBackground: true });
  assert.equal(await reader.locator("details[data-handoff][open]").count(), 0);
  await reader.evaluate(() => { window.print = () => { document.body.dataset.printAttempt = "1"; }; });
  await reader.getByRole("button", { name: "Print handoff" }).click();
  await reader.locator('body[data-print-attempt="1"]').waitFor({ timeout: 5000 });
  await reviewer.setViewportSize({ width: 320, height: 810 });
  await visit(reviewer, cases.consent, "es");
  await capture(reviewer, "08-es");
  await visit(reader, cases.ballot);
  await reader.locator('select[name="previewRule"]').selectOption("MAJORITY");
  await reader.locator('output[data-outcome="REVIEW"]').waitFor();
  await capture(reader, "09-block");
  const ballot = await current(cases.ballot);
  assert.equal(ballot.state.rule, "NO_BLOCK");
  assert.equal(ballot.state.decisions[observer.memberId], "BLOCK");
  assert.equal(ballot.state.phase, "OPEN");

  // Run the administrator path through the form, using a fresh subject on every replay.
  await admin.goto(board);
  await admin.locator('form[data-step="OPEN"][data-ready="true"]').waitFor({ state: "attached" });
  await admin.locator("summary[data-new-practice]").press("Enter");
  const open = form(admin, "OPEN");
  await open.locator('[name="method"]').selectOption("CONSENT");
  const fill = (name: string, value: string) => open.locator(`[name="${name}"]`).fill(value);
  await fill("title", "Trial a quiet pickup hour");
  await fill("terms", "Hold one quiet hour every Saturday morning.");
  await fill("source", "Service agreement 12, approved by member delegates.");
  await fill("fallback", "Resume normal opening hours.");
  await fill("endsAt", new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 16));
  await open.locator('[name="leadId"]').selectOption(owner.memberId);
  await open.locator(`input[name="eligibleIds"][value="${partner.memberId}"]`).check();
  await open.locator("button[type=submit]").click();
  const created = admin.locator('article[data-version="1"]').filter({ hasText: "Trial a quiet pickup hour" });
  await created.waitFor();
  const newId = await created.getAttribute("data-case-id");
  assert.ok(newId);
  await visit(reviewer, newId);
  await form(reviewer, "RESPOND").locator("select").selectOption("BLOCK");
  await form(reviewer, "RESPOND").locator("textarea").fill("Saturday morning overlaps the only public transport service.");
  await submit(reviewer, "RESPOND", 2);
  await visit(lead, newId);
  assert.equal(await form(lead, "DECIDE").count(), 0);
  await lead.locator('details[data-form="REVISE"] summary').click();
  await form(lead, "REVISE").locator('[name="terms"]').fill("Keep the normal service and offer a quiet hour on Friday.");
  await form(lead, "REVISE").locator('[name="evidence"]').fill("Friday leaves the Saturday bus connection intact.");
  await submit(lead, "REVISE", 3);
  assert.deepEqual((await current(newId)).state.decisions, {});
  await visit(reviewer, newId);
  await form(reviewer, "RESPOND").locator("select").selectOption("YES");
  await form(reviewer, "RESPOND").locator("textarea").fill("The Friday slot preserves existing access.");
  await submit(reviewer, "RESPOND", 4);
  await visit(lead, newId);
  await form(lead, "DECIDE").locator("textarea").fill("The affected delegate reviewed the new opening hours.");
  await submit(lead, "DECIDE", 5);
  assert.equal((await current(newId)).state.phase, "ACTIVE");
  await capture(lead, "10-consent");
  await visit(reader, newId);
  await reader.evaluate(() => { delete document.body.dataset.printAttempt; window.print = () => { document.body.dataset.printAttempt = "1"; }; });
  await lead.locator('details[data-form="STOP"] summary').click();
  await form(lead, "STOP").locator("textarea").fill("The coordinator ended this pilot after review.");
  await submit(lead, "STOP", 6);
  assert.equal((await current(newId)).state.phase, "STOPPED");
  await reader.getByRole("button", { name: "Print handoff" }).click();
  await reader.getByRole("alert").filter({ hasText: "This view has changed" }).waitFor({ timeout: 5000 });
  assert.equal(await reader.locator('body[data-print-attempt="1"]').count(), 0);
  assert.equal(await reader.locator('article[data-phase="ACTIVE"]').count(), 0);
  await visit(reader, newId);
  await capture(reader, "11-stopped");
  assert.deepEqual(errors, []);
  await writeFile(directory + "/effort.json", JSON.stringify(effort, null, 2));
  await writeFile(directory + "/restore.json", JSON.stringify({ workspaceId, observerId: observer.memberId, cases, newId }));
  if (measure) {
    await measurePage(reader, board + "?case=" + cases.consent, "handoff");
    await measurePage(lead, base + "/actions?status=OPEN&scope=workspace", "actions");
  }
}
