import { afterEach, expect, it, vi } from "vitest";
import { saveTourCompletion } from "./onboarding-tour-save";

const tour = { tourKey: "self_serve_workspace", tourVersion: "v2" };
const save = () => saveTourCompletion("studio", tour.tourKey, tour.tourVersion);
const path = "/api/workspaces/studio/onboarding";

afterEach(() => vi.unstubAllGlobals());

it("finishes in one request when the server confirms the save", async () => {
  const request = vi.fn().mockResolvedValue(Response.json({ ...tour, completedAt: "2026-12-01" }));
  vi.stubGlobal("fetch", request);
  expect(await save()).toBe(true);
  expect(request).toHaveBeenCalledExactlyOnceWith(path, expect.objectContaining({
    method: "POST", body: JSON.stringify(tour), redirect: "error",
  }));
});

it("checks the same tour after a lost response without replaying the write", async () => {
  const request = vi.fn()
    .mockRejectedValueOnce(new TypeError("disconnected"))
    .mockResolvedValueOnce(Response.json({ ...tour, completedAt: "2026-12-01" }));
  vi.stubGlobal("fetch", request);
  expect(await save()).toBe(true);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith(path + "?tourKey=self_serve_workspace&tourVersion=v2",
    expect.objectContaining({ cache: "no-store", redirect: "error" }));
});

it.each([
  { ...tour, completedAt: null },
  { ...tour, tourVersion: "v1", completedAt: "2026-12-01" },
  { ...tour, tourKey: "other", completedAt: "2026-12-01" },
])("offers retry if a failed save has no matching completion ($tourKey $tourVersion)", async state => {
  const request = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json(state));
  vi.stubGlobal("fetch", request);
  expect(await save()).toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
});

it("leaves retry available while offline", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
  expect(await save()).toBe(false);
});

it("does not mask access denial with a previous completion", async () => {
  const request = vi.fn().mockResolvedValue(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", request);
  expect(await save()).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
});
