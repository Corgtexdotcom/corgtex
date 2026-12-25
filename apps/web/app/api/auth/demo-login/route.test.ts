import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { checkRateLimit, issueDemoSession } = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  issueDemoSession: vi.fn(),
}));

vi.mock("@corgtex/shared", async (importOriginal) => ({
  ...await importOriginal<typeof import("@corgtex/shared")>(),
  checkRateLimit,
}));

vi.mock("@/lib/demo-session", () => ({
  issueDemoSession,
  demoWorkspacePath: () => "/en/workspaces/demo",
  setDemoSessionCookie: vi.fn(),
}));

import { POST } from "./route";

describe("demo login rate limiting", () => {
  beforeEach(() => {
    checkRateLimit.mockReset();
    issueDemoSession.mockReset();
  });

  afterEach(() => vi.unstubAllEnvs());

  function request(headers?: HeadersInit) {
    return new NextRequest("http://localhost/api/auth/demo-login", { method: "POST", headers });
  }

  it.each([{ unavailable: true, status: 503 }, { unavailable: false, status: 429 }])(
    "blocks session creation with status $status",
    async ({ unavailable, status }) => {
      checkRateLimit.mockResolvedValue({
        allowed: false,
        remaining: 0,
        limit: 20,
        resetAtMs: Date.now() + 60_000,
        ...(unavailable && { backendUnavailable: true }),
      });

      const response = await POST(request());
      expect(response.status).toBe(status);
      expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
      expect(issueDemoSession).not.toHaveBeenCalled();
    },
  );

  it.each([
    { forwarded: "198.51.100.4, 203.0.113.9", peer: "203.0.113.9" },
    { forwarded: "203.0.113.9", peer: "203.0.113.9" },
    { forwarded: "198.51.100.4, 2001:db8::1", peer: "2001:db8::1" },
    { forwarded: "203.0.113.9, invalid", peer: "unknown" },
    { forwarded: "203.0.113.9,", peer: "unknown" },
    { forwarded: undefined, peer: "unknown" },
  ])("uses only Azure's validated peer from $forwarded", async ({ forwarded, peer }) => {
    vi.stubEnv("CONTAINER_APP_NAME", "ca-corgtex-ss-prod-web");
    checkRateLimit.mockResolvedValue({ allowed: false, resetAtMs: Date.now() + 60_000 });
    const headers = new Headers({ "x-real-ip": "198.51.100.8" });
    if (forwarded !== undefined) headers.set("x-forwarded-for", forwarded);
    const response = await POST(request(headers));
    expect(checkRateLimit).toHaveBeenCalledWith(`ip:${peer}:auth`, expect.anything());
    expect(response.status).toBe(429);
    expect(issueDemoSession).not.toHaveBeenCalled();
  });

  it("preserves the existing address convention outside shared Azure Selfserve", async () => {
    vi.stubEnv("CONTAINER_APP_NAME", "");
    checkRateLimit.mockResolvedValue({ allowed: false, resetAtMs: Date.now() + 60_000 });
    await POST(request({ "x-forwarded-for": "198.51.100.4, 203.0.113.9" }));
    expect(checkRateLimit).toHaveBeenCalledWith("ip:198.51.100.4:auth", expect.anything());
  });

  it("issues a session when the limiter allows the request", async () => {
    checkRateLimit.mockResolvedValue({ allowed: true });
    issueDemoSession.mockResolvedValue({ workspaceId: "demo" });

    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ redirectPath: "/en/workspaces/demo" });
  });
});
