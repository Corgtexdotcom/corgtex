import { afterEach, describe, expect, it, vi } from "vitest";
import { arrivalChoices, arrivalOffset, sameMinute } from "./arrival";

describe("local delivery times", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["Europe/Prague", "2027-10-31T02:30", ["00:30", "01:30"], ["UTC+02:00", "UTC+01:00"]],
    ["America/Los_Angeles", "2027-11-07T01:30", ["08:30", "09:30"], ["UTC-07:00", "UTC-08:00"]],
    ["Australia/Lord_Howe", "2027-04-04T01:45", ["14:45", "15:15"], ["UTC+11:00", "UTC+10:30"]],
  ] as const)("distinguishes both occurrences in %s", (zone, local, times, offsets) => {
    vi.stubEnv("TZ", zone);
    const choices = arrivalChoices(local);
    expect(choices.map(date => date.toISOString().slice(11, 16))).toEqual(times);
    expect(choices.map(arrivalOffset)).toEqual(offsets);
  });

  it("rejects a missing spring hour without duplicating ordinary times around a clock change", () => {
    vi.stubEnv("TZ", "Europe/Prague");
    expect(arrivalChoices("2027-03-28T02:30")).toEqual([]);
    expect(arrivalChoices("2027-10-31T01:59")).toEqual([new Date("2027-10-30T23:59:00Z")]);
    expect(arrivalChoices("2027-10-31T03:00")).toEqual([new Date("2027-10-31T02:00:00Z")]);
  });

  it("preserves a saved arrival down to the original occurrence even with hidden seconds", () => {
    vi.stubEnv("TZ", "Europe/Prague");
    const saved = "2027-10-31T01:30:47.123Z";
    expect(arrivalChoices("2027-10-31T02:30").map(date => sameMinute(date, saved))).toEqual([false, true]);
  });
});
