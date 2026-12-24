const minute = 60_000;

export function localMinute(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * minute).toISOString().slice(0, 16);
}

// A datetime-local value has no offset. Date picks the earlier instant during
// a repeat and advances through a gap. Only keep instants that round-trip.
export function arrivalChoices(value: string): Date[] {
  const first = new Date(value);
  if (!Number.isFinite(first.getTime()) || localMinute(first) !== value) return [];
  const tomorrow = new Date(first.getTime() + 24 * 60 * minute);
  const shift = tomorrow.getTimezoneOffset() - first.getTimezoneOffset();
  if (shift <= 0) return [first];
  const second = new Date(first.getTime() + shift * minute);
  return localMinute(second) === value ? [first, second] : [first];
}

export function sameMinute(date: Date, eta?: string) {
  return !!eta && Math.floor(date.getTime() / minute) === Math.floor(Date.parse(eta) / minute);
}

export function arrivalOffset(date: Date) {
  const offset = -date.getTimezoneOffset();
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0");
  const minutes = String(Math.abs(offset) % 60).padStart(2, "0");
  return `UTC${offset < 0 ? "-" : "+"}${hours}:${minutes}`;
}
