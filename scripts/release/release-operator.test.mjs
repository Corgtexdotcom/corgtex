import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { expect, it, vi } from "vitest";
import { isReleaseOperator, isWorkflowOperator } from "./release-operator.mjs";

const admin = { login: "release-admin", id: 71 };

it("checks the current repository permission and immutable GitHub actor ID", async () => {
  const read = vi.fn(async () => ({ permission: "admin", user: admin }));
  expect(await isWorkflowOperator({ GITHUB_ACTOR: admin.login, GITHUB_ACTOR_ID: "71" }, read)).toBe(true);
  expect(read).toHaveBeenCalledWith("collaborators/release-admin/permission");
  for (const data of [null, {}, { permission: "admin" }, { role_name: "admin", user: admin, permission: "maintain" },
    { permission: "admin", user: { ...admin, id: 88 } }, { permission: "admin", user: { ...admin, login: "someone" } }]) {
    expect(await isReleaseOperator(admin, () => data)).toBe(false);
  }
  await expect(isReleaseOperator(admin, async () => { throw Error("unavailable"); })).rejects.toThrow("unavailable");
});

it("accepts GitHub enterprise managed usernames after the same admin lookup", async () => {
  const user = { login: "release_ent", id: 83 };
  const read = vi.fn(() => ({ permission: "admin", user }));
  expect(await isReleaseOperator(user, read)).toBe(true);
  expect(read).toHaveBeenCalledWith("collaborators/release_ent/permission");
});

it("requires valid actor metadata before requesting a permission and preserves named operators", async () => {
  const read = vi.fn();
  for (const actor of [undefined, {}, { login: admin.login }, { ...admin, id: 0 }, { ...admin, login: "../invalid" }]) {
    expect(await isReleaseOperator(actor, read)).toBe(false);
  }
  for (const login of ["puncar-dev", "beepto-codex", "Corgtex-builder"]) {
    expect(await isReleaseOperator({ login }, read)).toBe(true);
  }
  expect(read).not.toHaveBeenCalled();
});

it("checks protected main and the operator before dedicated publishing or any readiness credentials", () => {
  const jobs = name => parse(readFileSync(".github/workflows/" + name + ".yml", "utf8")).jobs;
  const hosting = jobs("hosting-images");
  expect(hosting.publish.needs).toBe("operator");
  expect(hosting.publish.if).toContain("!inputs.dedicated || needs.operator.result == 'success'");
  expect(hosting.operator.permissions).toEqual({ contents: "read" });
  for (const job of [hosting.operator, jobs("release-readiness").source]) {
    expect(job.environment).toBeUndefined();
    for (const condition of ["github.ref_protected", "github.ref == 'refs/heads/main'", "github.run_attempt == '1'"]) {
      expect(job.if).toContain(condition);
    }
    expect(job.steps.at(-1)).toMatchObject({ run: "node scripts/release/release-operator.mjs",
      env: { GITHUB_TOKEN: "${{ github.token }}" } });
  }
});
