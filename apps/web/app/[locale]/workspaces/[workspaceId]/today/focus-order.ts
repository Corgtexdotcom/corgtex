export type Placement = "NORMAL" | "PRIORITY" | "REMIND" | "BACKLOG";
export type FocusItem = {
  id: string;
  version: number;
  updatedAt: string;
  title: string;
  circleName?: string;
  status: "OPEN" | "IN_PROGRESS";
  due: string | null;
  placement: Placement;
  remindAt: string | null;
};
export type FocusQueue = { items: FocusItem[]; now: string; canOrganize: boolean };

export function sectionOf(item: FocusItem, now: number) {
  if (item.placement !== "REMIND") return item.placement;
  return item.remindAt && Date.parse(item.remindAt) > now ? "REMIND" : "RETURNED";
}

// Preserve the authorized list's due-date order within each group. Skipping
// lasts for one pass only, and never follows the task into a newer version.
export function orderTasks(queue: FocusQueue, skipped: ReadonlyMap<string, string>) {
  const groups: Record<"RETURNED" | Placement | "SKIPPED", FocusItem[]> = {
    RETURNED: [], PRIORITY: [], NORMAL: [], SKIPPED: [], REMIND: [], BACKLOG: [],
  };
  const now = Date.parse(queue.now);
  for (const item of queue.items) {
    const section = sectionOf(item, now);
    if (section !== "REMIND" && section !== "BACKLOG" && skipped.get(item.id) === item.updatedAt) {
      groups.SKIPPED.push(item);
    } else {
      groups[section].push(item);
    }
  }
  groups.REMIND.sort((a, b) => Date.parse(a.remindAt!) - Date.parse(b.remindAt!));
  return { groups, active: [...groups.RETURNED, ...groups.PRIORITY, ...groups.NORMAL] };
}

/** A link or explicit pick may open a parked task, without changing its
 * placement. Never substitute a different task when the requested one is gone. */
export function selectTask(queue: FocusQueue, skipped: ReadonlyMap<string, string>, id?: string, expectedUpdatedAt?: string) {
  const order = orderTasks(queue, skipped);
  const item = id ? queue.items.find(task => task.id === id) : order.active[0];
  if (id && !item) throw new Error("removed");
  if (id && expectedUpdatedAt !== undefined && item?.updatedAt !== expectedUpdatedAt) throw new Error("stale");
  return { order, item };
}

export function queueEndpoint(workspaceId: string) {
  return "/api/workspaces/" + encodeURIComponent(workspaceId) + "/focus";
}

export async function loadQueue(workspaceId: string, signal: AbortSignal): Promise<FocusQueue> {
  const response = await fetch(queueEndpoint(workspaceId), { cache: "no-store", redirect: "error", signal });
  if ([401, 403, 404].includes(response.status)) throw new Error("unavailable");
  if (!response.ok) throw new Error("unknown");
  return response.json();
}

export async function placeTask(workspaceId: string, item: FocusItem, placement: Placement, expectedDiscussionRevision?: string) {
  const response = await fetch(queueEndpoint(workspaceId), {
    method: "PATCH", redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionId: item.id, expectedVersion: item.version, expectedUpdatedAt: item.updatedAt, placement,
      expectedDiscussionRevision }),
  });
  if ([401, 403, 404].includes(response.status)) throw new Error("unavailable");
  if (!response.ok) throw new Error(response.status === 409 ? "stale" : "unknown");
  const receipt = await response.json();
  if (receipt?.actionId !== item.id || receipt.placement !== placement) throw new Error("unknown");
}
