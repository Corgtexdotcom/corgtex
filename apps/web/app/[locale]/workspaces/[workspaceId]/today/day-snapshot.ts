import type { DayPages, MemberDay } from "@/lib/member-day";

export function pageQuery({ page, work, trips }: DayPages) {
  return `?page=${page}&work=${work}` + (trips && trips > 1 ? "&trips=" + trips : "");
}

export function nextDeadline(day: MemberDay) {
  const expiry = day.deliveries?.items.reduce((earliest, trip) =>
    trip.expiresAt ? Math.min(earliest, Date.parse(trip.expiresAt)) : earliest, Infinity);
  return day.rows.reduce((earliest, row) => row.kind === "practice"
    ? Math.min(earliest, Date.parse(row.endsAt)) : earliest, expiry ?? Infinity);
}

export async function verifyDay(day: MemberDay, workspaceId: string, signal: AbortSignal) {
  try {
    const url = `/api/workspaces/${encodeURIComponent(workspaceId)}/member-day${pageQuery(day.pages)}&view=${day.view}`;
    const result = await fetch(url, { cache: "no-store", signal });
    if (!result.ok) return null;
    const body = await result.json();
    if (body.revision !== day.revision || typeof body.now !== "string" || !(Date.parse(body.now) >= Date.parse(day.now))
      || Date.parse(body.now) >= nextDeadline(day)) return null;
    return body.now as string;
  } catch {
    return null;
  }
}
