import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@corgtex/domain";
import { POST } from "./route";

const { origin, session, membership, search, telemetry } = vi.hoisted(() => ({
  origin: "https://community.example.test",
  session: vi.fn(), membership: vi.fn(), search: vi.fn(), telemetry: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ resolveRequestActor: session }));
vi.mock("@corgtex/shared", () => ({
  env: { APP_URL: origin }, isDatabaseUnavailableError: () => false,
}));
vi.mock("@corgtex/shared/telemetry-node", () => ({ captureErrorTelemetry: telemetry }));
vi.mock("@corgtex/domain", () => ({
  requireWorkspaceMembership: membership, searchPractices: search,
  AppError: class AppError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) { super(message); }
  },
}));

const actor = { kind: "user", user: { id: "viewer" } };
const workspaceId = "studio";
const query = "Recogida del sábado 北京";
const body = JSON.stringify({ query, page: 2 });
const result = {
  query, page: 2, now: "2027-01-05T11:00:00.000Z", total: 13, activeTotal: 1, hasMore: false,
  items: [{ caseId: "pickup", title: "Saturday collection", phase: "EXPIRED", applies: "FALLBACK" }],
};

async function request(raw: string | null = body, headers: Record<string, string> = {}) {
  const req = new NextRequest(origin + "/api/workspaces/studio/practices/search", {
    method: "POST", headers: { origin, "content-type": "application/json; charset=utf-8", ...headers }, body: raw,
  });
  const response = await POST(req, { params: Promise.resolve({ workspaceId }) });
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return response;
}

beforeEach(() => {
  vi.stubEnv("CORGTEX_PRACTICES", "1");
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  session.mockResolvedValue(actor);
  membership.mockResolvedValue({ id: "member" });
  search.mockResolvedValue(result);
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

describe("workspace practice search", () => {
  it("passes only the session actor, route workspace and validated search to the domain", async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(membership).toHaveBeenCalledWith({ actor, workspaceId });
    expect(search).toHaveBeenCalledExactlyOnceWith(actor, workspaceId, { query, page: 2 });
    expect(telemetry).not.toHaveBeenCalled();
  });

  it("accepts empty browsing and the maximum query and page boundaries", async () => {
    for (const input of [{ query: "", page: 1 }, { query: "é".repeat(160), page: 99_999_999 }]) {
      expect((await request(JSON.stringify(input))).status).toBe(200);
      expect(search).toHaveBeenLastCalledWith(actor, workspaceId, input);
    }
  });

  it("rejects missing sessions and checks fresh membership on the next request", async () => {
    session.mockRejectedValueOnce(new AppError(401, "UNAUTHENTICATED", "Session expired."));
    expect((await request()).status).toBe(401);
    expect(membership).not.toHaveBeenCalled();
    membership.mockRejectedValueOnce(new AppError(403, "FORBIDDEN", "Membership required."));
    expect((await request()).status).toBe(403);
    expect(search).not.toHaveBeenCalled();
  });

  it.each(["CORGTEX_PRACTICES", "CORGTEX_MEMBER_HOME"])("requires %s to be explicitly enabled", async flag => {
    for (const disabled of [undefined, "0"]) {
      vi.stubEnv(flag, disabled);
      expect((await request()).status).toBe(404);
    }
    expect(search).not.toHaveBeenCalled();
  });

  it("rejects a foreign origin, a cross-site browser request and a non-JSON body before reading records", async () => {
    expect((await request(body, { origin: "https://different.example.test" })).status).toBe(403);
    expect((await request(body, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await request(body, { "content-type": "text/plain" })).status).toBe(400);
    expect(search).not.toHaveBeenCalled();
  });

  it("rejects malformed or oversized input, identity overrides and non-integer pages", async () => {
    const invalid = [
      { page: 1 }, { query }, { query: 1, page: 1 }, { query: "x".repeat(161), page: 1 },
      { query, page: 1, memberId: "admin" }, { query, page: 1, workspaceId: "other" },
      ...[0, -1, 1.5, "2", 100_000_000].map(page => ({ query, page })),
    ];
    // Otherwise valid JSON just over the byte limit due to its multibyte text.
    const padded = body.padStart(2048, " ");
    for (const raw of [null, "{", padded, ...invalid.map(value => JSON.stringify(value))]) {
      const response = await request(raw);
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain(query);
    }
    expect(search).not.toHaveBeenCalled();
    expect(JSON.stringify(telemetry.mock.calls)).not.toContain(query);
  });

  it.each([[403, "FORBIDDEN"], [503, "SERVICE_UNAVAILABLE"]] as const)(
    "returns a %i failure instead of an empty or previously visible result", async (status, code) => {
      expect((await request()).status).toBe(200);
      search.mockRejectedValueOnce(new AppError(status, code, "Cannot verify access."));
      const response = await request();
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error: { code, message: "Cannot verify access." } });
      expect(search).toHaveBeenCalledTimes(2);
    },
  );
});
