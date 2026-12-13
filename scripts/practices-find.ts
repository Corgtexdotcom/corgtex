import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { Page } from "playwright";
import { prisma } from "@corgtex/shared";
import { submitPractice } from "../packages/domain/src/practices";
import type { seedPracticeDemo } from "../packages/domain/src/testing/practice-demo";

type Studio = Awaited<ReturnType<typeof seedPracticeDemo>> & {
  base: string; ownerPage: Page; reviewer: Page; reader: Page; admin: Page;
};
const folder = ".artifacts/finder";
const ready = '[data-finder][data-ready="true"]';

async function capture(page: Page, name: string) {
  const old = page.viewportSize()!;
  const height = await page.evaluate(() => {
    const content = [...document.querySelectorAll(".ws-main, .ws-main-content, [data-finder]")];
    if (document.documentElement.scrollWidth > innerWidth || content.some(el => el.scrollWidth > el.clientWidth + 1)) {
      throw new Error("Overflow at " + innerWidth);
    }
    content.forEach(el => el.scrollTo({ top: 0, behavior: "instant" }));
    window.scrollTo({ top: 0, behavior: "instant" });
    return Math.max(document.documentElement.scrollHeight, ...content.map(el => innerHeight + el.scrollHeight - el.clientHeight));
  });
  if (height > old.height) await page.setViewportSize({ ...old, height });
  await page.screenshot({ path: folder + "/" + name + ".png", fullPage: true });
  if (height > old.height) await page.setViewportSize(old);
  console.log("Verified", name, old.width);
}

async function lookup(page: Page, text: string, status = 200) {
  const input = page.locator(ready + " input");
  await input.fill(text);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/practices/search") && r.request().method() === "POST"),
    input.press("Enter"),
  ]);
  assert.equal(response.status(), status);
  assert.match(response.headers()["cache-control"], /no-store/);
  assert.equal(new URL(page.url()).search, "");
  assert.equal(response.request().postDataJSON().query, text.trim().replace(/\s+/g, " "));
  if (status === 200) {
    const result = await response.json();
    assert.doesNotMatch(JSON.stringify(result.items), /@example\.test|requestId|memberId|eligibleIds|passwordHash/);
    await page.locator(ready + " [role=status] strong").waitFor();
    assert.equal(await page.locator("[data-record]").count(), result.items.length);
    return result;
  }
}

export async function exerciseFinder({ team, cases, base, ownerPage, reader, reviewer, admin }: Studio) {
  const { owner, partner, observer, workspaceId } = team;
  const errors: string[] = [];
  for (const page of [ownerPage, reader, reviewer, admin]) {
    page.setDefaultTimeout(60_000);
    page.setDefaultNavigationTimeout(150_000);
    page.on("pageerror", error => errors.push(new URL(page.url()).pathname + " · " + error.message));
  }
  await mkdir(folder, { recursive: true });
  await ownerPage.goto(base + "/today");
  await ownerPage.locator('[data-member-day][data-ready=true] a[href$="/practices/find"]').press("Enter");
  await ownerPage.locator(ready).waitFor();
  const hidden = await lookup(ownerPage, "library proposal");
  assert.equal(hidden.total, 0);
  await ownerPage.locator("[data-empty]").waitFor();
  await capture(ownerPage, "01-no-answer");
  const trial = await lookup(ownerPage, "collection 17:00");
  assert.equal(trial.total, 1);
  assert.equal(trial.items[0].caseId, cases.consent);
  assert.equal(trial.items[0].phase, "EXPIRED");
  assert.equal(trial.items[0].applies, "FALLBACK");
  assert.match(await ownerPage.locator("[data-applies=FALLBACK]").innerText(), /regular 17:00/);
  await capture(ownerPage, "02-fallback");
  await ownerPage.locator("[data-record] h2 a").press("Enter");
  await ownerPage.locator("article[data-phase=EXPIRED]").waitFor();
  assert.equal(new URL(ownerPage.url()).searchParams.get("case"), cases.consent);
  assert.match(await ownerPage.locator("article[data-phase=EXPIRED]").innerText(), /17:45/);
  console.log("Verified deep link to the original objection");

  // Include the next Thursday and Friday, whatever day the script runs.
  const until = new Date(Date.now() + 7 * 86_400_000).toISOString();
  // Both sources are recorded. Neither automatically takes priority.
  for (const [person, room, day] of [[partner, "East", "Thursday"], [observer, "West", "Friday"]] as const) {
    const caseId = randomUUID();
    await submitPractice(team.admin.actor, workspaceId, {
      caseId, requestId: randomUUID(), expectedVersion: 0,
      step: { kind: "OPEN", method: "SHIFT", leadId: owner.memberId, eligibleIds: [person.memberId],
        title: room + " café rota", terms: "Open the courtyard on " + day + " only.",
        source: room + " assembly minutes", fallback: "Leave the gate locked.", endsAt: until },
    });
    await submitPractice(person.actor, workspaceId, {
      caseId, requestId: randomUUID(), expectedVersion: 1, step: { kind: "CLAIM" },
    });
  }
  await reader.goto(base + "/team");
  await reader.locator('[data-member-day][data-ready=true] a[href$="/practices/find"]').click();
  const match = await lookup(reader, "CAFE   courtyard");
  assert.equal(match.activeTotal, 2);
  await reader.locator("[data-overlap]").waitFor();
  assert.equal(await reader.locator("[data-applies=TERMS]").count(), 2);
  assert.deepEqual(match.items.map((item: { owner: string }) => item.owner).sort(), ["Bee Alder", "Eli Alder"]);
  await capture(reader, "03-compare");
  await reviewer.setViewportSize({ width: 320, height: 820 });
  await reviewer.goto(base.replace("/en/", "/es/") + "/practices/find");
  await lookup(reviewer, "east café");
  assert.match(await reviewer.locator("[data-record]").innerText(), /Tu turno/);
  await capture(reviewer, "04-on-phone");
  await admin.goto(base + "/practices");
  await admin.locator('.ws-main-content a[href$="/practices/find"]').first().click();
  const ballot = await lookup(admin, "charter 2");
  assert.equal(ballot.items[0].caseId, cases.ballot);
  assert.match(await admin.locator("[data-record]").innerText(), /75%/);
  const budget = await lookup(admin, "scheduling tool");
  assert.equal(budget.items[0].ceilingCents, 30_000);
  assert.match(await admin.locator("[data-record]").innerText(), /€300.00/);
  console.log("Verified ballot rule and one-time budget");
  // A failed refresh cannot leave the previous grant displayed.
  await reader.route("**/practices/search", route => route.abort());
  await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
  await reader.locator("[data-finder] [role=alert]").waitFor();
  assert.equal(await reader.locator("[data-record]").count(), 0);
  await reader.unroute("**/practices/search");
  await reader.locator("[data-finder] [role=alert] button").click();
  await reader.locator("[data-overlap]").waitFor();
  console.log("Verified failed refresh and retry");
  await prisma.member.update({ where: { id: observer.memberId, workspaceId }, data: { isActive: false } });
  await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
  await reader.locator("[data-finder] [role=alert]").waitFor();
  assert.equal(await reader.locator("[data-record]").count(), 0);
  const after = await lookup(reviewer, "courtyard");
  assert.equal(after.activeTotal, 1);
  assert.equal(await reviewer.locator("[data-overlap]").count(), 0);
  assert.equal(await reviewer.locator("[data-applies=TERMS]").count(), 1);
  assert.equal(await reviewer.locator("[data-applies=FALLBACK]").count(), 1);
  console.log("Verified withdrawn access and fallback");
  // Bee was the last sender. While Ari is away she can close the offer,
  // but neither new terms nor acceptance are allowed.
  const membership = { id: owner.memberId, workspaceId };
  await prisma.member.update({ where: membership, data: { isActive: false } });
  try {
    await reviewer.goto(base + "/actions/commitments");
    await reviewer.locator("nav.mobile-bottom-nav").waitFor();
    await reviewer.locator("[data-commitment-history]").first().click();
    const card = reviewer.locator("article[data-commitment-thread]");
    await card.locator("form[data-kind=WITHDRAW]").waitFor();
    assert.equal(await card.locator("form").count(), 1);
    await capture(reviewer, "05-paused");
    await card.locator("form[data-kind=WITHDRAW] button[type=submit]").click();
    await reviewer.locator("article[data-kind=WITHDRAW]").waitFor();
  } finally {
    await prisma.member.update({ where: membership, data: { isActive: true } });
  }
  await ownerPage.goto(base + "/actions/commitments");
  await ownerPage.locator("article[data-kind=WITHDRAW]").waitFor();
  assert.equal(await ownerPage.locator("form[data-kind=ACCEPT]").count(), 0);
  assert.equal(await prisma.action.count({ where: { workspaceId } }), 1);
  console.log("Verified closing a paused offer and rejoining without assignment");
  // An account created without a name cannot yet be assigned work. A real
  // settings save must restore normal access without exposing any offer first.
  await prisma.user.update({ where: { id: owner.actor.user.id }, data: { displayName: null } });
  for (const path of ["/today", "/team", "/actions/commitments", "/practices", "/practices/find"]) {
    await ownerPage.goto(base + path);
    const link = ownerPage.locator("[data-profile-name] a");
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), new URL(base).pathname + "/settings?tab=user");
    assert.equal(await ownerPage.locator("[data-record], [data-finder], [data-commitment-thread], [data-member-day], [data-case-id]").count(), 0);
  }
  await ownerPage.locator("[data-profile-name] a").click();
  const displayName = ownerPage.locator('form[data-ready="true"] input[id$="-display-name"]');
  await displayName.waitFor();
  assert.equal(await displayName.inputValue(), "");
  await displayName.fill("Ari Alder");
  const [saved] = await Promise.all([
    ownerPage.waitForResponse(r => r.request().method() === "POST" && !!r.request().headers()["next-action"]
      && new URL(r.url()).pathname === new URL(base).pathname + "/settings"),
    displayName.press("Enter"),
  ]);
  assert.equal(saved.status(), 200);
  await ownerPage.locator('form[data-ready="true"] button[type=submit]:enabled').first().waitFor();
  const profile = await prisma.user.findUniqueOrThrow({ where: { id: owner.actor.user.id }, select: { displayName: true } });
  assert.equal(profile.displayName, "Ari Alder");
  await ownerPage.goto(base + "/practices/find");
  const restored = await lookup(ownerPage, "collection 17:00");
  assert.equal(restored.items[0].applies, "FALLBACK");
  console.log("Verified a new member can set a name and return to the record");

  // Two independent edits: the administrator is composing a new practice
  // while a participant claims a shift that was on the next search page.
  const shifts = new Set<string>();
  for (let n = 1; n <= 13; n++) {
    const caseId = randomUUID();
    shifts.add(caseId);
    await submitPractice(team.admin.actor, workspaceId, {
      caseId, requestId: randomUUID(), expectedVersion: 0,
      step: { kind: "OPEN", method: "SHIFT", leadId: owner.memberId, eligibleIds: [partner.memberId],
        title: "Market stall " + n, terms: "Cover the morning shift.", source: "Volunteer rota",
        fallback: "Leave this stall closed.", endsAt: until },
    });
  }
  const first = await lookup(ownerPage, "market stall");
  assert.equal(first.total, 13);
  for (const result of first.items) shifts.delete(result.caseId);
  assert.equal(shifts.size, 1);
  const [claimId] = shifts;
  await admin.goto(base + "/practices");
  await admin.locator('form[data-step="OPEN"][data-ready="true"]').waitFor({ state: "attached" });
  await admin.locator("summary[data-new-practice]").press("Enter");
  const draft = admin.locator('form[data-step="OPEN"] [name=title]');
  const idea = "Try a quiet afternoon";
  await draft.fill(idea);
  const boardURL = "**/api/workspaces/*/practices?*";
  await admin.route(boardURL, route => route.abort(), { times: 1 });
  await admin.evaluate(() => window.dispatchEvent(new Event("focus")));
  await admin.locator("[role=alert] button").waitFor();
  assert.equal(await draft.isVisible(), false);
  await admin.locator("[role=alert] button").click();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), idea);
  await submitPractice(partner.actor, workspaceId, {
    caseId: claimId, requestId: randomUUID(), expectedVersion: 1, step: { kind: "CLAIM" },
  });
  await ownerPage.locator("[data-finder] nav button").last().click();
  await ownerPage.locator("[data-search-restarted]").waitFor();
  assert.equal(await ownerPage.locator("[data-record]").first().getAttribute("data-record"), claimId);
  const seen = await ownerPage.locator("[data-record]").evaluateAll(rows => rows.map(r => r.getAttribute("data-record")));
  await ownerPage.locator("[data-finder] nav button").last().click();
  await ownerPage.locator("[data-record]").first().waitFor();
  assert.equal(await ownerPage.locator("[data-record]").count(), 1);
  assert.equal(new Set([...seen, await ownerPage.locator("[data-record]").getAttribute("data-record")]).size, 13);
  console.log("Verified moving a claim from page two to page one without skipping a shift");

  await admin.evaluate(() => window.dispatchEvent(new Event("focus")));
  await admin.locator(`article[data-case-id="${claimId}"][data-version="2"]`).waitFor();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), idea);
  console.log("Verified drafts survive both a connection failure and another member’s change");
  assert.deepEqual(errors, []);
}
