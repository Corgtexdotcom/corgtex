import { beforeEach, describe, expect, it, vi } from "vitest";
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

  function request() {
    return new NextRequest("http://localhost/api/auth/demo-login", { method: "POST" });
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

  it("issues a session when the limiter allows the request", async () => {
    checkRateLimit.mockResolvedValue({ allowed: true });
    issueDemoSession.mockResolvedValue({ workspaceId: "demo" });

    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ redirectPath: "/en/workspaces/demo" });
  });
});
