import { AdviceRequestFocus } from "./AdviceRequestFocus";

type Search = Record<string, string | string[] | undefined>;

export function adviceRequestSelection(search: Search) {
  const id = search.adviceRequestId;
  if (id === undefined) return { cursor: typeof search.adviceCursor === "string" ? search.adviceCursor : undefined };
  // A malformed link must never fall back to showing a different question.
  return typeof id === "string" && id.length <= 256 && /^[\w-]+$/.test(id) ? { requestId: id } : { take: 0 };
}

/** Retain the entity route and every unrelated filter when changing advice windows. */
function adviceRequestWindowHref(path: string, search: Search, cursor: string | null) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (key === "adviceCursor" || key === "adviceRequestId") continue;
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, item);
  }
  if (cursor) query.set("adviceCursor", cursor);
  return `${path}${query.size ? `?${query}` : ""}#advice-requests`;
}

export function AdviceRequestWindowNotice({ page, path, search, labels }: {
  page: { items: readonly unknown[]; complete: boolean; nextCursor: string | null };
  path: string;
  search: Search;
  labels: { limited: string; older: string; newest: string; selected?: { all: string; unavailable: string } };
}) {
  if (labels.selected && search.adviceRequestId !== undefined) {
    return <div className="nr-caption" role="status">
      <AdviceRequestFocus />
      {!page.items.length && <p>{labels.selected.unavailable}</p>}
      <a href={adviceRequestWindowHref(path, search, null)}>{labels.selected.all}</a>
    </div>;
  }
  const continued = typeof search.adviceCursor === "string" && Boolean(search.adviceCursor);
  if (page.complete && !continued) return null;
  return <div className="nr-caption" role="status" style={{ marginBlock: 16 }}>
    <p>{labels.limited}</p>
    <div className="actions-inline">
      {page.nextCursor && <a href={adviceRequestWindowHref(path, search, page.nextCursor)}>{labels.older}</a>}
      {continued && <a href={adviceRequestWindowHref(path, search, null)}>{labels.newest}</a>}
    </div>
  </div>;
}
