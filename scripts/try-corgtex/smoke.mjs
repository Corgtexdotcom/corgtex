import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

const source = resolve(process.argv[2] || ".artifacts/Try-Corgtex.html");
const html = await readFile(source, "utf8");
const directory = ".artifacts/try-corgtex";
await mkdir(directory, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });

async function exercise(width, height) {
  const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: "block" });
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
    const later = page.locator("details[data-later]");
    const manage = async name => {
      if (!await later.evaluate(node => node.open)) await later.locator(":scope > summary").click();
      await later.getByRole("button", { name, exact: true }).click();
    };
    const printView = async (withHistory, verify) => {
      await page.emulateMedia({ media: "print" });
      try {
        assert.equal(await details.isVisible(), false);
        assert.equal(await page.locator(".decision:visible").count(), 0);
        assert.equal(await page.locator("textarea:visible, [data-conversation]:visible").count(), 0);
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
      if (await page.locator(".plan .byline").isVisible() && !await later.evaluate(node => node.open)) {
        const date = await page.locator(".plan .byline").boundingBox();
        const menu = await later.locator("summary").boundingBox();
        assert.ok(date.x + date.width <= menu.x || date.y >= menu.y + menu.height, "Date overlaps Later");
      }
      assert.deepEqual(errors, []);
      if (label) await page.screenshot({ path: directory + "/" + width + "-" + label + ".png", fullPage: true });
    };
    const simple = async primary => {
      await button(primary).waitFor();
      assert.equal(await details.evaluate(node => node.open), false);
      assert.equal(await later.evaluate(node => node.open), false);
      assert.deepEqual(await page.locator("button.primary:visible").allTextContents(), [primary]);
      const actions = page.locator("button:visible:not([data-undo], .composer [data-reply])");
      assert.ok(await actions.count() <= 2, "Too many visible actions for " + primary);
    };

    const composer = page.locator(".composer");
    const step = () => composer.getAttribute("data-step");
    const quick = key => composer.locator('button[data-reply="' + key + '"]');
    const editUpdate = () => composer.locator("button[data-edit-update]").click();
    const followUp = () => composer.locator("button[data-follow-up]").click();
    const suggestions = async (active, keys) => {
      assert.equal(await step(), active);
      assert.equal(await composer.locator("select").count(), 0);
      assert.equal(await composer.locator("button[data-reply]:visible").count(), keys.length + 1);
      assert.equal(await composer.locator("[data-replies] button:visible").count(), keys.length);
      const tops = await composer.locator("[data-replies] button").evaluateAll(nodes =>
        nodes.map(node => node.getBoundingClientRect().top));
      assert.equal(new Set(tops).size, 1, "Keep short replies on one line at " + width + "px");
      for (const key of [...keys, "custom"]) {
        const chip = quick(key);
        assert.ok(await chip.isVisible() && await chip.isEnabled());
        assert.equal(await chip.getAttribute("aria-pressed"), String(key === active));
        assert.ok(await chip.evaluate(node => {
          const box = node.getBoundingClientRect();
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return node.tabIndex >= 0 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth &&
            node.scrollWidth <= node.clientWidth + 1 && node.contains(hit);
        }), "Unreachable or clipped reply at " + width + "px: " + key);
      }
    };
    const message = page.getByLabel("Message to Ari");
    const update = page.getByLabel("Team update", { exact: true });
    const reply = page.locator("[data-conversation]");
    const inlineDraft = async editor => {
      assert.ok(await editor.isVisible() && await editor.isEditable());
      assert.ok(await editor.evaluate(node => node.scrollHeight <= node.clientHeight + 1), "Draft needs scrolling");
      const box = await page.locator("[data-goal]").boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= height, "Task context and action must fit together");
      return editor.inputValue();
    };
    await state("TASK");
    await progress(0);
    await simple("Ask Ari");
    await suggestions("details", ["details", "access", "call"]);
    const question = await inlineDraft(message);
    assert.match(question, /step-free/i);
    assert.equal(await reply.isVisible(), false);
    await check("task");

    // The suggested path takes three explicit decisions, with no editor-opening clicks.
    await button("Ask Ari").press("Enter");
    await simple("Save update");
    assert.ok(await reply.isVisible());
    assert.match(await reply.innerText(), /Ari/);
    assert.match(await reply.innerText(), /lobby/i);
    assert.equal(await step(), "update");
    assert.equal(await composer.locator("[data-reply]:visible").count(), 0);
    const suggestion = await inlineDraft(update);
    assert.match(suggestion, /lobby/i);
    assert.ok(!(await page.locator("[data-handoff]").innerText()).includes(suggestion));
    await check("suggestion");
    await click("Save update");
    await simple("Mark done");
    await has(suggestion, "[data-handoff]");
    await progress(0);
    await click("Mark done");
    await state("DONE");
    await progress(1);
    await tool("Reset case");
    await state("TASK");
    await progress(0);

    // One confirmed requirement should lead to one specific follow-up, never a room plan.
    await quick("access").press("Space");
    await suggestions("access", ["details", "access", "call"]);
    assert.equal(await reply.isVisible(), false);
    assert.notEqual(await message.inputValue(), question);
    assert.match(await inlineDraft(message), /step-free/);
    await click("Ask Ari");
    await simple("Ask Ari");
    await suggestions("space", ["space", "call"]);
    assert.match(await reply.innerText(), /Ari · example reply.*ramp/s);
    assert.match(await inlineDraft(message), /both benches/);
    await has("Bench space is still unconfirmed.", "#cue");
    await check("follow-up");
    await editUpdate();
    assert.equal(await update.inputValue(), "");
    assert.ok(await button("Save update").isDisabled());
    await followUp();
    assert.equal(await step(), "space");
    const clarification = "Can we fit both benches without blocking the ramp or door?";
    await message.fill(clarification);
    await manage("Skip for now");
    await at("friday-review");
    await click("Undo");
    await at("repair-plan");
    assert.equal(await message.inputValue(), clarification);
    await button("Ask Ari").press("Enter");
    await simple("Save update");
    await has("east wall", "[data-conversation]");
    const prepared = await inlineDraft(update);
    assert.match(prepared, /east wall/);
    assert.match(prepared, /ramp clear/);
    await check("prepared");
    await printView(false, async () => {
      assert.doesNotMatch(await page.locator("body").innerText(), /ramp or door|east wall|measured/);
    });
    await click("Save update");
    await has(prepared, "[data-handoff]");
    await printView(false, async () => {
      await has(prepared, "body");
      assert.doesNotMatch(await page.locator("body").innerText(), /ramp or door|measured/);
    });
    await progress(0);
    await tool("Reset case");

    // The next question reflects what Ari has already answered.
    await click("Ask Ari");
    await followUp();
    await suggestions("layout", ["layout", "call"]);
    assert.match(await message.inputValue(), /Where in the lobby/);
    await click("Ask Ari");
    assert.match(await update.inputValue(), /east wall/);
    await followUp();
    await suggestions("setup", ["setup", "call"]);
    await click("Ask Ari");
    assert.match(await update.inputValue(), /08:30/);
    await tool("Reset case");

    // Even a newly supported plan cannot replace Bee’s own unsent words.
    await editUpdate();
    await update.fill("Keep the south entrance clear.");
    await followUp();
    await quick("access").click();
    await button("Ask Ari").dblclick();
    assert.equal(await step(), "space", "A double click must not ask the follow-up for Bee");
    await editUpdate();
    assert.equal(await update.inputValue(), "Keep the south entrance clear.");
    await followUp();
    await click("Ask Ari");
    assert.equal(await update.inputValue(), "Keep the south entrance clear.");
    assert.doesNotMatch(await page.locator("[data-handoff]").innerText(), /south entrance|east wall/);
    await tool("Reset case");

    // Bee can write the plan directly without asking Ari or committing a draft.
    await editUpdate();
    await update.fill("Use the library foyer.");
    await followUp();
    assert.equal(await message.inputValue(), question);
    await editUpdate();
    assert.equal(await update.inputValue(), "Use the library foyer.");
    assert.equal(await reply.isVisible(), false);
    await printView(false, async () => {
      assert.doesNotMatch(await page.locator("body").innerText(), /library foyer/);
    });
    await click("Save update");
    await has("Use the library foyer.", "[data-handoff]");
    assert.equal(await reply.isVisible(), false);
    await tool("Reset case");
    await simple("Ask Ari");

    await choose(3);
    await at("team-calendar");
    await manage("Prioritize");
    await page.locator('article[data-position="priority"]').waitFor();
    await choose(0);
    await at("repair-plan");
    await manage("Skip for now");
    await at("team-calendar");
    await manage("Remove priority");
    await page.locator('article[data-position="normal"]').waitFor();
    await manage("Bring back · Repair plan");
    await at("repair-plan");
    await manage("Move to backlog");
    await at("friday-review");
    await progress(0);
    await click("Undo");
    await at("repair-plan");
    await manage("Remind me in 2 days");
    await at("friday-review");
    await progress(0);
    await manage("Advance 2 days");
    await at("repair-plan");
    await page.locator('article[data-position="normal"]').waitFor();
    await manage("Prioritize");
    const privateText = "Can we enter the lobby through the side door?";
    await message.fill("   ");
    assert.ok(await button("Ask Ari").isDisabled());
    await message.fill(privateText);
    await quick("custom").click();
    assert.equal(await message.inputValue(), "");
    assert.ok(await button("Ask Ari").isDisabled());
    await message.fill("Where can visitors park?");
    await editUpdate();
    await choose(1);
    await at("friday-review");
    await choose(0);
    await at("repair-plan");
    await followUp();
    assert.equal(await step(), "custom");
    assert.equal(await message.inputValue(), "Where can visitors park?");
    await quick("call").press("Enter");
    assert.match(await message.inputValue(), /14:00/);
    await quick("custom").click();
    assert.equal(await message.inputValue(), "Where can visitors park?");
    await quick("details").click();
    assert.equal(await message.inputValue(), privateText);
    await manage("Skip for now");
    await at("friday-review");
    await click("Undo");
    await at("repair-plan");
    assert.equal(await message.inputValue(), privateText);
    assert.equal(await reply.isVisible(), false);
    await check("ask");
    // At desktop width the second click can land on the new Save update button.
    await button("Ask Ari").dblclick();
    assert.ok(await update.isVisible(), "Double-clicking Ask Ari must leave the suggestion open for review");
    assert.ok(!(await page.locator("[data-handoff]").innerText()).includes(suggestion));
    assert.ok(await reply.isVisible());
    await options();
    await has(privateText, "[data-options] .history");
    await options(false);
    await page.locator('article[data-position="priority"]').waitFor();
    await progress(0);
    await update.fill("Draft plan for Saturday.");
    await followUp();
    await quick("call").click();
    assert.match(await message.inputValue(), /14:00/);
    await click("Ask Ari");
    await has("14:00", "[data-conversation]");
    assert.equal(await update.inputValue(), "Draft plan for Saturday.");
    await followUp();
    await quick("custom").click();
    await message.fill("I can bring a toolbox.");
    await click("Ask Ari");
    await options();
    await has("I can bring a toolbox.", "[data-options] .history");
    await options(false);
    await check("conversation");
    assert.equal(await update.inputValue(), "Draft plan for Saturday.");
    await update.fill("   ");
    assert.ok(await button("Save update").isDisabled());
    await update.fill("Draft plan for Saturday.");
    await click("Save update");
    await progress(0);
    await click("Edit update");
    assert.equal(await update.inputValue(), "Draft plan for Saturday.");
    const sharedText = "Set up the repair desk in the lobby at 08:45.";
    await update.fill(sharedText);
    await click("Back to saved plan");
    await has("Draft plan for Saturday.", "[data-handoff]");
    await click("Edit update");
    assert.equal(await update.inputValue(), sharedText);
    await click("Save update");
    await page.locator('article[data-position="priority"]').waitFor();
    await has(sharedText, "[data-handoff]");
    await printView(false, async () => {
      await has(sharedText, "body");
      assert.doesNotMatch(await page.locator("body").innerText(), /side door|toolbox|Draft plan|14:00/);
    });
    await manage("Move to backlog");
    await at("friday-review");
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

    await choose(3);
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
    await manage("Skip for now");
    await at("collection-hours");
    await click("Undo");
    await at("team-calendar");
    assert.equal(await amount.inputValue(), "269.50");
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

    await choose(4);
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

    await choose(5);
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
    assert.equal(await button("View team handoff").count(), 0);
    await click("Review later");
    await page.locator("article[data-paused]").waitFor();
    await check("later");
    await manage("Bring back · Repair plan");
    await at("repair-plan");
    await has(sharedText, "[data-handoff]");
    await manage("Prioritize");
    await click("Mark done");
    await state("DONE");
    await page.locator('article[data-position="normal"]').waitFor();
    await progress(6);
    await click("View team handoff");
    await has(sharedText, "[data-week]");
    await has("No Friday review is confirmed", "[data-week]");
    await has("Unfilled", "[data-week]");
    await has("Keep the team calendar", "[data-week]");
    await has("Keep the regular 17:00", "[data-week]");
    await has("Declined.", "[data-week]");
    assert.equal(await page.locator("[data-week] li").count(), 6);
    assert.doesNotMatch(await page.locator("[data-week]").innerText(), /side door|toolbox|Draft plan|withdrew|declined hours|14:00/i);
    await check("handoff");
    if (width > 860) await page.pdf({ path: directory + "/week.pdf", format: "A4" });
    await choose(5);
    await at("tool-library");
    await tool("Reset case");
    await progress(5);
    await choose(0);
    await at("repair-plan");
    await click("Reopen task");
    await progress(4);
    await manage("Skip for now");
    await at("tool-library");
    await click("Check new access");
    await click("Vote yes");
    await click("Record approval");
    await state("ACTIVE");
    await progress(5);
    await click("Next · Repair plan");
    await at("repair-plan");
    await has(sharedText, "[data-handoff]");
    await click("Mark done");
    await progress(6);
    await click("View team handoff");
    await has("in the east room", "[data-week]");
    await click("Try a new week");
    await progress(0);
    await state("TASK");
    assert.doesNotMatch(await page.locator("article").innerText(), /side door|toolbox|08:45/);
    await choose(5);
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
    await state("TASK");
    await progress(0);
    await check();
    console.log(width + "px · 6 exercises, inline suggestions, partial replies, prepared plan, draft recovery, queue, progress, handoff, restart, hash links, print and no network passed");
  } catch (error) {
    console.error(errors);
    await page.screenshot({ path: directory + "/" + width + "-error.png", fullPage: true });
    throw error;
  } finally {
    await page.close();
  }
}

try {
  await Promise.all([exercise(1280, 880), exercise(390, 844), exercise(320, 640)]);
} finally {
  await browser.close();
}
