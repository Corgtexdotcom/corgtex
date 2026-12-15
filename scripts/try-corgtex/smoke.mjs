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
    const toolbar = page.locator("[data-queue-actions]");
    const manage = async name => {
      if (name.startsWith("Bring back ·") || name === "Advance 2 days") {
        if (!await page.locator("article[data-paused]").count()) await options();
        await page.locator("[data-deferred]").getByRole("button", { name, exact: true }).click();
      } else {
        await toolbar.getByRole("button", { name, exact: true }).click();
      }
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
      if (await toolbar.isVisible()) {
        const icons = await toolbar.boundingBox();
        const byline = await page.locator("#actor").boundingBox();
        const title = await page.locator("#question").boundingBox();
        assert.ok(icons.y + icons.height <= title.y + 1, label + " icons overlap question");
        assert.ok(icons.x >= byline.x + byline.width || icons.y + icons.height <= byline.y, label + " icons overlap actor");
      }
      assert.deepEqual(errors, []);
      if (label) await page.screenshot({ path: directory + "/" + width + "-" + label + ".png", fullPage: true });
    };
    const simple = async primary => {
      await button(primary).waitFor();
      assert.equal(await details.evaluate(node => node.open), false);
      assert.equal(await page.locator("details[data-later]").count(), 0);
      assert.ok(await toolbar.isVisible());
      const controls = await toolbar.locator("button").evaluateAll(nodes => nodes.map(n => {
        const { width, height } = n.getBoundingClientRect();
        return [n.getAttribute("aria-label"), n.title, n.textContent, !!n.querySelector("svg"), width >= 44 && height >= 44];
      }));
      assert.deepEqual(controls, ["Skip for now", "Remind me in 2 days", "Move to backlog",
        await page.locator('article[data-position="priority"]').count() ? "Remove priority" : "Prioritize"]
        .map(label => [label, label, "", true, true]));
      assert.deepEqual(await page.locator("button.primary:visible").allTextContents(), [primary]);
      assert.ok(await page.locator("button:visible:not([data-undo],[data-move])").count() <= 2, "Too many visible actions for " + primary);
    };

    const replies = page.locator("[data-replies]");
    const radio = value => replies.locator('input[name=reply][value="' + value + '"]');
    const message = replies.locator("textarea[name=message]");
    const other = replies.locator("textarea[name=other]");
    const update = page.getByLabel("Team update", { exact: true });
    const reply = page.locator("[data-conversation]");
    const handoff = () => page.locator("[data-handoff]").textContent();
    const editUpdate = () => page.locator("[data-edit-update]").click();
    const followUp = () => page.locator("[data-follow-up]").click();
    const inlineDraft = async editor => {
      assert.ok(await editor.isVisible() && await editor.isEditable());
      assert.ok(await editor.evaluate(node => node.scrollHeight <= node.clientHeight + 1), "Draft needs scrolling");
      return editor.inputValue();
    };
    const answers = async (first, second) => {
      await replies.waitFor();
      assert.equal(await page.locator("[data-goal] select").count(), 0);
      assert.deepEqual(await replies.locator('input[type=radio][name=reply]:visible')
        .evaluateAll(nodes => nodes.map(node => node.value)), [first, second, "other"]);
      assert.ok(await other.isVisible() && await other.isEditable(), "Other must allow typing directly");
      const box = await page.locator("[data-goal]").boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= height, "Question, answers and action must fit together at " + width);
      for (const key of [first, second, "other"]) {
        const row = replies.locator('[data-choice="' + key + '"]');
        assert.ok(await row.evaluate(node => {
          const rect = node.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return rect.height >= 44 && rect.left >= 0 && rect.right <= innerWidth &&
            node.scrollWidth <= node.clientWidth + 1 && node.contains(hit);
        }), "Unreachable or clipped reply at " + width + "px: " + key);
      }
    };
    await state("TASK");
    await progress(0);
    await simple("Ask Ari");
    await answers("details", "call");
    assert.ok(await radio("details").isChecked());
    assert.match(await replies.innerText(), /recommended/i);
    const question = await inlineDraft(message);
    assert.match(question, /CRM|export/i);
    assert.equal(await reply.isVisible(), false);
    await check("task");

    // Choosing, saving and closing are three separate decisions.
    await button("Ask Ari").press("Enter");
    await simple("Save update");
    assert.ok(await reply.isVisible());
    assert.match(await reply.innerText(), /Ari/);
    assert.equal(await replies.isVisible(), false);
    const suggestion = await inlineDraft(update);
    assert.match(suggestion, /CRM/i);
    assert.ok(!(await handoff()).includes(suggestion));
    await check("suggestion");
    await click("Save update");
    await simple("Mark done");
    assert.ok((await handoff()).includes(suggestion));
    await progress(0);
    await click("Mark done");
    await state("DONE");
    await progress(1);
    await tool("Reset case");
    await state("TASK");
    await progress(0);

    // Switch responses with the keyboard without asking Ari. A partial answer
    // should lead to a question about approval instead of a premature plan.
    await radio("details").press("ArrowDown");
    assert.ok(await radio("call").isChecked());
    assert.equal(await reply.isVisible(), false);
    assert.match(await inlineDraft(message), /14:00/);
    await click("Ask Ari");
    await simple("Ask Ari");
    await answers("approval", "call");
    assert.ok(await radio("approval").isChecked());
    assert.match(await reply.innerText(), /backup/i);
    assert.match(await inlineDraft(message), /approv|sign.off/i);
    await check("follow-up");
    await editUpdate();
    assert.equal(await update.inputValue(), "");
    assert.ok(await button("Save update").isDisabled());
    await followUp();
    assert.ok(await radio("approval").isChecked());
    const clarification = "Can the finance contact confirm approval today?";
    await message.fill(clarification);
    await manage("Skip for now");
    await at("friday-review");
    await click("Undo");
    await at("repair-plan");
    assert.equal(await message.inputValue(), clarification);
    await button("Ask Ari").press("Enter");
    await simple("Save update");
    const prepared = await inlineDraft(update);
    assert.match(prepared, /CRM/i);
    await check("prepared");
    await printView(false, async () => {
      const printed = await page.locator("body").innerText();
      assert.ok(!printed.includes(clarification) && !printed.includes(prepared));
    });
    await click("Save update");
    assert.ok((await handoff()).includes(prepared));
    await printView(false, async () => {
      await has(prepared, "body");
      assert.doesNotMatch(await page.locator("body").innerText(), /finance contact/);
    });
    await progress(0);
    await tool("Reset case");

    // Working on a reply should never replace an unsent team note.
    await editUpdate();
    await update.fill("Wait for the migration sign-off.");
    await followUp();
    await radio("call").check();
    await button("Ask Ari").dblclick();
    assert.ok(await radio("approval").isChecked(), "A double click must not ask the follow-up for Bee");
    await editUpdate();
    assert.equal(await update.inputValue(), "Wait for the migration sign-off.");
    await followUp();
    await click("Ask Ari");
    assert.equal(await update.inputValue(), "Wait for the migration sign-off.");
    assert.doesNotMatch(await handoff(), /migration sign-off/);
    await tool("Reset case");

    // Bee can write the plan directly without asking Ari or committing a draft.
    await editUpdate();
    await update.fill("Review the migration report first.");
    await followUp();
    assert.equal(await message.inputValue(), question);
    await editUpdate();
    assert.equal(await update.inputValue(), "Review the migration report first.");
    assert.equal(await reply.isVisible(), false);
    await printView(false, async () => {
      assert.doesNotMatch(await page.locator("body").innerText(), /migration report/);
    });
    await click("Save update");
    assert.match(await handoff(), /migration report/);
    assert.equal(await reply.isVisible(), false);
    await tool("Reset case");
    await simple("Ask Ari");

    await choose(3);
    await at("team-calendar");
    await toolbar.getByRole("button", { name: "Prioritize", exact: true }).press("Space");
    await toolbar.locator('button[aria-pressed="true"]').waitFor();
    await page.locator('article[data-position="priority"]').waitFor();
    await choose(0);
    await at("repair-plan");
    await manage("Skip for now");
    await at("team-calendar");
    await manage("Remove priority");
    await page.locator('article[data-position="normal"]').waitFor();
    await manage("Bring back · Launch plan");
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
    const privateText = "Has the finance contact reviewed the export?";
    await message.fill("   ");
    assert.ok(await button("Ask Ari").isDisabled());
    await message.fill(privateText);
    await other.fill("   ");
    assert.ok(await radio("other").isChecked());
    assert.ok(await button("Ask Ari").isDisabled());
    await other.fill("Who is the launch owner?");
    await editUpdate();
    await choose(1);
    await at("friday-review");
    assert.equal(await other.inputValue(), "", "An unsent question must stay on its own card");
    await choose(0);
    await at("repair-plan");
    await followUp();
    assert.ok(await radio("other").isChecked());
    assert.equal(await other.inputValue(), "Who is the launch owner?");
    await radio("call").check();
    assert.match(await message.inputValue(), /14:00/);
    assert.equal(await other.inputValue(), "Who is the launch owner?");
    await radio("details").check();
    assert.equal(await message.inputValue(), privateText);
    await manage("Skip for now");
    await at("friday-review");
    await click("Undo");
    await at("repair-plan");
    assert.equal(await message.inputValue(), privateText);
    assert.equal(await reply.isVisible(), false);
    await check("ask");
    await button("Ask Ari").dblclick();
    assert.ok(await update.isVisible(), "Double-clicking Ask Ari must leave the suggestion open for review");
    assert.ok(!(await handoff()).includes(suggestion));
    assert.ok(await reply.isVisible());
    await options();
    await has(privateText, "[data-options] .history");
    await options(false);
    await page.locator('article[data-position="priority"]').waitFor();
    await progress(0);
    await update.fill("Draft plan for Northstar.");
    await followUp();
    await other.fill("Please include the launch owner.");
    await click("Ask Ari");
    await options();
    await has("Please include the launch owner.", "[data-options] .history");
    await options(false);
    await check("conversation");
    assert.equal(await update.inputValue(), "Draft plan for Northstar.");
    await update.fill("   ");
    assert.ok(await button("Save update").isDisabled());
    await update.fill("Draft plan for Northstar.");
    await click("Save update");
    await progress(0);
    await click("Edit update");
    assert.equal(await update.inputValue(), "Draft plan for Northstar.");
    const sharedText = "Start the approved CRM migration at 08:45 UTC.";
    await update.fill(sharedText);
    await click("Back to saved plan");
    assert.match(await handoff(), /Draft plan for Northstar/);
    await click("Edit update");
    assert.equal(await update.inputValue(), sharedText);
    await click("Save update");
    await page.locator('article[data-position="priority"]').waitFor();
    assert.ok((await handoff()).includes(sharedText));
    await printView(false, async () => {
      await has(sharedText, "body");
      assert.doesNotMatch(await page.locator("body").innerText(), /finance contact|launch owner|Draft plan|14:00/);
    });
    await manage("Move to backlog");
    await at("friday-review");
    await state("OFFER");
    await progress(0);

    // Both fixed answers and a directly editable third answer share a single
    // confirmation. Neither a new time nor a custom proposal publishes itself.
    await simple("Propose time");
    await tool("Reset case");
    await answers("later", "accept");
    assert.match(await replies.innerText(), /recommended/i);
    assert.match(await replies.innerText(), /12:00/);
    assert.match(await replies.innerText(), /10:00/);
    assert.ok(await radio("later").isChecked());
    await check("offer");
    await other.fill("Hold for the finance contact");
    await radio("later").check();
    await radio("later").press("ArrowDown");
    assert.ok(await radio("accept").isChecked());
    await state("OFFER");
    await button("Accept").press("Enter");
    await state("ACCEPT");
    assert.match(await handoff(), /10:00–12:00 UTC/);
    assert.doesNotMatch(await handoff(), /finance contact/);
    await progress(1);
    await tool("Reset case");
    await button("Propose time").dblclick();
    await state("COUNTER");
    await page.locator("article:focus").waitFor();
    await progress(0);
    assert.doesNotMatch(await handoff(), /14:00/);
    await options();
    await button("Print handoff").waitFor();
    await printView(false, async () => {
      assert.doesNotMatch(await page.locator("body").innerText(), /14:00/);
    });
    await options(false);
    await radio("accept").check();
    await click("Accept");
    await state("ACCEPT");
    await progress(1);
    assert.match(await handoff(), /12:00–14:00 UTC/);
    await printView(false, () => has("12:00–14:00 UTC", "[data-handoff]"));
    await check("agreed");
    await tool("Reset case");
    await progress(0);

    const counter = "Friday at 15:45 UTC with the account leads";
    await other.fill("  ");
    assert.ok(await radio("other").isChecked());
    assert.ok(await button("Propose change").isDisabled());
    await other.fill(counter);
    await radio("later").check();
    assert.equal(await other.inputValue(), counter);
    await other.click();
    assert.ok(await radio("other").isChecked());
    await state("OFFER");
    await choose(2);
    await at("repair-desk");
    await choose(1);
    await at("friday-review");
    assert.equal(await other.inputValue(), counter);
    assert.ok(await radio("other").isChecked());
    await check("other");
    await button("Propose change").press("Enter");
    await state("COUNTER");
    await answers("accept", "decline");
    await has(counter, "#note");
    assert.equal(await other.inputValue(), "", "Each participant starts with a fresh draft");
    assert.doesNotMatch(await handoff(), /15:45/);
    await printView(false, async () => {
      assert.doesNotMatch(await page.locator("body").innerText(), /15:45/);
    });
    await progress(0);
    await radio("accept").check();
    await click("Accept");
    await state("ACCEPT");
    assert.ok((await handoff()).includes(counter));
    await printView(false, () => has(counter, "body"));
    await progress(1);
    await tool("Reset case");
    await click("Propose time");
    await radio("decline").check();
    await click("Decline");
    await state("DECLINE");
    await progress(1);
    assert.doesNotMatch(await handoff(), /14:00/);
    await tool("Reset case");
    await click("Propose time");
    await other.fill(counter);
    await click("Propose change");
    await has(counter, "#note");
    await progress(0);
    await tool("Withdraw offer");
    await state("WITHDRAW");
    await progress(1);
    assert.doesNotMatch(await handoff(), /15:45/);

    await page.locator("[data-continue]").press("Enter");
    await at("repair-desk");
    await state("OPEN");
    await simple("Take shift");
    await has("Northstar", "#note");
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
    await has("17:00 UTC cutoff for support", "[data-handoff]");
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
    await has("account IDs");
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
    await manage("Bring back · Launch plan");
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
    assert.doesNotMatch(await page.locator("[data-week]").innerText(), /finance contact|launch owner|Draft plan|15:45/i);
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
    await click("Verify export");
    await click("Vote yes");
    await click("Record approval");
    await state("ACTIVE");
    await progress(5);
    await click("Next · Launch plan");
    await at("repair-plan");
    await has(sharedText, "[data-handoff]");
    await click("Mark done");
    await progress(6);
    await click("View team handoff");
    await has("new CRM to Northstar’s sales team", "[data-week]");
    await click("Try a new week");
    await progress(0);
    await state("TASK");
    assert.doesNotMatch(await page.locator("article").innerText(), /finance contact|launch owner|08:45/);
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
    await click("Propose time");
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
