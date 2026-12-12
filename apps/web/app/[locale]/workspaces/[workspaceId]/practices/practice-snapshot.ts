import type { PracticeBoard } from "@corgtex/domain";

export function pageQuery(page: number, through?: string) {
  return `?page=${page}` + (through ? `&through=${encodeURIComponent(through)}` : "");
}

// Eligibility and expiry can change the effective state without a new event.
export async function verifySnapshot(board: PracticeBoard, url: string, signal: AbortSignal) {
  try {
    const response = await fetch(url, { cache: "no-store", signal });
    if (!response.ok) return null;
    const fresh: PracticeBoard = await response.json();
    if (typeof fresh.now !== "string" || !(Date.parse(fresh.now) >= Date.parse(board.now))) return null;
    if (fresh.memberId !== board.memberId || fresh.isAdmin !== board.isAdmin ||
        fresh.page !== board.page || fresh.through !== board.through || fresh.hasMore !== board.hasMore ||
        JSON.stringify(fresh.members) !== JSON.stringify(board.members) ||
        JSON.stringify(fresh.items) !== JSON.stringify(board.items)) return null;
    return fresh.now;
  } catch {
    return null;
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
