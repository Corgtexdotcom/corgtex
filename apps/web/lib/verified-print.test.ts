import { afterEach, expect, it, vi } from "vitest";
import { printVerifiedHandoff } from "./verified-print";

afterEach(() => vi.unstubAllGlobals());

it.each([false, true])("limits authorization to one print attempt even on failure (%s)", async fail => {
  const attributes = new Set<string>();
  const element = {
    setAttribute: (name: string) => attributes.add(name),
    removeAttribute: (name: string) => attributes.delete(name),
  } as unknown as HTMLElement;
  const print = vi.fn(() => {
    expect(attributes.has("data-verified-print")).toBe(true);
    if (fail) throw new Error("Print unavailable");
  });
  vi.stubGlobal("window", { print });
  if (fail) await expect(printVerifiedHandoff(element)).rejects.toThrow("Print unavailable");
  else await printVerifiedHandoff(element);
  expect(print).toHaveBeenCalledOnce();
  expect(attributes.size).toBe(0);
});
