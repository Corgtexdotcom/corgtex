import type { PracticeRecord } from "@corgtex/domain";

// STOP retains the original deadline. Only its own event supplies the actual
// end time, even when a record is viewed long after the scheduled end.
export function shiftTiming(record: PracticeRecord) {
  const { state, events, version } = record;
  const stopped = state.method === "SHIFT" && state.phase === "STOPPED";
  const expired = state.method === "SHIFT" && state.phase === "EXPIRED";
  const last = events.at(-1);
  const stoppedAt = stopped && last?.version === version && last.step.kind === "STOP" ? last.at : undefined;
  return { closed: stopped || expired, stoppedAt, deadlineLabel: stopped ? "scheduledEnd" : expired ? "endedAt" : "ends" } as const;
}
