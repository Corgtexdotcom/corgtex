import type { readWorldUpdate } from "@corgtex/domain";

export type DeliverySelection = {
  memberId: string; workspaceId: string; batchId: string; flowPage: number;
};

export async function loadFocusDelivery(selection: DeliverySelection, signal: AbortSignal) {
  const { workspaceId, memberId, batchId, flowPage } = selection;
  const query = new URLSearchParams({ part: "operations", batchId, flowPage: String(flowPage) });
  const response = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/world?${query}`, {
    cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if ([401, 403, 404, 409].includes(response.status)) return null;
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) throw new Error("unavailable");
  const update: Awaited<ReturnType<typeof readWorldUpdate>> = await response.json();
  if (update.memberId !== memberId || update.workspaceId !== workspaceId) return null;
  // A visible shipment is not necessarily the viewer's work. Never substitute
  // another batch from the current page if this selection disappears.
  const batch = update.changes.selectedBatch;
  if (!batch || batch.id !== batchId || batch.canAct !== true || !batch.delivery || batch.delivery.arrivedAt) return null;
  const { direction, eta, destination, carrier } = batch.delivery;
  const flow = update.changes.flows?.find(f => f.id === batch.flowId);
  const stage = flow?.stages[batch.stage];
  if (!flow || !stage || !Number.isFinite(Date.parse(eta))) return null;
  const { owners } = update;
  const roleName = owners && stage.roleId && owners.roleId === stage.roleId && owners.circleId === stage.circleId
    ? owners.roleName : undefined;
  const route = { label: batch.label, flow: flow.title, unit: flow.unit, stage: stage.name,
    roleId: stage.roleId, roleName, eta, etaPassed: Date.now() >= Date.parse(eta), carrier };
  if (direction === "outbound" && batch.status === "shipped" && destination) {
    return { ...route, direction, destination, shipped: batch.units, dispatchEta: batch.dispatchEta } as const;
  }
  if (direction !== "inbound" || batch.status !== "incoming") return null;
  const expected = batch.expectedUnits;
  return {
    ...route, direction, supplier: batch.supplier, remaining: batch.units,
    received: expected !== undefined && expected >= batch.units ? expected - batch.units : undefined,
  } as const;
}
