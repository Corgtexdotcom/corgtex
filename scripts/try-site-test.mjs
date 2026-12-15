// Start two copies of the built site on localhost, one enabled and one disabled.
// See apps/site/try.md. The checks never submit the email form or contact external services.
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const active = "http://localhost:3176";
const disabled = "http://localhost:3177";
const artifact = await readFile("apps/site/.generated/Try-Corgtex.html");
const cases = ["repair-plan", "friday-review", "repair-desk", "team-calendar", "collection-hours", "tool-library"];
const folder = ".artifacts/try-site";
await mkdir(folder, { recursive: true });

for (const root of [active, disabled]) {
  const enabled = root === active;
  for (const path of ["/try", "/try?download=1"]) {
    const response = await fetch(root + path, {
      headers: { "Accept-Language": "es", cookie: "NEXT_LOCALE=es; exercise=fictional-value" },
      redirect: "error",
    });
    assert.equal(response.status, enabled ? 200 : 404);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!enabled) {
      assert.equal(bytes.length, 0);
      continue;
    }
    assert.ok(bytes.equals(artifact));
    assert.equal(response.headers.get("content-language"), "en");
    assert.match(response.headers.get("content-security-policy"), /sandbox allow-scripts allow-modals/);
    assert.equal(response.headers.get("content-disposition"),
      path === "/try" ? null : 'attachment; filename="Try-Corgtex.html"');
  }
  for (const path of ["/demo", "/es/demo"]) {
    const response = await fetch(root + path, { redirect: "error" });
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.equal(html.includes('href="/try"'), enabled);
    assert.ok(html.includes('data-demo-url="https://selfserve.corgtex.com' + path + '"'));
  }
}
console.log("Both flag settings, byte identity, locale isolation and live demo destinations passed.");

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  for (const [lang, width] of [["en", 1280], ["es", 320]]) {
    const context = await browser.newContext({
      locale: lang, viewport: { width, height: 900 },
    });
    const errors = [];
    context.on("serviceworker", () => errors.push("Unexpected service worker"));
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== active) return route.abort();
      if (url.pathname === "/api/analytics") return route.fulfill({ status: 204 });
      if (route.request().method() !== "GET") {
        errors.push(url.pathname);
        return route.abort();
      }
      return route.continue();
    });
    await page.goto(active + (lang === "es" ? "/es/demo" : "/demo"));
    await page.locator("#trial-title").waitFor();
    assert.equal(await page.locator("h1").count(), 1);
    const section = page.locator("section[aria-labelledby=trial-title]");
    const start = section.getByRole("link", { name: lang === "es" ? "Iniciar el recorrido" : "Start the walkthrough" });
    assert.equal(await start.getAttribute("href"), "/try");
    assert.equal(await start.getAttribute("rel"), "noreferrer");
    assert.equal(await section.getByRole("link").count(), 1);
    assert.equal(await section.locator("details[open]").count(), 0);
    assert.ok((await start.boundingBox()).height >= 44);
    assert.ok(await page.locator("form[data-demo-url]").isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: folder + "/site-" + lang + ".png" });
    const intro = await section.boundingBox();
    await page.setViewportSize({ width, height: Math.ceil(intro.y + intro.height) });
    await page.screenshot({ path: folder + "/intro-" + lang + ".png" });
    await page.setViewportSize({ width, height: 900 });
    await section.locator("summary").press("Enter");
    assert.equal(await section.locator('a[href^="/try#"]').count(), cases.length);
    for (const slug of cases) {
      const link = section.locator('a[href="/try#' + slug + '"]');
      assert.ok(await link.isVisible());
      assert.equal(await link.getAttribute("rel"), "noreferrer");
      assert.ok((await link.boundingBox()).height >= 44);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const [download] = await Promise.all([
      page.waitForEvent("download"), section.locator("a[download]").click(),
    ]);
    assert.equal(download.suggestedFilename(), "Try-Corgtex.html");
    assert.ok((await readFile(await download.path())).equals(artifact));
    const entry = lang === "es" ? section.locator('a[href="/try#repair-plan"]') : start;
    await entry.press("Enter");
    await page.locator('article[data-case-slug="repair-plan"]').waitFor();
    assert.equal(new URL(page.url()).hash, lang === "es" ? "#repair-plan" : "");
    assert.equal(await page.evaluate(() => document.referrer), "");
    const message = page.getByLabel("Message to Ari");
    assert.ok(await message.isVisible() && await message.isEditable());
    assert.match(await message.inputValue(), /step-free/i);
    assert.equal(await page.locator(".composer select").count(), 0);
    const replies = page.locator("[data-replies]");
    assert.equal(await replies.locator("button:visible").count(), 3);
    assert.equal(await page.locator("[data-conversation]").isVisible(), false);
    await page.screenshot({ path: folder + "/trial-" + lang + ".png", fullPage: true });
    if (lang === "es") {
      const ask = page.getByRole("button", { name: "Ask Ari", exact: true });
      const access = replies.locator("button[data-reply=access]");
      await access.press("Enter");
      assert.equal(await access.getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator("[data-conversation]").isVisible(), false);
      await ask.press("Enter");
      assert.equal(await replies.locator("button[data-reply=space]").getAttribute("aria-pressed"), "true");
      assert.match(await message.inputValue(), /both benches/);
      await ask.press("Enter");
      assert.equal(await replies.isVisible(), false);
      assert.match(await page.getByLabel("Team update", { exact: true }).inputValue(), /east wall/);
      assert.doesNotMatch(await page.locator("[data-handoff]").innerText(), /east wall/);
      await page.getByLabel("Choose a case").selectOption(String(cases.indexOf("team-calendar")));
      await page.locator('article[data-case-slug="team-calendar"]').waitFor();
      assert.equal(new URL(page.url()).hash, "#team-calendar");
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("English desktop and Spanish phone entry, keyboard links and identical downloads passed.");

  // The CSP sandbox already denies service workers. Playwright's blocking
  // shim would itself try to read the forbidden serviceWorker property.
  const context = await browser.newContext({ locale: "es" });
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const requests = [];
  const errors = [];
  context.on("serviceworker", () => errors.push("Unexpected service worker"));
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", line => { if (line.type() === "error") errors.push(line.text()); });
  await page.route("**/*", route => {
    const req = route.request();
    requests.push(req.url());
    if (req.url() === active + "/try" && req.method() === "GET" && req.isNavigationRequest()) return route.continue();
    return route.abort();
  });
  for (const slug of cases) {
    await page.goto(active + "/try#" + slug);
    await page.locator('article[data-case-slug="' + slug + '"]').waitFor();
    assert.equal(await page.evaluate(() => window.origin), "null");
    if (slug === "friday-review") {
      await page.getByRole("button", { name: /^Suggest / }).click();
      await page.locator('[data-state="COUNTER"]').waitFor();
      await page.reload();
      await page.locator('[data-state="OFFER"]').waitFor();
    }
  }
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const choose = slug => page.getByLabel("Choose a case").selectOption(String(cases.indexOf(slug)));
  await choose("repair-plan");
  await page.getByLabel("Message to Ari").fill("Can I pick up the keys on Friday?");
  assert.equal(await page.locator("[data-conversation]").isVisible(), false);
  await click("Ask Ari");
  await page.locator("[data-conversation]").waitFor();
  const update = page.getByLabel("Team update", { exact: true });
  assert.match(await update.inputValue(), /lobby/i);
  await update.fill("I will set up the tables in the lobby before the shift.");
  await click("Save update");
  assert.doesNotMatch(await page.locator("[data-handoff]").innerText(), /pick up the keys/);
  await click("Mark done");
  await click("Next · Friday review");
  await page.locator('article[data-case-slug="friday-review"]').waitFor();
  await choose("repair-desk");
  await page.locator('article[data-case-slug="repair-desk"]').waitFor();
  await page.getByRole("button", { name: "Take shift" }).click();
  await page.locator('[data-state="ACTIVE"]').waitFor();
  await page.locator("button[data-continue]").click();
  await page.locator('article[data-case-slug="team-calendar"]').waitFor();
  await page.goBack();
  await page.locator('article[data-case-slug="repair-desk"] [data-state="ACTIVE"]').waitFor();
  await page.goForward();
  // Exercise the whole sequence under /try's response sandbox, including
  // both ways of entering a quote. The hosted page cannot submit forms.
  const quote = page.getByLabel("One-time quote (€)");
  await click("Submit quote");
  await click("Give advice");
  await click("Change quote");
  await quote.fill("301");
  await quote.press("Enter");
  await page.getByRole("alert").waitFor();
  await quote.fill("295");
  await quote.press("Enter");
  await click("Give advice");
  await click("Approve €295");
  await click("Next · Collection hours");
  await click("Offer 17:00–18:30 UTC");
  await click("Consent as Bee");
  await click("Consent as Eli");
  await click("Start trial");
  await click("Jump to expiry");
  await click("Next · Tool library");
  await click("Record rejection");
  await click("Next · Friday review");
  await click("Suggest noon");
  await click("Accept");
  await click("View team handoff");
  const shared = await page.locator("[data-week]").innerText();
  assert.match(shared, /€295/);
  assert.match(shared, /set up the tables/);
  assert.doesNotMatch(shared, /pick up the keys/);
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, [active + "/try", active + "/try"]);
  assert.deepEqual(await context.storageState(), { cookies: [], origins: [] });
  console.log("All six hosted cases, editable replies, direct links, quote buttons and Enter, history, reset and final handoff passed. No extra requests, cookies or application storage.");
  await context.close();
} finally {
  await browser.close();
}
