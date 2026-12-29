import type { DayPages, MemberDay } from "@/lib/member-day";

export function pageQuery({ page, work, trips, requests, stops, stock, votes, consents, confirmed, untracked, followup, reviews }: DayPages) {
  return `?page=${page}&work=${work}` + (trips && trips > 1 ? "&trips=" + trips : "")
    + (requests && requests > 1 ? "&requests=" + requests : "")
    + (stops && stops > 1 ? "&stops=" + stops : "")
    + (stock && stock > 1 ? "&stock=" + stock : "")
    + (votes && votes > 1 ? "&votes=" + votes : "")
    + (consents && consents > 1 ? "&consents=" + consents : "")
    + (confirmed && confirmed > 1 ? "&confirmed=" + confirmed : "")
    + (untracked && untracked > 1 ? "&untracked=" + untracked : "")
    + (followup && followup > 1 ? "&followup=" + followup : "")
    + (reviews && reviews > 1 ? "&reviews=" + reviews : "");
}

export function nextDeadline(day: MemberDay) {
  const duties = [...(day.deliveries?.items ?? []), ...(day.confirmed?.items ?? []), ...(day.untracked?.items ?? []),
    ...(day.requests?.items ?? []), ...(day.followup?.items ?? []), ...(day.stock?.items ?? [])];
  const expiry = duties.reduce((earliest, duty) =>
    duty.expiresAt ? Math.min(earliest, Date.parse(duty.expiresAt)) : earliest, Infinity);
  const changingResponses = [...(day.votes?.items ?? []), ...(day.consents?.items ?? [])]
    .filter(item => ["OPEN", "ACTIVE", "REVIEW"].includes(item.phase));
  const scheduled = [...day.rows.filter(row => row.kind === "practice"), ...(day.shiftStops?.items ?? []), ...changingResponses];
  return scheduled.reduce((earliest, row) => Math.min(earliest, Date.parse(row.endsAt)), expiry);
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
