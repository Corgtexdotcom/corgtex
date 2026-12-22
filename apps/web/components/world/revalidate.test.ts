import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchVisiblePage } from "./revalidate";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("checks visible tabs on return and history restore, and stops on cleanup", async () => {
  const read = vi.fn(async (_signal: AbortSignal, _foreground: boolean) => {});
  const stop = watchVisiblePage(read, 12000);
  Object.assign(document, { hidden: true });
  await vi.advanceTimersByTimeAsync(24000);
  expect(read).not.toHaveBeenCalled();
  Object.assign(document, { hidden: false });
  document.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
  window.dispatchEvent(new Event("focus"));
  await Promise.resolve();
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  expect(read).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(12000);
  expect(read.mock.calls.map(([, foreground]) => foreground)).toEqual([true, true, true, false]);
  stop();
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(24000);
  expect(read).toHaveBeenCalledTimes(4);
});

it("coalesces overlapping refreshes and aborts a superseded selection", async () => {
  const read = vi.fn((signal: AbortSignal) => new Promise<void>(resolve => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  }));
  const stop = watchVisiblePage(read, 12000, true);
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(36000);
  expect(read).toHaveBeenCalledTimes(1);
  stop();
  expect(read.mock.calls[0][0].aborted).toBe(true);
});
