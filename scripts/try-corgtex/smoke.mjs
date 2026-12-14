import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

const source = resolve(process.argv[2] || ".artifacts/Try-Corgtex.html");
const html = await readFile(source, "utf8");
const directory = ".artifacts/try-corgtex";
await mkdir(directory, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });

async function exercise(width) {
  const page = await browser.newPage({ viewport: { width, height: 880 }, serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", entry => { if (entry.type() === "error") errors.push(entry.text()); });
  await page.route("**/*", route => {
    errors.push("Unexpected request to " + route.request().url());
    return route.abort();
  });
  page.setDefaultTimeout(9000);
  try {
    await page.setContent(html);
    const state = value => page.locator('[data-state="' + value + '"]').waitFor();
    const progress = n => page.locator('[data-progress="' + n + '"]').waitFor();
    const at = async slug => {
      await page.locator('article[data-case-slug="' + slug + '"]').waitFor();
      assert.equal(new URL(page.url()).hash, "#" + slug);
      assert.ok(await page.locator("[data-goal]").isVisible());
    };
    const button = name => page.getByRole("button", { name, exact: true });
    const click = name => button(name).click();
    const choose = index => page.getByLabel("Choose a case").selectOption(String(index));
    const details = page.locator("details[data-options]");
    const options = async (open = true) => {
      if (await details.evaluate(node => node.open) !== open) await details.locator(":scope > summary").click();
    };
    const tool = async name => {
      await options();
      await details.getByRole("button", { name, exact: true }).click();
    };
    const printView = async (withHistory, verify) => {
      await page.emulateMedia({ media: "print" });
      try {
        assert.equal(await details.isVisible(), false);
        assert.equal(await page.locator(".decision:visible").count(), 0);
        assert.equal(await page.locator("[data-handoff]").isVisible(), true);
        assert.equal(await page.locator(".history:visible").count() === 1, withHistory);
        await verify();
      } finally {
        await page.emulateMedia({ media: null });
      }
    };
    const has = async (expected, node = "article") => assert.ok(
      (await page.locator(node).innerText()).includes(expected), "Missing " + expected);
    const check = async label => {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 1, label + " overflow " + overflow);
      assert.deepEqual(errors, []);
      if (label) await page.screenshot({ path: directory + "/" + width + "-" + label + ".png", fullPage: true });
    };
    const simple = async primary => {
      await button(primary).waitFor();
      assert.equal(await details.evaluate(node => node.open), false);
      assert.ok(await page.locator("button:visible").count() <= 2, "Too many visible actions for " + primary);
    };

    await state("OFFER");
    await progress(0);
    await simple("Suggest noon");
    await page.getByRole("article", { name: /you’re bee can friday’s review wait until noon/i }).waitFor();
    assert.equal(await button("Accept").count(), 0);
    await check("offer");
    await click("Suggest noon");
    await state("COUNTER");
    await page.getByRole("article", { name: /you’re ari does the new time work/i }).and(page.locator(":focus")).waitFor();
    await progress(0);
    await has("No Friday review", "[data-handoff]");
    assert.doesNotMatch(await page.locator("[data-handoff]").innerText(), /14:00/);
    await options();
    await button("Print handoff").waitFor();
    await printView(false, async () => {
      await has("WEDNESDAY", "[data-handoff]");
      assert.doesNotMatch(await page.locator("body").innerText(), /14:00/);
    });
    await options(false);
    await click("Accept");
    await state("ACCEPT");
    await progress(1);
    await has("WEDNESDAY", "[data-handoff]");
    await has("12:00–14:00 UTC", "[data-handoff]");
    await printView(false, () => has("12:00–14:00 UTC", "[data-handoff]"));
    await check("agreed");
    await tool("Reset case");
    await progress(0);
    await click("Other replies");
    await click("Decline");
    await state("DECLINE");
    await progress(1);
    await has("WEDNESDAY", "[data-handoff]");
    await has("No Friday review", "[data-handoff]");
    await tool("Reset case");
    await click("Suggest noon");
    await click("Other replies");
    await page.getByRole("button", { name: /^Suggest 10:00/ }).click();
    await progress(0);
    await tool("Withdraw offer");
    await state("WITHDRAW");
    await progress(1);

    await page.locator("[data-continue]").press("Enter");
    await at("repair-desk");
    await state("OPEN");
    await simple("Take shift");
    await tool("Jump to expiry");
    await state("EXPIRED");
    await progress(1);
    await tool("Reset case");
    await click("Pass");
    await progress(1);
    await has("Unfilled");
    assert.equal(await button("Release shift").count(), 0);
    await click("Take shift");
    await state("ACTIVE");
    await progress(2);
    await has("Eli covers");
    await check("shift");
    await click("Release shift");
    await state("OPEN");
    await progress(2);
    await has("Unfilled");

    await choose(2);
    await at("team-calendar");
    await state("OPEN");
    await simple("Submit quote");
    const amount = page.getByLabel("One-time quote (€)");
    const renews = page.getByLabel("Renews automatically");
    assert.equal(Number(await amount.inputValue()), 270);
    await amount.fill("301");
    await click("Submit quote");
    await has("one-time", '[role="alert"]');
    await progress(2);
    await check("over");
    await amount.fill("270");
    await renews.check();
    await click("Submit quote");
    await has("one-time", '[role="alert"]');
    await renews.uncheck();
    await click("Submit quote");
    await click("Give advice");
    await button("Approve €270").waitFor();
    await click("Change quote");
    await page.getByRole("article", { name: /you’re ari what’s the new quote/i }).and(page.locator(":focus")).waitFor();
    await amount.fill("269.50");
    await click("Submit quote");
    assert.equal(await page.getByRole("button", { name: /Approve/ }).count(), 0);
    await click("Give advice");
    await click("Approve €269.50");
    await state("ACTIVE");
    await check("approved");
    await progress(3);
    await tool("End early");
    await state("STOPPED");
    await has("Keep the team calendar", "[data-handoff]");

    await choose(3);
    await at("collection-hours");
    await state("OPEN");
    await simple("Offer 17:00–18:30 UTC");
    await has("17:45");
    await click("Offer 17:00–18:30 UTC");
    assert.equal(await button("Start trial").count(), 0);
    await click("Consent as Bee");
    assert.equal(await button("Start trial").count(), 0);
    await click("Consent as Eli");
    await click("Start trial");
    await state("ACTIVE");
    await progress(3);
    if (await button("Jump to expiry").isVisible()) await click("Jump to expiry");
    else await tool("Jump to expiry");
    await state("EXPIRED");
    await progress(4);
    await has("17:00 UTC collection", "[data-handoff]");
    await check("trial");
    await options();
    await has("17:45");
    await options(false);
    await printView(true, async () => {
      await has("17:45");
      if (width > 860) await page.pdf({ path: directory + "/expired.pdf", format: "A4" });
    });

    await choose(4);
    await at("tool-library");
    await state("OPEN");
    await simple("Record rejection");
    await options();
    await page.getByLabel("Compare a rule").selectOption("MAJORITY");
    await has("Review required");
    await has("step-free entrance");
    assert.equal(await page.locator('[data-choice="BLOCK"]').count(), 1);
    await check("vote");
    await progress(4);
    await options(false);
    await click("Record rejection");
    await state("DECLINED");
    await progress(5);
    await click("View team handoff");
    await has("No Friday review is confirmed", "[data-week]");
    await has("Unfilled", "[data-week]");
    await has("Keep the team calendar", "[data-week]");
    await has("Keep the regular 17:00", "[data-week]");
    await has("Declined.", "[data-week]");
    assert.equal(await page.locator("[data-week] li").count(), 5);
    assert.doesNotMatch(await page.locator("[data-week]").innerText(), /withdrew|declined hours|14:00/i);
    await check("handoff");
    if (width > 860) await page.pdf({ path: directory + "/week.pdf", format: "A4" });
    await choose(4);
    await at("tool-library");
    await tool("Reset case");
    await progress(4);
    await click("Check new access");
    await click("Vote yes");
    await click("Record approval");
    await state("ACTIVE");
    await progress(5);
    await click("View team handoff");
    await has("in the east room", "[data-week]");
    await click("Try a new week");
    await progress(0);
    await state("OFFER");
    await choose(4);
    await at("tool-library");
    await page.setContent(html);
    await at("tool-library");
    await progress(0);
    for (const slug of ["collection-hours", "team-calendar", "repair-desk", "friday-review"]) {
      await page.evaluate(path => { location.hash = path; }, slug);
      await at(slug);
      await progress(0);
    }
    await page.evaluate(() => history.back());
    await at("repair-desk");
    await page.evaluate(() => history.forward());
    await at("friday-review");
    await click("Suggest noon");
    await state("COUNTER");
    await tool("Start over");
    await state("OFFER");
    await progress(0);
    await check();
    console.log(width + "px · 5 exercises, alternate outcomes, progress, summary, restart, hash links, print and no network passed");
  } catch (error) {
    console.error(errors);
    await page.screenshot({ path: directory + "/" + width + "-error.png", fullPage: true });
    throw error;
  } finally {
    await page.close();
  }
}

try {
  await Promise.all([exercise(1280), exercise(320)]);
} finally {
  await browser.close();
}
