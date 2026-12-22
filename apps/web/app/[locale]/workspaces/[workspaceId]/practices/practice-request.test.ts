import { afterEach, describe, expect, it, vi } from "vitest";
import type { PracticeCommand } from "@corgtex/domain";
import { canSubmit, sendPractice } from "./practice-request";

const claim: PracticeCommand = { caseId: "shift", expectedVersion: 1, requestId: "attempt", step: { kind: "CLAIM" } };

afterEach(() => vi.unstubAllGlobals());

describe("practice replies", () => {
  it("keeps competing actions locked during a claim and only lets the same action retry after a lost receipt", () => {
    for (const kind of ["CLAIM", "PASS", "STOP"] as const) {
      expect(canSubmit({ kind: "CLAIM" }, kind)).toBe(false);
      expect(canSubmit({ kind: "CLAIM", error: "UNKNOWN" }, kind)).toBe(kind === "CLAIM");
      expect(canSubmit({ kind: "CLAIM", error: "VERSION_CONFLICT" }, kind)).toBe(false);
    }
    expect(canSubmit({ kind: "QUOTE", error: "OUT_OF_SCOPE" }, "QUOTE")).toBe(true);
    expect(canSubmit({ kind: "OPEN", error: "INVALID_INPUT" }, "OPEN")).toBe(true);
  });

  it("distinguishes a withdrawn membership from a rejected step or a changed shift", async () => {
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    for (const status of [401, 403, 404]) {
      request.mockResolvedValueOnce(new Response(null, { status }));
      expect(await sendPractice("studio", claim)).toBe("DENIED");
    }
    for (const [status, code, expected] of [
      [403, "NOT_A_MEMBER", "DENIED"],
      [403, "FORBIDDEN", "FORBIDDEN"],
      [409, "VERSION_CONFLICT", "VERSION_CONFLICT"],
      [409, "IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT"],
      [503, "INVALID_STATE", "UNKNOWN"],
    ] as const) {
      request.mockResolvedValueOnce(Response.json({ error: { code } }, { status }));
      expect(await sendPractice("studio", claim)).toBe(expected);
    }
  });

  it("requires an exact receipt and never follows a sign-in redirect with the command", async () => {
    const request = vi.fn()
      .mockRejectedValueOnce(new Error("interrupted"))
      .mockResolvedValueOnce({ type: "opaqueredirect" })
      .mockResolvedValueOnce(Response.json({ caseId: "other", version: 2 }))
      .mockResolvedValueOnce(Response.json({ caseId: "shift", version: 1 }))
      .mockResolvedValueOnce(Response.json({ caseId: "shift", version: 2 }));
    vi.stubGlobal("fetch", request);
    for (const expected of ["UNKNOWN", "DENIED", "UNKNOWN", "UNKNOWN", "SAVED"]) {
      expect(await sendPractice("studio", claim)).toBe(expected);
    }
    expect(request).toHaveBeenCalledWith("/api/workspaces/studio/practices", expect.objectContaining({
      method: "POST", redirect: "manual", body: JSON.stringify(claim),
    }));
  });
});
