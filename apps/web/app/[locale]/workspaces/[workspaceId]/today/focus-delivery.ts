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
  if (!batch || batch.id !== batchId || batch.canAct !== true || batch.status !== "incoming"
    || batch.delivery?.direction !== "inbound" || batch.delivery.arrivedAt) return null;
  const flow = update.changes.flows?.find(f => f.id === batch.flowId);
  const stage = flow?.stages[batch.stage];
  if (!flow || !stage || !Number.isFinite(Date.parse(batch.delivery.eta))) return null;
  const expected = batch.expectedUnits;
  return {
    label: batch.label, supplier: batch.supplier, flow: flow.title, unit: flow.unit, remaining: batch.units,
    received: expected !== undefined && expected >= batch.units ? expected - batch.units : undefined,
    stage: stage.name, roleId: stage.roleId, eta: batch.delivery.eta,
  };
}
