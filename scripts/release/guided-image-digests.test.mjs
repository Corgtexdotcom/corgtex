import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { resolveGuidedImages } from "./guided-image-digests.mjs";
import { proofInputs, runProof } from "./image-startup-proof.mjs";

const shas = { GITHUB_SHA: "1".repeat(40), RECOVERY_SHA: "2".repeat(40), BASELINE_SHA: "3".repeat(40) };
const digest = (letter) => `sha256:${letter.repeat(64)}`;
const present = { status: 0, stdout: JSON.stringify({ digest: digest("a"), manifests: [{ digest: digest("b") }] }) };
const absent = { status: 1, stderr: "MANIFEST_UNKNOWN" };

describe("guided build", () => {
  it("preserves root digests for both pairs, including when recovery is the baseline", () => {
    const inspect = vi.fn(() => present);
    expect(resolveGuidedImages({ ...shas, BASELINE_SHA: shas.RECOVERY_SHA }, inspect)).toEqual({
      web_digest: digest("a"), worker_digest: digest("a"), baseline_web_digest: digest("a"),
      recovery_web_digest: digest("a"), recovery_worker_digest: digest("a"),
    });
    expect(inspect).toHaveBeenCalledTimes(4);
  });
  it("builds only missing candidate images, never overwriting on a registry error", () => {
    const candidate = (result) => resolveGuidedImages(shas, (_, args) =>
      args.at(-1).endsWith("worker:sha-" + shas.GITHUB_SHA) ? result : present);
    expect(candidate(absent)).toMatchObject({ web_digest: digest("a"), worker_digest: "" });
    expect(() => candidate({ status: 1, stderr: "denied" })).toThrow("Could not resolve");
    expect(() => candidate({ ...absent, error: new Error("timeout") })).toThrow("Could not resolve");
    expect(() => candidate({ status: 0, stdout: "{}" })).toThrow("DIGEST_INVALID");
    expect(() => resolveGuidedImages(shas, (_, args) => args.at(-1).includes("worker:") ? absent : present))
      .toThrow("Could not resolve");
    expect(() => resolveGuidedImages({ ...shas, BASELINE_SHA: "main" })).toThrow("SOURCE_INVALID");
    expect(() => resolveGuidedImages({ ...shas, RECOVERY_SHA: shas.GITHUB_SHA })).toThrow("SOURCE_INVALID");
  });
  it("limits publishing to the pinned main dispatch, and runs both proofs without build or production credentials", () => {
    const workflow = parse(readFileSync(new URL("../../.github/workflows/guided-release-images.yml", import.meta.url), "utf8"));
    const { inspect, publish, proof } = workflow.jobs;
    expect(inspect.steps[0].run).toContain("guided-release.yml@refs/heads/main");
    expect(inspect.steps[0].run).toContain('test "$GITHUB_SHA" = "$RELEASE_SHA"');
    expect(inspect.steps[2].run).toContain('git merge-base --is-ancestor "$sha" HEAD');
    expect(publish.needs).toBe("inspect");
    expect(publish.environment).toBe("${{ inputs.use_fleet_credentials && 'fleet-release-production' || 'release-images-main' }}");
    expect(publish.permissions.packages).toBe("write");
    expect(workflow.permissions).toEqual({ contents: "read", packages: "read" });
    expect(proof.environment).toBeUndefined();
    expect(proof.strategy.matrix.pair).toEqual(["candidate", "recovery"]);
    expect(proof.if).toContain("needs.inspect.result == 'success'");
    expect(JSON.stringify(proof)).not.toMatch(/secrets\.|azure\/login/);
  });
});

// Exercise the proof's Docker calls with synthetic images, schemas and ledgers.
vi.mock("node:child_process", () => ({ execFileSync: vi.fn(), spawnSync: vi.fn() }));
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn(), writeFile: vi.fn(), rm: vi.fn(), chmod: vi.fn(), mkdtemp: async () => "/synthetic",
  readFile: async () => "test",
  readdir: async (path) => (path.includes(".candidate-schema") || (candidateSource && path.includes(".source-schema")) ? ["01", "02"] : ["01"])
    .map((name) => ({ name, isDirectory: () => true })),
}));

const checksum = createHash("sha256").update("test").digest("hex");
const schema = (candidate) => ({ schemaSha256: checksum, migrations: (candidate ? ["01", "02"] : ["01"]).map((name) => ({ name, checksum })) });
const env = {
  IMAGE_PROOF_SOURCE_SHA: shas.RECOVERY_SHA, IMAGE_PROOF_SCHEMA_SHA: shas.GITHUB_SHA, IMAGE_PROOF_BASELINE_SHA: shas.BASELINE_SHA,
  IMAGE_PROOF_WEB_DIGEST: digest("a"), IMAGE_PROOF_WORKER_DIGEST: digest("b"),
  IMAGE_PROOF_MIGRATOR_WEB_DIGEST: digest("c"), IMAGE_PROOF_BASELINE_WEB_DIGEST: digest("d"),
};

let candidateSource;
function fakeDocker(input, stale = false) {
  candidateSource = input.sourceSha === input.schemaSha;
  const { images } = input;
  const migrations = [];
  execFileSync.mockImplementation((_, args) => {
    const [op, action, value] = args;
    if (op === "image") {
      const worker = value === images.worker;
      return JSON.stringify([{ RepoDigests: [value], Architecture: "amd64", Os: "linux",
        Config: { Cmd: worker ? ["node", "/app/scripts/start-worker.mjs"] : ["sh", "/app/deploy/entrypoint.sh"] } }]);
    }
    if (op === "run" && args.includes("-e") && args.includes("none")) {
      const image = args[args.indexOf("-e") - 1];
      const gitSha = image === images.migrator ? input.schemaSha : image === images.baseline ? input.baselineSha : input.sourceSha;
      return JSON.stringify({ identity: { schemaVersion: 1, role: image === images.worker ? "worker" : "web", gitSha },
        schema: schema(gitSha === input.schemaSha) });
    }
    if (args.includes("migrate")) migrations.push(args.at(-4));
    if (value === "psql") return JSON.stringify(schema(!stale && migrations.length === 2).migrations);
    if (op === "exec" && value === "node") {
      return JSON.stringify({ status: "ok", database: "up", schema: "ready", phase: "running", tickCount: 1,
        lastSuccessfulTickAt: new Date().toISOString(), lastError: null, release: {
          runtime: { gitSha: input.sourceSha, evidence: "baked" }, configured: { gitSha: input.sourceSha },
          drift: { gitSha: false, imageTag: false, version: false },
        } });
    }
    if (op === "inspect") return "true";
    return "";
  });
  return migrations;
}

describe("guided startup proof", () => {
  it("starts the candidate only after migrating from the serving version", async () => {
    const candidate = { ...env, IMAGE_PROOF_SOURCE_SHA: shas.GITHUB_SHA, IMAGE_PROOF_WEB_DIGEST: env.IMAGE_PROOF_MIGRATOR_WEB_DIGEST };
    const input = proofInputs(candidate);
    const migrations = fakeDocker(input);
    const receipt = await runProof(candidate);
    expect(migrations).toEqual([input.images.baseline, input.images.web]);
    expect(receipt.status).toBe("passed");
    expect(receipt.roles.worker.bakedSha).toBe(shas.GITHUB_SHA);
  });
  it("checks the old recovery source independently and boots it against upgraded migrations", async () => {
    const input = proofInputs(env);
    const migrations = fakeDocker(input);
    const receipt = await runProof(env);
    expect(migrations).toEqual([input.images.baseline, input.images.migrator]);
    expect(receipt.status).toBe("passed");
    expect(receipt.roles.worker.bakedSha).toBe(shas.RECOVERY_SHA);
    expect(receipt.baselineLedgerSha256).not.toBe(receipt.migrationLedgerSha256);
  });
  it("rejects incomplete input, the wrong migration image or an incomplete upgrade", async () => {
    expect(() => proofInputs({ ...env, IMAGE_PROOF_BASELINE_WEB_DIGEST: "" })).toThrow("UPGRADE_INPUT_INVALID");
    expect(() => proofInputs({ ...env, IMAGE_PROOF_SOURCE_SHA: shas.GITHUB_SHA })).toThrow("WRONG_MIGRATOR");
    fakeDocker(proofInputs(env), true);
    await expect(runProof(env)).rejects.toThrow("MIGRATION_LEDGER_MISMATCH");
  });
});
