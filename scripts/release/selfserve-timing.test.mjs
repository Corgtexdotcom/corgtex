import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SELFSERVE_RELEASE_HOST_ID } from "./managed-azure-selfserve-profile.mjs";
import { timeSelfserveUpdate } from "./selfserve-timing.mjs";

const live = { deploymentId: SELFSERVE_RELEASE_HOST_ID, execute: true };
const up = { status: "ok", service: "web", database: "up", schema: "ready" };
let dir, summary;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "selfserve-timing-"));
  summary = join(dir, "report");
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

async function measure(...samples) {
  fetch.mockClear();
  for (const sample of samples) {
    if (sample instanceof Error) fetch.mockRejectedValueOnce(sample);
    else fetch.mockResolvedValueOnce(sample);
  }
  const result = await timeSelfserveUpdate(live, async () => {
    await vi.advanceTimersByTimeAsync(samples.length * 10_000 - 500);
    return "original result";
  }, summary);
  expect(result).toBe("original result");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(fetch).toHaveBeenCalledTimes(samples.length);
  return readFileSync(summary, "utf8");
}

it("sums separate interruptions and counts both serving versions as available", async () => {
  const report = await measure(Response.json({ ...up, version: "old" }), new Response("", { status: 404 }),
    new Response("", { status: 503 }), Response.json({ ...up, version: "new" }),
    Response.json({ ...up, schema: "stale" }), Response.json(up), Response.json(up));
  expect(report).toContain("1m 10s");
  expect(report).toContain("about 0m 30s");
  expect(report).toContain("7 completed, 3 failed");
  expect(fetch).toHaveBeenCalledWith("https://selfserve.corgtex.com/api/health",
    expect.objectContaining({ redirect: "error", credentials: "omit", cache: "no-store" }));
});

it("distinguishes missing, partial and healthy observations", async () => {
  expect(await measure(Response.json(up))).toContain("too few checks");
  expect(await measure(Response.json(up), Response.json(up))).toContain("none observed");
  expect(await measure(new Response("", { status: 404 }), Response.json(up))).toContain("first check failed");
  const report = await measure(Response.json(up), new Error("private diagnostic"));
  expect(report).toContain("last check failed");
  expect(report).toContain("probe errors included — 1");
  expect(report).not.toContain("private diagnostic");
});

it("skips previews, other targets and runs without a summary", async () => {
  const run = vi.fn(() => 42);
  await timeSelfserveUpdate({ ...live, execute: false }, run, summary);
  await timeSelfserveUpdate({ ...live, deploymentId: "other" }, run, summary);
  await timeSelfserveUpdate(live, run, "");
  expect(run).toHaveBeenCalledTimes(3);
  expect(fetch).not.toHaveBeenCalled();
});

it("aborts outstanding reads and preserves a release failure even if the summary cannot be written", async () => {
  fetch.mockImplementation(() => new Promise(() => {}));
  const failure = new Error("release failed");
  await expect(timeSelfserveUpdate(live, () => { throw failure; }, dir)).rejects.toBe(failure);
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
});
