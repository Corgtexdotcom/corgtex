import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HumanActor } from "@corgtex/shared";
import { practiceMatcher, searchPractices } from "./practice-search";

const row = {
  title: "La cafetería",
  terms: "Repair desk 12:00–14:00",
  source: "Reunio\u0301n del miércoles",
  fallback: "Mantener la mesa cerrada",
  advice: { member: "Separate written report" },
};

describe("practice search terms", () => {
  it("finds all terms in any order across the four display fields, ignoring case and accents", () => {
    expect(practiceMatcher("  MIERCOLES\tREPAÍR\nCafeteria cerrada  ")(row)).toBe(true);
    expect(practiceMatcher("reunión 12:00 REUNION")(row)).toBe(true);
    expect(practiceMatcher("cerrada mañana")(row)).toBe(false);
    expect(practiceMatcher("repair written")(row)).toBe(false);
    expect(practiceMatcher("mesa")(row)).toBe(true);
    expect(row.title).toBe("La cafetería");
  });

  it("handles empty search, literal punctuation and non-Latin text", () => {
    expect(practiceMatcher("   ")(row)).toBe(true);
    expect(practiceMatcher("%")(row)).toBe(false);
    expect(practiceMatcher(".*")(row)).toBe(false);
    expect(practiceMatcher("20%")({ ...row, terms: "A 20% stake" })).toBe(true);
    expect(practiceMatcher("艺术")({ ...row, title: "艺术节" })).toBe(true);
    expect(() => practiceMatcher("\u0301")).toThrow("Enter a search term");
  });
});

describe("practice search gates", () => {
  const actor: HumanActor = { kind: "user", user: { id: "ari", email: "ari@example.test", displayName: "Ari" } };
  beforeEach(() => {
    vi.stubEnv("CORGTEX_PRACTICES", "1");
    vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each(["CORGTEX_PRACTICES", "CORGTEX_MEMBER_HOME"])("is unavailable with %s unset", async flag => {
    vi.stubEnv(flag, undefined);
    await expect(searchPractices(actor, "workspace", { query: "" })).rejects.toMatchObject({ status: 404 });
  });

  it.each([0, -1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER])("rejects page %s before reading", async page => {
    await expect(searchPractices(actor, "workspace", { query: "term", page })).rejects.toMatchObject({ status: 400 });
  });

  it("rejects a long query instead of silently truncating its terms", async () => {
    await expect(searchPractices(actor, "workspace", { query: "a".repeat(161) })).rejects.toMatchObject({ status: 400 });
  });
});
