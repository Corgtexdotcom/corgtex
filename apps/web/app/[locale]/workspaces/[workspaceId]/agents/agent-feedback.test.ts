import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@corgtex/domain";
import { submitAgentFeedbackAction } from "./actions";

const { submit, revalidate } = vi.hoisted(() => ({ submit: vi.fn(), revalidate: vi.fn() }));
vi.mock("@corgtex/domain", async () => ({
  AppError: (await import("../../../../../../../packages/domain/src/errors")).AppError,
  submitAgentFeedback: submit,
}));
vi.mock("@/lib/auth", () => ({ requirePageActor: () => ({ id: "author" }) }));
vi.mock("@/lib/demo-guard", () => ({ enforceDemoGuard: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
vi.mock("./model-override-options", () => ({ assertAgentModelOverrideAllowed: vi.fn() }));

describe("agent inbox replies", () => {
  const params = { workspaceId: "studio", agentRunId: "draft", stepId: "review", feedback: "Try one week." };
  function reply() {
    const data = new FormData();
    for (const [key, value] of Object.entries(params)) data.set(key, value);
    return submitAgentFeedbackAction(null, data);
  }
  beforeEach(() => vi.resetAllMocks());

  it("sends one reply to the selected review and refreshes the inbox", async () => {
    expect(await reply()).toBe("sent");
    expect(submit).toHaveBeenCalledWith({ id: "author" }, params);
    expect(revalidate).toHaveBeenCalledWith("/workspaces/studio/agents");
  });

  it.each([[409, "INVALID_STATE"], [409, "UNKNOWN_LINEAGE"], [404, "NOT_FOUND"]] as const)(
    "rereads changed or missing reviews without resubmitting (%s, %s)", async (status, code) => {
      submit.mockRejectedValueOnce(new AppError(status, code, "private review detail"));
      expect(await reply()).toBe("changed");
      expect(submit).toHaveBeenCalledTimes(1);
      expect(revalidate).toHaveBeenCalledOnce();
    },
  );

  it("withdraws the review list after access loss and leaves unexpected failures visible", async () => {
    submit.mockRejectedValueOnce(new AppError(403, "FORBIDDEN", "private review detail"));
    expect(await reply()).toBe("denied");
    expect(revalidate).not.toHaveBeenCalled();
    const incident = new Error("storage unavailable");
    submit.mockRejectedValueOnce(incident);
    await expect(reply()).rejects.toBe(incident);
  });
});
