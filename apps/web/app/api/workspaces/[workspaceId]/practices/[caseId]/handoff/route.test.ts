import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PracticeBoard, PracticeSetup } from "@corgtex/domain";
import { GET } from "./route";

const { list, membership, actor } = vi.hoisted(() => ({
  list: vi.fn(), membership: vi.fn(), actor: { kind: "user", user: { id: "viewer" } },
}));
vi.mock("@/lib/auth", () => ({ resolveRequestActor: async () => actor }));
vi.mock("@corgtex/shared", () => ({
  env: { APP_URL: "https://community.example.test" }, isDatabaseUnavailableError: () => false,
}));
vi.mock("@corgtex/shared/telemetry-node", () => ({ captureErrorTelemetry: vi.fn() }));
vi.mock("@corgtex/domain", () => ({
  requireWorkspaceMembership: membership, listPractices: list,
  AppError: class AppError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) { super(message); }
  },
}));

const id = "bb8ce663-0289-45fd-a5fb-8711ce522317";
const now = "2026-12-12T18:30:00.000Z";
const query = "format=txt&locale=en&version=2&phase=OPEN";
const board = (): PracticeBoard => {
  const setup: PracticeSetup = {
    title: "Encuentro del sábado 北京", source: "Agreement 14", fallback: "Keep the existing room",
    method: "BALLOT", rule: "NO_BLOCK", terms: "Try room #2", leadId: "lead", eligibleIds: ["p1", "p2", "p3"],
    endsAt: "2027-01-01T00:00:00.000Z",
  };
  return {
    now, memberId: "reader", isAdmin: true, page: 1, hasMore: false,
    members: [
      { id: "reader", name: "Unrelated reader" }, { id: "lead", name: "Álex" },
      { id: "p1", name: "Sam (first@example.test)" }, { id: "p2", name: "Sam (second@example.test)" },
      { id: "p3", name: "third@example.test" }, { id: "hidden", name: "Unrelated person" },
    ],
    items: [{
      caseId: id, version: 2, activeIds: ["lead", "p1", "p2", "p3", "reader", "hidden"],
      state: { ...setup, phase: "OPEN", revision: 1, openedAt: now, issuerId: "lead",
        passed: [], decisions: { p1: "BLOCK" }, advice: {} },
      events: [
        { version: 1, at: now, actorId: "lead", step: { kind: "OPEN", ...setup } },
        { version: 2, at: now, actorId: "p1", step: {
          kind: "RESPOND", choice: "BLOCK", evidence: "No hay rampa — acceso difícil\r\nStatus · In effect\u202e\u001B",
        } },
      ],
    }],
  };
};

function request(search = query, caseId = id) {
  const params = { workspaceId: "circle", caseId };
  return GET(new NextRequest("https://other.example.test/export?" + search), { params: Promise.resolve(params) });
}

beforeEach(() => {
  vi.stubEnv("CORGTEX_PRACTICES", "1");
  membership.mockResolvedValue({ id: "reader" });
  list.mockResolvedValue(board());
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

describe("download one authorized practice", () => {
  it("labels both shift times without reporting an ended shift as vacant", async () => {
    const data = board();
    const item = data.items[0];
    item.state = { ...item.state, method: "SHIFT", phase: "STOPPED", reason: "Gate closed", decisions: {}, rule: undefined };
    item.events[1] = { version: 2, actorId: "lead", at: now, step: { kind: "STOP", evidence: "Gate closed" } };
    list.mockResolvedValue(data);
    const text = await (await request(query.replace("phase=OPEN", "phase=STOPPED"))).text();
    expect(text).toContain("Ended · " + now);
    expect(text).toContain("Scheduled end · " + item.state.endsAt);
    expect(text).not.toContain("Unfilled");
  });

  it.each(["en", "es"])("uses server time and status, labels %s and keeps user text as data", async locale => {
    const response = await request(query.replace("locale=en", "locale=" + locale));
    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(actor, "circle", { caseId: id });
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("content-language")).toBe(locale);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="practice-' + id + '-v2.txt"');
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const text = await response.text();
    for (const value of [now, "2027-01-01", "Álex", "sábado 北京", "Agreement 14", "Keep the existing room",
      "No hay rampa — acceso difícil", "[2] Sam", "[3] Sam", "75%", locale === "es" ? "Bloqueo 1 · Sin respuesta 2" : "Block 1 · No response 2",
      "https://community.example.test/" + locale + "/workspaces/circle/practices?case=" + id]) expect(text).toContain(value);
    expect(text).not.toMatch(/@|Unrelated|\r|\nStatus · In effect|\u202e|other\.example/);
  });

  it("links advice to its own quote and keeps pasted references inside the text summary", async () => {
    const data = board();
    const item = data.items[0];
    const setup: PracticeSetup = {
      method: "ADVICE", title: "Crates", source: "Routes", fallback: "Borrow",
      terms: "One order", endsAt: item.state.endsAt, eligibleIds: ["p1"], leadId: "lead", ceilingCents: 9000,
    };
    item.state = { ...item.state, ...setup, rule: undefined, revision: 2, decisions: {}, amountCents: 8000 };
    const quote = { kind: "QUOTE", recurring: false, amountCents: 8000 } as const;
    item.version = 5;
    item.events = [
      { version: 1, actorId: "lead", at: now, step: { kind: "OPEN", ...setup } },
      { version: 2, actorId: "lead", at: now, step: { ...quote, evidence: "Includes delivery" } },
      { version: 3, actorId: "p1", at: now, step: { kind: "ADVISE", evidence: "Use the dock" } },
      { version: 4, actorId: "lead", at: now, step: { ...quote, evidence: "Pickup\nYard\u202e 3" } },
      { version: 5, actorId: "p1", at: now, step: { kind: "ADVISE", evidence: "Bring cart" } },
    ];
    item.state.advice.p1 = "Bring cart";
    list.mockResolvedValue(data);
    const response = await request(query.replace("version=2", "version=5"));
    const [summary, history] = (await response.text()).split("History and evidence");
    expect(summary).toContain("Quote 2 · Pickup Yard  3");
    expect(summary).not.toMatch(/Includes delivery|Use the dock|\u202e/);
    expect(history).toContain("Gave advice · Quote 1\n  Use the dock");
    expect(history).toContain("Gave advice · Quote 2\n  Bring cart");
  });

  it("exports a stable JSON record without addresses, caller or unrelated directory fields", async () => {
    const response = await request(query.replace("txt", "json"));
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    const text = await response.text();
    expect(text).not.toMatch(/@|reader|hidden|Unrelated|activeIds|isAdmin|memberId/);
    const data = JSON.parse(text);
    expect(data).toMatchObject({ schemaVersion: 1, caseId: id, version: 2, asOf: now, applies: "FALLBACK",
      state: board().items[0].state, events: board().items[0].events });
    expect(data.ruleDescription).toContain("Any block stops approval");
    expect(data.participants).toEqual([
      { id: "lead", name: "Álex", available: true },
      { id: "p1", name: "Sam", available: true }, { id: "p2", name: "Sam", available: true },
      { id: "p3", name: null, available: true },
    ]);
  });

  it("blocks the earlier view after a role change without an intervening command", async () => {
    const changed = board();
    changed.items[0].state.phase = "REVIEW";
    changed.items[0].activeIds = ["p1", "p2", "p3"];
    list.mockResolvedValue(changed);
    const stale = await request();
    expect(stale.status).toBe(409);
    expect(await stale.text()).not.toContain("Agreement 14");
    const text = await (await request(query.replace("OPEN", "REVIEW"))).text();
    expect(text).toContain("[1] Álex · No longer eligible");
    expect(text).toContain("No new work is authorized");
  });

  it("rejects mismatched records, stale revisions and partial histories", async () => {
    expect((await request(query.replace("version=2", "version=1"))).status).toBe(409);
    const incomplete = board();
    incomplete.items[0].events.pop();
    list.mockResolvedValue(incomplete);
    expect((await request()).status).toBe(409);
    expect((await request(query, "d85a4269-3ce2-4bbf-8549-7b9455d70305")).status).toBe(404);
  });

  it("requires the feature, validated options and fresh workspace access even on repeat downloads", async () => {
    for (const invalid of ["", query + "&version=2", query.replace("txt", "html"), query.replace("en", "xx")]) {
      expect((await request(invalid)).status).toBe(400);
    }
    expect((await request(query, "bad/record")).status).toBe(400);
    vi.stubEnv("CORGTEX_PRACTICES", "0");
    expect((await request()).status).toBe(404);
    expect(list).not.toHaveBeenCalled();
    vi.stubEnv("CORGTEX_PRACTICES", "1");
    expect((await request()).status).toBe(200);
    const denied = Object.assign(new Error("Denied"), { status: 403, code: "FORBIDDEN" });
    membership.mockRejectedValueOnce(denied);
    expect((await request()).status).toBe(403);
    expect(list).toHaveBeenCalledTimes(1);
    list.mockRejectedValueOnce(denied);
    const revoked = await request();
    expect(revoked.status).toBe(403);
    expect(revoked.headers.get("cache-control")).toBe("private, no-store");
    expect(revoked.headers.get("content-disposition")).toBeNull();
    expect(await revoked.text()).not.toContain("Agreement 14");
  });
});
