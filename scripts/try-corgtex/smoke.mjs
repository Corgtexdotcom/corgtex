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
  page.setDefaultTimeout(3500);
  try {
    await page.setContent(html);
    const state = value => page.locator('[data-state="' + value + '"]').waitFor();
    const click = name => page.getByRole("button", { name, exact: true }).click();
    const switchTo = name => page.locator('[data-person="' + name + '"]').click();
    const has = async (expected, node = "article") => assert.ok(
      (await page.locator(node).innerText()).includes(expected), "Missing " + expected);
    const check = async label => {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 1, label + " overflow " + overflow);
      assert.deepEqual(errors, []);
      if (label) await page.screenshot({ path: directory + "/" + width + "-" + label + ".png", fullPage: true });
    };
    const open = async (i, id) => {
      if (width > 860) await page.locator('[data-case="' + id + '"]').click();
      else await page.getByLabel("Choose a case").selectOption(String(i));
      await state("OPEN");
    };

    await state("OFFER");
    await check("offer");
    await click("Suggest 12:00–14:00 UTC");
    await state("COUNTER");
    await switchTo("Eli");
    await has("No Friday review");
    assert.ok(!(await page.locator("article").innerText()).includes("14:00"));
    await switchTo("Ari");
    await click("Accept");
    await state("ACCEPT");
    await has("Wednesday", "[data-handoff]");
    await has("12:00–14:00 UTC", "[data-handoff]");
    await page.emulateMedia({ media: "print" });
    assert.equal(await page.locator(".history").isVisible(), false);
    assert.equal(await page.locator("[data-handoff]").isVisible(), true);
    await page.emulateMedia({ media: null });
    await switchTo("Eli");
    await check("agreed");
    await click("Reset case");
    await click("Decline");
    await state("DECLINE");
    await has("Wednesday", "[data-handoff]");
    await has("No Friday review", "[data-handoff]");
    await click("Reset case");
    await switchTo("Ari");
    await click("Withdraw");
    await state("WITHDRAW");

    await open(1, "SHIFT");
    await click("Pass");
    await has("Unfilled");
    await switchTo("Eli");
    await click("Take shift");
    await state("ACTIVE");
    await has("Eli covers");
    await switchTo("Bee");
    assert.equal(await page.getByRole("button", { name: "Release shift" }).count(), 0);
    await check("shift");
    await switchTo("Eli");
    await click("Release shift");
    await state("OPEN");
    await has("Unfilled");

    await open(2, "ADVICE");
    await click("Submit quote");
    await has("one-time cost", '[role="alert"]');
    await check("over");
    await click("Use €270");
    await page.getByLabel("Renews automatically").check();
    await click("Submit quote");
    await has("one-time cost", '[role="alert"]');
    await click("Use €270");
    await click("Submit quote");
    await click("Continue as Bee");
    await click("Advise on cancellation and export");
    await click("Continue as Ari");
    await page.locator("summary").click();
    await page.getByLabel("One-time quote").fill("269.50");
    await click("Submit quote");
    assert.equal(await page.getByRole("button", { name: /Approve/ }).count(), 0);
    await click("Continue as Bee");
    await click("Advise on cancellation and export");
    await click("Continue as Ari");
    await click("Approve €269.50");
    await state("ACTIVE");
    await check("approved");
    await click("End early");
    await state("STOPPED");
    await has("Keep the team calendar", "[data-handoff]");

    await open(3, "CONSENT");
    await has("17:45");
    await click("Offer 17:00–18:30 UTC");
    await has("Pending");
    await click("Continue as Bee");
    await click("Consent as Bee");
    await click("Continue as Eli");
    await click("Consent as Eli");
    await click("Continue as Ari");
    await click("Start trial");
    await state("ACTIVE");
    await click("Jump to expiry");
    await state("EXPIRED");
    await has("17:45");
    await has("17:00 UTC collection", "[data-handoff]");
    await check("trial");
    await page.emulateMedia({ media: "print" });
    await has("17:45");
    assert.equal(await page.locator(".bottom").isVisible(), false);
    if (width > 860) await page.pdf({ path: directory + "/expired.pdf", format: "A4" });
    await page.emulateMedia({ media: null });

    await open(4, "BALLOT");
    await page.getByLabel("Compare a rule").selectOption("MAJORITY");
    await has("Review required");
    await has("step-free entrance");
    assert.equal(await page.locator('[data-choice="BLOCK"]').count(), 1);
    await check("vote");
    await click("Record rejection");
    await state("DECLINED");
    await click("Reset case");
    await switchTo("Eli");
    await click("Imagine a ramp and vote yes");
    await click("Continue as Ari");
    await click("Record approval");
    await state("ACTIVE");
    await click("Start over");
    await state("OFFER");
    await open(4, "BALLOT");
    await page.setContent(html);
    await state("OFFER");
    await check();
    console.log(width + "px · peer, shift, advice, trial, ballot, reset, print visibility and no network passed");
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
