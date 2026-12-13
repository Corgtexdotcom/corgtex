import type { PracticeSearchResult } from "@corgtex/domain";

export type SearchRequest = { query: string; page: number };

export function nextChange(result: PracticeSearchResult) {
  return result.items.reduce((next, item) => ["ACTIVE", "OPEN", "REVIEW"].includes(item.phase)
    ? Math.min(next, Date.parse(item.endsAt)) : next,
  result.nextChangeAt ? Date.parse(result.nextChangeAt) : Infinity);
}

// A missing or truncated result must never be presented as an empty search.
export function checkResult(result: PracticeSearchResult, request: SearchRequest) {
  const { query, page, total, activeTotal, hasMore, items, now } = result;
  const start = (page - 1) * 12;
  if (typeof result.revision !== "string" || !/^[0-9a-f]{64}$/.test(result.revision)
    || query !== request.query || page !== request.page || !Number.isInteger(total) || total < 0
    || !Number.isInteger(activeTotal) || activeTotal < 0 || activeTotal > total
    || !Array.isArray(items) || items.length !== Math.min(12, Math.max(0, total - start))
    || hasMore !== (start + items.length < total) || !Number.isFinite(Date.parse(now))
    || !(nextChange(result) > Date.parse(now)) || new Set(items.map(item => item.caseId)).size !== items.length
    || items.some(item => item.applies !== (item.phase === "ACTIVE" ? "TERMS" : "FALLBACK"))) {
    throw new Error("Incomplete practice results.");
  }
  return result;
}

export async function findRecords(workspaceId: string, request: SearchRequest, signal: AbortSignal) {
  const response = await fetch("/api/workspaces/" + encodeURIComponent(workspaceId) + "/practices/search", {
    method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request), signal,
  });
  if (!response.ok) throw new Error("Search unavailable.");
  return checkResult(await response.json(), request);
}

// Page offsets only make sense in the same ordered set. An intervening claim
// can move a later result onto an earlier page without changing the count.
export async function readSearchPage(
  workspaceId: string, request: SearchRequest, signal: AbortSignal, previousRevision?: string,
) {
  const result = await findRecords(workspaceId, request, signal);
  if (request.page === 1 || previousRevision === result.revision) return { result, restarted: false };
  const first = await findRecords(workspaceId, { query: request.query, page: 1 }, signal);
  return { result: first, restarted: true };
}
