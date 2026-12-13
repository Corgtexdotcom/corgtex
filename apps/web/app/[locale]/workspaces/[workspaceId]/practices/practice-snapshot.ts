import type { PracticeBoard } from "@corgtex/domain";

export function pageQuery(page: number, through?: string) {
  return `?page=${page}` + (through ? `&through=${encodeURIComponent(through)}` : "");
}

type SnapshotCheck = { status: "current"; now: string } | { status: "changed" | "retry" | "revoked" };

// Keep edits through a temporary outage. An identity change or loss of access
// must discard the old board, even if the next request would succeed.
export async function verifySnapshot(board: PracticeBoard, url: string, signal: AbortSignal): Promise<SnapshotCheck> {
  try {
    const response = await fetch(url, { cache: "no-store", signal });
    if (response.redirected || [401, 403, 404].includes(response.status)) return { status: "revoked" };
    if (!response.ok) return { status: "retry" };
    const fresh: PracticeBoard = await response.json();
    if (fresh.memberId !== board.memberId || fresh.isAdmin !== board.isAdmin) return { status: "revoked" };
    if (typeof fresh.now !== "string" || !(Date.parse(fresh.now) >= Date.parse(board.now))
      || fresh.page !== board.page || fresh.through !== board.through
      || !Array.isArray(fresh.members) || !Array.isArray(fresh.items)) return { status: "retry" };
    // Eligibility and expiry can change the effective state without a new event.
    if (fresh.hasMore !== board.hasMore ||
        JSON.stringify(fresh.members) !== JSON.stringify(board.members) ||
        JSON.stringify(fresh.items) !== JSON.stringify(board.items)) return { status: "changed" };
    return { status: "current", now: fresh.now };
  } catch {
    return { status: "retry" };
  }
}

// Native print and the handoff button both fire beforeprint. Keep any drafts closed.
export function expandForPrint(sections: () => Iterable<Pick<HTMLDetailsElement, "open">>) {
  const collapsed = new Set<Pick<HTMLDetailsElement, "open">>();
  function expand() {
    for (const section of sections()) {
      if (!section.open) {
        collapsed.add(section);
        section.open = true;
      }
    }
  }
  function restore() {
    for (const section of collapsed) section.open = false;
    collapsed.clear();
  }
  window.addEventListener("beforeprint", expand);
  window.addEventListener("afterprint", restore);
  return () => {
    window.removeEventListener("beforeprint", expand);
    window.removeEventListener("afterprint", restore);
    restore();
  };
}
