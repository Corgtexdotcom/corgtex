import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runWithMcpOrigin, runWithSupportOrigin, type HumanActor, type AppActor } from "@corgtex/shared";
import { canOpenWorld, completeWorldAction, readWorldDirectory, worldEnabledForWorkspace } from "./world-directory";

const actor: HumanActor = { kind: "user", user: { id: "viewer", email: "owner@example.test", displayName: "Ari" } };
const revision = { actionId: "work", expectedVersion: 1, expectedUpdatedAt: "2031-01-01T00:00:00.000Z" };
const workspaceId = "team";

beforeEach(() => { vi.stubEnv("CORGTEX_WORLD", "1"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("world session boundary", () => {
  async function rejected(viewer: AppActor, status = 403) {
    await expect(readWorldDirectory(viewer, workspaceId)).rejects.toMatchObject({ status });
    await expect(completeWorldAction(viewer, workspaceId, revision)).rejects.toMatchObject({ status });
  }

  it("fails closed when the world rollout is off", async () => {
    for (const value of [undefined, "0", "workspace:", "workspace:team2", "workspace:*", "workspace:team,other"]) {
      vi.stubEnv("CORGTEX_WORLD", value);
      expect(await canOpenWorld(actor, workspaceId)).toBe(false);
      await rejected(actor, 404);
    }
    expect(worldEnabledForWorkspace("")).toBe(false);
  });

  it("excludes support, operator and agent identities even if they know every object ID", async () => {
    await rejected({ ...actor, user: { ...actor.user, isSupportAccount: true } });
    await rejected({ ...actor, user: { ...actor.user, globalRole: "OPERATOR" } });
    await rejected({ kind: "agent", authProvider: "credential", label: "Operator", workspaceIds: [workspaceId] });
    await runWithSupportOrigin({ workspaceId, version: 1, userId: actor.user.id }, () => rejected(actor));
    await runWithMcpOrigin({ workspaceId, kind: "oauth", id: "token" }, () => rejected(actor));
  });

  it("refuses malformed revision claims before opening a write transaction", async () => {
    for (const bad of [{ actionId: "  " }, { expectedVersion: 0 }, { expectedVersion: 1.5 }]) {
      await expect(completeWorldAction(actor, workspaceId, { ...revision, ...bad })).rejects.toMatchObject({ status: 400 });
    }
  });
});
