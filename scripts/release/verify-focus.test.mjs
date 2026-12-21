import { describe, expect, it, vi } from "vitest";
import { SELFSERVE_VALIDATION_TARGET as target } from "../lib/selfserve-validation-target.mjs";
import { openSelfserveValidationSession } from "../selfserve-validation-smoke.mjs";
import { retained } from "./retained-selfserve.mjs";
import { checkFocusPage, focusReadAllowed, verifyFocus } from "./verify-focus.mjs";

vi.mock("../selfserve-validation-smoke.mjs", () => ({ openSelfserveValidationSession: vi.fn() }));

const workspace = `/workspaces/${target.workspaceId}`;
const today = `/en${workspace}/today`;
const actions = `/en${workspace}/actions`;
const queue = `/api${workspace}/focus`;
const sha = "a".repeat(40);
const env = { GITHUB_SHA: sha, SELFSERVE_VALIDATION_EXPECTED_SHA: sha,
  SELFSERVE_VALIDATION_EMAIL: "test@example.invalid", SELFSERVE_VALIDATION_PASSWORD: "synthetic" };
const cookie = "__Host-corgtex_session=synthetic";

describe("closed Focus release probe", () => {
  it("allows only named pages, static assets and queue reads on the internal target", () => {
    for (const path of [today, actions, today + "?focus=1", queue, queue + "/task_1", "/_next/static/chunks/main.js"]) {
      expect(focusReadAllowed(target.origin + path, "GET")).toBe(true);
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        expect(focusReadAllowed(target.origin + path, method)).toBe(false);
      }
    }
    for (const path of ["/api/session", "/api/auth/logout", "/api/workspaces/other/focus", "/_next/static/%2e%2e/login",
      queue + "/task/suggest", queue + "/a%2Fb", queue + "?workspace=other", today + "?start=1"]) {
      expect(focusReadAllowed(target.origin + path, "GET")).toBe(false);
    }
    expect(focusReadAllowed("https://example.invalid" + today, "GET")).toBe(false);
  });

  it("requires the dispatched SHA before opening a session", async () => {
    await expect(verifyFocus({ ...env, GITHUB_SHA: "b".repeat(40) })).rejects.toThrow("DISPATCH_SHA");
    expect(openSelfserveValidationSession).not.toHaveBeenCalled();
  });

  it("accepts only the retained image under a fresh guided plan when the verifier is newer", async () => {
    const settings = { ...env, GITHUB_WORKFLOW_REF: "Corgtexdotcom/corgtex/.github/workflows/guided-release.yml@refs/heads/main",
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF_PROTECTED: "true", GITHUB_RUN_ATTEMPT: "1", GITHUB_ACTOR: "Corgtex-builder",
      SELFSERVE_VALIDATION_EXPECTED_SHA: retained.sha, SELFSERVE_RECONCILE_PLAN: "a".repeat(64),
      SELFSERVE_RECONCILE_WEB_DIGEST: retained.web };
    for (const override of [{ GITHUB_WORKFLOW_REF: "other" }, { GITHUB_RUN_ATTEMPT: "2" }, { GITHUB_ACTOR: "github-actions[bot]" },
      { SELFSERVE_RECONCILE_PLAN: "" }, { SELFSERVE_RECONCILE_WEB_DIGEST: retained.baselineWeb },
      { SELFSERVE_VALIDATION_EXPECTED_SHA: retained.baseline }, { SELFSERVE_VALIDATION_EXPECTED_SHA: env.GITHUB_SHA }]) {
      await expect(verifyFocus({ ...settings, ...override })).rejects.toThrow("DISPATCH_SHA");
    }
    expect(openSelfserveValidationSession).not.toHaveBeenCalled();
    const close = vi.fn();
    openSelfserveValidationSession.mockResolvedValueOnce({ cookie, close });
    await verifyFocus(settings, { visit: async () => "ready", fetchImpl: async () => new Response(null, { status: 401 }) });
    expect(openSelfserveValidationSession).toHaveBeenCalledWith(expect.objectContaining({ expectedSha: retained.sha }));
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([false, true])("logs out and rechecks the revoked cookie even after a browser failure (%s)", async fail => {
    const close = vi.fn();
    openSelfserveValidationSession.mockResolvedValueOnce({ cookie, close });
    const visit = vi.fn(async () => { if (fail) throw new Error("browser failure"); return "empty"; });
    const fetchImpl = vi.fn(async () => new Response(null, { status: 401 }));
    const result = verifyFocus(env, { visit, fetchImpl });
    if (fail) await expect(result).rejects.toThrow("browser failure");
    else await expect(result).resolves.toBe("empty");
    expect(openSelfserveValidationSession).toHaveBeenCalledWith({ origin: target.origin, expectedSha: sha,
      email: env.SELFSERVE_VALIDATION_EMAIL, password: env.SELFSERVE_VALIDATION_PASSWORD, fetchImpl });
    expect(visit).toHaveBeenCalledWith(cookie);
    expect(close).toHaveBeenCalledAfter(visit);
    expect(fetchImpl).toHaveBeenCalledAfter(close);
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(target.origin + queue, expect.objectContaining({
      headers: { cookie }, redirect: "manual", cache: "no-store",
    }));
  });

  it.each([200, 302, 403, 500])("fails closed if the signed-out queue responds with %d", async status => {
    openSelfserveValidationSession.mockResolvedValueOnce({ cookie, close: vi.fn() });
    await expect(verifyFocus(env, { visit: async () => "ready", fetchImpl: async () => new Response(null, { status }) }))
      .rejects.toThrow("LOGOUT_DENIAL");
  });
});

function pageFixture(state, moves = ["skip", "REMIND", "BACKLOG", "PRIORITY"]) {
  const visits = [];
  return {
    visits,
    on: vi.fn(),
    goto: async url => { visits.push(url); return { status: () => 200 }; },
    url: () => visits.at(-1),
    evaluate: async () => true,
    locator: selector => ({
      waitFor: vi.fn(),
      count: async () => Number(selector.includes("data-work-list") ? state !== "empty"
        : selector === "[data-focus-task]" && state === "ready"),
      getAttribute: async () => selector.includes("data-focus-link")
        ? (visits.at(-1).endsWith("/actions") ? workspace + "/today" : today) + "?focus=1" : today + "?start=1",
      evaluateAll: async callback => callback(moves.map(move => ({ dataset: { move } }))),
    }),
  };
}

describe("signed-in Focus states", () => {
  it.each(["empty", "parked", "ready"])("recognizes %s without clicking a control", async state => {
    const page = pageFixture(state);
    await expect(checkFocusPage(page)).resolves.toBe(state);
    expect(page.visits).toEqual([today, actions, today + "?focus=1"].map(path => target.origin + path));
  });

  it("requires all four toolbar controls including the priority toggle", async () => {
    await expect(checkFocusPage(pageFixture("ready", ["skip", "REMIND", "BACKLOG"]))).rejects.toThrow("CONTROLS");
    await expect(checkFocusPage(pageFixture("ready", ["skip", "REMIND", "BACKLOG", "NORMAL"]))).resolves.toBe("ready");
  });
});
