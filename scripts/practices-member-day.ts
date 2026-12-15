import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { Page } from "playwright";
import { prisma } from "@corgtex/shared";
import { finalizeExpiredPractices } from "../packages/domain/src/practices";
import type { seedPracticeDemo } from "../packages/domain/src/testing/practice-demo";
import { verifyHandoffPrint } from "./practices-print";

type Studio = Awaited<ReturnType<typeof seedPracticeDemo>> & {
  base: string; ownerPage: Page; reviewer: Page; reader: Page; admin: Page;
};
const dest = ".artifacts/member-day";
const proposal = "Review the library proposal";
const oldWork = "Wednesday handoff";
const paper = { format: "A4", margin: { top: "9mm", right: "9mm", bottom: "9mm", left: "9mm" } } as const;

async function capture(page: Page, name: string) {
  const original = page.viewportSize()!;
  const height = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll(".ws-main, .ws-main-content")];
    if (document.documentElement.scrollWidth > innerWidth + 1 || nodes.some(n => n.scrollWidth > n.clientWidth + 1)) {
      throw new Error("Horizontal overflow on " + innerWidth + "px screen");
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    nodes.forEach(n => n.scrollTo({ top: 0, behavior: "instant" }));
    return Math.max(document.documentElement.scrollHeight, ...nodes.map(n => innerHeight + n.scrollHeight - n.clientHeight));
  });
  if (height > original.height) await page.setViewportSize({ ...original, height });
  await page.screenshot({ path: dest + "/" + name + ".png", fullPage: true });
  if (height > original.height) await page.setViewportSize(original);
  console.log("Verified", name);
}

async function timing(page: Page, url: string, view: "today" | "team") {
  const samples: number[] = [];
  let failures = 0;
  for (let i = 0; i <= 100; i++) {
    const start = performance.now();
    try {
      assert.equal((await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 }))?.status(), 200);
      const panel = page.locator(`[data-member-day="${view}"][data-ready="true"]`);
      await panel.locator("[data-work]").filter({ hasText: oldWork }).waitFor({ timeout: 5_000 });
      await panel.locator("[data-work]").filter({ hasText: proposal }).waitFor({ timeout: 5_000 });
      await panel.locator('[data-signal="BLOCKED"]').waitFor({ timeout: 5_000 });
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
      if (i) samples.push(performance.now() - start);
    } catch (error) {
      if (!i) throw error;
      failures++;
    }
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const quantile = (rank: number) => Math.round(sorted[Math.ceil(sorted.length * rank) - 1]);
  const result = {
    view, browser: page.context().browser()?.version(), viewport: page.viewportSize(), attempts: 100, warmup: 1, failures,
    p50ms: quantile(0.5), p95ms: quantile(0.95), maxms: quantile(1),
  };
  console.log(JSON.stringify(result));
  await writeFile(dest + "/" + view + "-timing.json", JSON.stringify({ ...result, samples }));
  assert.equal(failures, 0);
}

export async function exerciseMemberDay(studio: Studio, measure: boolean) {
  const { team, cases, base, ownerPage: lead, reviewer, reader, admin } = studio;
  const { workspaceId } = team;
  assert.equal(process.env.CORGTEX_MEMBER_HOME, "1");
  await mkdir(dest, { recursive: true });
  const errors: string[] = [];
  for (const page of [lead, reviewer, reader, admin]) {
    page.on("pageerror", e => {
      const problem = new URL(page.url()).pathname + " · " + e.message;
      errors.push(problem);
      console.error(problem);
    });
    page.setDefaultTimeout(20_000);
  }
  const day = async (page: Page, view: "today" | "team", locale = "en") => {
    const response = await page.goto(base.replace("/en/", "/" + locale + "/") + "/" + view, { waitUntil: "load" });
    assert.equal(response?.status(), 200);
    const block = page.locator(`[data-member-day="${view}"][data-ready="true"]`);
    const alerts = (await page.getByRole("alert").allTextContents()).filter(Boolean);
    if (alerts.length) console.log(alerts);
    await block.waitFor();
    return block;
  };
  const privateList = await day(lead, "today");
  const incoming = privateList.locator('[data-signal="REPLY"]');
  assert.match(await incoming.innerText(), /12:00–14:00 UTC/);
  await privateList.locator('[data-signal="QUOTE"]').waitFor();
  assert.equal(await privateList.locator("[data-work]").count(), 1);
  const threadId = await incoming.getAttribute("data-item");
  assert.ok(threadId);
  await capture(lead, "01-today");
  await lead.pdf({ path: dest + "/private-print.pdf", ...paper });
  // Use keyboard navigation to open the private negotiation.
  await incoming.locator("a[data-open]").press("Enter");
  await lead.locator('article[data-commitment-thread][data-version="2"]').waitFor();
  const link = lead.url();
  assert.equal(new URL(link).searchParams.get("thread"), threadId);
  assert.equal(await lead.locator("ol[data-commitment-history] li").count(), 2);
  assert.match(await lead.locator('ol[data-commitment-history] li[data-version="1"]').innerText(), /10:00–12:00/);
  await capture(lead, "02-private");
  await reviewer.setViewportSize({ width: 320, height: 810 });
  const spanish = await day(reviewer, "today", "es");
  // Compare the browser's visible timestamp with the server runtime's
  // representation to catch differences between ICU releases.
  const stamp = spanish.locator("header time");
  const instant = await stamp.getAttribute("datetime");
  assert.ok(instant);
  const formatted = new Intl.DateTimeFormat("es", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });
  assert.equal(await stamp.innerText(), formatted.format(new Date(instant)) + " UTC");
  await spanish.locator('[data-signal="WAITING"]').waitFor();
  await spanish.locator('[data-signal="CLAIM"]').waitFor();
  await capture(reviewer, "03-mobile");
  for (const other of [reader, admin]) {
    await other.goto(link);
    assert.equal(await other.locator("article[data-commitment-thread]").count(), 0);
    assert.ok(!(await other.content()).includes(proposal));
    const otherDay = await day(other, "today");
    assert.ok(!(await otherDay.innerText()).includes(proposal));
  }
  const originalTeam = await day(admin, "team");
  await originalTeam.locator('[data-signal="VACANT"]').waitFor();
  await originalTeam.locator('[data-signal="BLOCKED"]').waitFor();
  assert.equal(await originalTeam.locator("[data-work]").count(), 1);
  assert.ok(!(await admin.content()).includes(proposal));
  assert.ok(!(await admin.content()).includes(threadId));
  await capture(admin, "04-team");
  // Move work from private negotiation to public action. The link survives acceptance.
  const reply = lead.locator('form[data-kind="REPLY"]');
  const send = reply.locator('button[type="submit"]');
  assert.ok(await send.isDisabled());
  await reply.locator('input[name="reply"][value="ACCEPT"]').press("Space");
  assert.ok(await send.isEnabled());
  assert.equal(await prisma.action.count({ where: { workspaceId } }), 1);
  await send.press("Enter");
  await lead.locator('article[data-commitment-thread][data-kind="ACCEPT"]').waitFor();
  assert.equal(lead.url(), link);
  await lead.reload();
  assert.equal(await lead.locator("ol[data-commitment-history] li").count(), 3);
  assert.equal(await prisma.action.count({ where: { workspaceId } }), 2);
  assert.equal(await prisma.commitmentTurn.count({ where: { workspaceId, kind: "ACCEPT" } }), 1);
  // A second session must not print a stale snapshot.
  await admin.evaluate(() => { window.print = () => { document.body.dataset.printed = "yes"; }; });
  await originalTeam.locator("button[data-print-team]").click();
  await admin.getByRole("alert").filter({ hasText: "Reload" }).waitFor();
  assert.equal(await admin.locator("body[data-printed]").count(), 0);
  assert.equal(await admin.locator("[data-verified-print]").count(), 0);
  console.log("Verified stale print refusal");
  const updated = await day(lead, "today");
  assert.equal(await updated.locator('[data-signal="REPLY"]').count(), 0);
  assert.equal(await updated.locator("[data-work]").count(), 2);
  await updated.locator("[data-work]").filter({ hasText: proposal }).click();
  await lead.getByText("12:00–14:00 UTC", { exact: false }).first().waitFor();
  await reviewer.setViewportSize({ width: 390, height: 860 });
  await day(reviewer, "today");
  await reviewer.locator('[data-signal="CLAIM"] a[data-open]').click();
  await reviewer.locator('button[data-step="PASS"]').click();
  await reviewer.locator('article[data-ready="true"][data-version="2"]').waitFor();
  const passed = await day(reviewer, "today");
  assert.equal(await passed.locator('[data-signal="CLAIM"]').count(), 0);
  const shared = await day(reviewer, "team");
  await shared.locator('[data-signal="VACANT"] a[data-open]').click();
  await reviewer.locator('button[data-step="CLAIM"]').click();
  await reviewer.locator('article[data-ready="true"][data-version="3"]').waitFor();
  await day(reviewer, "today");
  await reviewer.locator('[data-signal="MINE"]').waitFor();
  await capture(reviewer, "05-claimed");
  const latest = await day(reader, "team");
  const covered = latest.locator('[data-signal="COVERED"]');
  assert.match(await covered.innerText(), /Bee Alder/);
  assert.equal(await latest.locator("[data-work]").count(), 2);
  assert.ok(!(await reader.content()).includes(threadId));
  assert.ok(!(await latest.innerText()).includes("12:00–14:00 UTC"));
  await capture(reader, "06-handoff");
  await verifyHandoffPrint(reader, latest.locator("button[data-print-team]"), dest + "/team.pdf");
  // Expiry is enforced at read time. An older URL fails after the receipt is appended.
  const route = new URL(base).origin + "/api/workspaces/" + workspaceId + "/practices/" + cases.consent + "/handoff";
  const get = (url: string) => reader.evaluate(async href => {
    const res = await fetch(href);
    return { status: res.status, cache: res.headers.get("cache-control") };
  }, url);
  const old = route + "?format=json&locale=en&version=6&phase=EXPIRED";
  assert.equal((await get(old)).status, 200);
  assert.equal(await finalizeExpiredPractices(25, workspaceId), 1);
  const refused = await get(old);
  assert.equal(refused.status, 409);
  assert.match(refused.cache ?? "", /no-store/);
  for (const [locale, format] of [["en", "json"], ["es", "txt"]] as const) {
    await reader.goto(base.replace("/en/", "/" + locale + "/") + "/practices?case=" + cases.consent);
    await reader.locator('article[data-ready="true"][data-phase="EXPIRED"]').waitFor();
    if (format === "txt") await capture(reader, "07-export");
    const [file] = await Promise.all([
      reader.waitForEvent("download"), reader.locator(`button[data-download="${format}"]`).click(),
    ]);
    assert.equal(file.suggestedFilename(), "practice-" + cases.consent + "-v7." + format);
    const path = dest + "/trial-" + locale + "." + format;
    await file.saveAs(path);
    const text = await readFile(path, "utf8");
    assert.match(text, /17:45/);
    assert.match(text, /17:00–18:30/);
    assert.doesNotMatch(text, /@example\.test|library proposal|scheduling tool|passwordHash|tokenHash/);
    if (format === "json") {
      const record = JSON.parse(text);
      assert.equal(record.applies, "FALLBACK");
      assert.equal(record.events.length, 7);
      assert.equal(record.participants.length, 4);
      assert.equal(record.state.phase, "EXPIRED");
    } else assert.match(text, /Vencida/);
  }
  console.log("Verified bilingual record downloads and version conflict");
  assert.deepEqual(errors, []);
  if (measure) {
    await timing(lead, base + "/today", "today");
    await timing(lead, base + "/team", "team");
  }
  assert.deepEqual(errors, []);
}
