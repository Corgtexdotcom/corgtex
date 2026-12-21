import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { retained } from "./retained-selfserve.mjs";
import { isReleaseOwner } from "./release-operator.mjs";
import {
  SELFSERVE_VALIDATION_TARGET as target, fullReleaseSha, requireValidation, selfserveReadRequestAllowed,
} from "../lib/selfserve-validation-target.mjs";
import { openSelfserveValidationSession } from "../selfserve-validation-smoke.mjs";

const workspace = `/workspaces/${target.workspaceId}`;
const today = `/en${workspace}/today`;
const actions = `/en${workspace}/actions`;
const focus = today + "?focus=1";
const queue = `/api${workspace}/focus`;

export function focusReadAllowed(url, method) {
  if (!selfserveReadRequestAllowed(url, method)) return false;
  const { pathname, search } = new URL(url);
  if (pathname.startsWith("/_next/static/")) return true;
  return [today, actions, focus, queue].includes(pathname + search)
    || (!search && pathname.startsWith(queue + "/") && /^[a-zA-Z0-9_-]{1,191}$/.test(pathname.slice(queue.length + 1)));
}

export async function checkFocusPage(page) {
  let pageError = false;
  page.on("pageerror", () => { pageError = true; });
  async function visit(path) {
    const url = target.origin + path;
    const response = await page.goto(url);
    requireValidation(response?.status() === 200 && page.url() === url, "VALIDATION_FOCUS_PAGE");
  }
  async function checkLink(selector, href) {
    const link = page.locator(selector);
    await link.waitFor();
    requireValidation(await link.getAttribute("href") === href, "VALIDATION_FOCUS_LINK");
  }

  await visit(today);
  await page.locator('[data-member-day="today"][data-ready="true"] [data-work-list]').waitFor();
  await checkLink("a[data-start-work]", today + "?start=1");
  const hasWork = await page.locator("[data-work-list] a[data-work]").count() > 0;
  if (hasWork) await checkLink("a[data-focus-link]", focus);
  await visit(actions);
  // Actions uses the default locale. Load the canonical path directly so even
  // a same-site redirect cannot take the authenticated browser out of scope.
  await checkLink("a[data-focus-link]", workspace + "/today?focus=1");
  await visit(focus);
  await page.locator("[data-task-focus] > fieldset:enabled h1").waitFor();
  requireValidation(!pageError && !await page.locator("[data-task-focus] [role=alert]").count(), "VALIDATION_FOCUS_RENDER");
  requireValidation(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "VALIDATION_FOCUS_WIDTH");
  if (!hasWork) {
    await checkLink("[data-task-focus] fieldset a", today + "?start=1");
    return "empty";
  }
  await page.locator("[data-task-focus] button[data-queue]:enabled").waitFor();
  if (!await page.locator("[data-focus-task]").count()) {
    await page.locator("[data-task-focus] fieldset button:enabled").waitFor();
    return "parked";
  }
  const buttons = page.locator('[data-focus-task] [data-queue-actions] button[aria-label]:not([aria-label=""]):enabled:visible');
  const moves = await buttons.evaluateAll(nodes => nodes.map(node => node.dataset.move));
  requireValidation(moves.length === 4 && moves[0] === "skip" && moves[1] === "REMIND"
    && moves[2] === "BACKLOG" && ["PRIORITY", "NORMAL"].includes(moves[3]), "VALIDATION_FOCUS_CONTROLS");
  return "ready";
}

async function checkViewport(browser, cookie, viewport) {
  const mobile = viewport.width < 500;
  const context = await browser.newContext({ locale: "en-US", serviceWorkers: "block", viewport,
    isMobile: mobile, hasTouch: mobile });
  try {
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", async route => {
      const request = route.request();
      if (!focusReadAllowed(request.url(), request.method())) return route.abort("blockedbyclient");
      // route.continue() follows redirects without re-running the allowlist.
      const response = await route.fetch({ maxRedirects: 0 }).catch(() => null);
      if (!response || (response.status() >= 300 && response.status() < 400)) return route.abort();
      return route.fulfill({ response });
    });
    const name = "__Host-corgtex_session";
    requireValidation(cookie.startsWith(name + "=") && cookie.length > name.length + 1, "VALIDATION_FOCUS_COOKIE");
    await context.addCookies([{ name, value: cookie.slice(name.length + 1), url: target.origin,
      httpOnly: true, secure: true, sameSite: "Lax" }]);
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.setDefaultNavigationTimeout(90_000);
    return await checkFocusPage(page);
  } finally { await context.close(); }
}

async function browse(cookie) {
  const browser = await chromium.launch();
  try {
    const desktop = await checkViewport(browser, cookie, { width: 1366, height: 912 });
    const mobile = await checkViewport(browser, cookie, { width: 390, height: 844 });
    return `desktop ${desktop}, mobile ${mobile}`;
  } finally { await browser.close(); }
}

export async function verifyFocus(env, { fetchImpl = fetch, visit = browse } = {}) {
  const expectedSha = fullReleaseSha(env.SELFSERVE_VALIDATION_EXPECTED_SHA);
  // A retained attempt has a newer verifier. Only the protected caller can
  // supply this workflow_call input, bound to the single reviewed live pair.
  const validSource = env.SELFSERVE_RECONCILE_PLAN
    ? env.GITHUB_WORKFLOW_REF === "Corgtexdotcom/corgtex/.github/workflows/guided-release.yml@refs/heads/main"
      && env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_REF_PROTECTED === "true"
      && env.GITHUB_RUN_ATTEMPT === "1" && isReleaseOwner(env.GITHUB_ACTOR)
      && /^[0-9a-f]{64}$/.test(env.SELFSERVE_RECONCILE_PLAN)
      && expectedSha === retained.sha && env.SELFSERVE_RECONCILE_WEB_DIGEST === retained.web
    : expectedSha === env.GITHUB_SHA;
  requireValidation(validSource, "VALIDATION_FOCUS_DISPATCH_SHA");
  const session = await openSelfserveValidationSession({
    origin: env.SELFSERVE_VALIDATION_ORIGIN || target.origin, expectedSha, fetchImpl,
    email: env.SELFSERVE_VALIDATION_EMAIL, password: env.SELFSERVE_VALIDATION_PASSWORD,
  });
  try {
    return await visit(session.cookie);
  } finally {
    await session.close();
    const denied = await fetchImpl(target.origin + queue, { headers: { cookie: session.cookie },
      cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(30_000) });
    await denied.body?.cancel();
    requireValidation(denied.status === 401, "VALIDATION_FOCUS_LOGOUT_DENIAL");
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  verifyFocus(process.env).then(state => console.log(`Signed-in Today, Actions, Focus (${state}) and logout passed.`))
    .catch(error => {
      console.error(/^VALIDATION_[A-Z_]+$/.test(error.message) ? error.message : "VALIDATION_FOCUS_FAILED");
      process.exitCode = 1;
    });
}
