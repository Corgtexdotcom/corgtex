import type { readWorldUpdate } from "@corgtex/domain";
import { deliveryHolds } from "@/components/world/company";

export type DeliverySelection = {
  memberId: string; workspaceId: string; batchId: string; flowPage: number; holdPage?: number;
};

export async function loadFocusDelivery(selection: DeliverySelection, signal: AbortSignal) {
  const { workspaceId, memberId, batchId, flowPage } = selection;
  // Read the balance and the bounded hold list in the same snapshot as the order.
  const query = new URLSearchParams({ part: "operations", batchId, flowPage: String(flowPage), locateBatch: "1", receiptPage: "1" });
  if (selection.holdPage) query.set("holdPage", String(selection.holdPage));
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
  if (!batch || batch.id !== batchId) return null;
  const flow = update.changes.flows?.find(f => f.id === batch.flowId);
  const stage = flow?.stages[batch.stage];
  if (!flow || !stage) return null;
  const arrivedAt = batch.delivery?.arrivedAt;
  const confirmed = batch.canReviewDelivery === true && batch.canAct === false && batch.status === "shipped"
    && stage.roleId && batch.stage === flow.stages.length - 1 && batch.delivery?.direction === "outbound"
    && arrivedAt && Number.isFinite(Date.parse(arrivedAt));
  const { owners } = update;
  const roleName = owners && stage.roleId && owners.roleId === stage.roleId && owners.circleId === stage.circleId
    ? owners.roleName : undefined;
  const work = { label: batch.label, flow: flow.title, unit: flow.unit, stage: stage.name, roleId: stage.roleId, roleName,
    flowPage: update.changes.selectedFlowPage ?? flowPage, followUps: batch.followUps, shortages: batch.shortages };
  if (flow.finish === "complete" && !batch.delivery && batch.status === "shipped" && batch.canAct === false
    && batch.stage === flow.stages.length - 1 && batch.serviceResult && Number.isFinite(Date.parse(batch.serviceResult.completedAt))) {
    return { ...work, direction: "completed", requester: batch.supplier, units: batch.units, received: batch.received,
      result: batch.serviceResult } as const;
  }
  if (flow.finish !== "complete" && batch.status === "shipped" && batch.canAct === false
    && stage.roleId && batch.stage === flow.stages.length - 1 && batch.untrackedDispatchAt
    && Number.isFinite(Date.parse(batch.untrackedDispatchAt))
    && (!batch.delivery || (batch.delivery.direction === "inbound" && arrivedAt))) {
    return { ...work, direction: "untracked", dispatchedAt: batch.untrackedDispatchAt, units: batch.units,
      proofRecordedAt: batch.proofRecordedAt, proofNote: batch.deliveryProofNote,
      received: batch.received, scrap: batch.scrap, supplier: batch.supplier, sourceBatchId: batch.sourceBatchId } as const;
  }
  if (!confirmed && batch.canAct !== true) return null;
  if (flow.finish === "complete") {
    if (batch.delivery || (batch.status !== "held" && batch.status !== "active")) return null;
    return { ...work, direction: "service", requester: batch.supplier, units: batch.units, question: batch.question,
      proposedUnits: batch.proposedUnits, minYield: stage.minYield, update: batch.serviceUpdate, requestedChange: batch.requestedChange } as const;
  }
  // A split lot has no trip. The original batch can also be held after arrival.
  if (batch.status === "held" && batch.question) {
    return { ...work, direction: "held", supplier: batch.supplier, units: batch.units, question: batch.question,
      proposedUnits: batch.proposedUnits, minYield: stage.minYield, sourceBatchId: batch.sourceBatchId } as const;
  }
  const related = deliveryHolds(batch);
  const holds = related && {
    ...related, items: related.items.map(lot => ({
      ...lot, stage: flow.stages[lot.stage].name, minYield: flow.stages[lot.stage].minYield,
    })),
  };
  if (batch.status === "active" && batch.assignedStock && batch.units > 0 && batch.question === null
    && batch.proposedUnits === null && (!batch.delivery || (batch.delivery.direction === "inbound"
      && arrivedAt && Number.isFinite(Date.parse(arrivedAt))))) {
    return { ...work, direction: "stock", units: batch.units, received: batch.received, scrap: batch.scrap,
      supplier: batch.supplier, sourceBatchId: batch.sourceBatchId, remaining: batch.sourceDue ?? batch.receipts?.balance.due,
      decision: batch.stockDecision, holds } as const;
  }
  if (!batch.delivery || (arrivedAt && !confirmed) || !Number.isFinite(Date.parse(batch.delivery.eta))) return null;
  const { direction, eta, destination, carrier } = batch.delivery;
  const route = { ...work, eta, etaPassed: Date.now() >= Date.parse(eta), carrier, holds };
  if (direction === "outbound" && batch.status === "shipped" && destination) {
    const receipt = confirmed ? { arrivedAt, received: batch.received, scrap: batch.scrap } : undefined;
    return { ...route, direction, destination, shipped: batch.units, dispatchEta: batch.dispatchEta, receipt,
      supplier: batch.supplier, sourceBatchId: batch.sourceBatchId } as const;
  }
  if (direction !== "inbound" || batch.status !== "incoming") return null;
  const expected = batch.expectedUnits;
  return {
    ...route, direction, supplier: batch.supplier, remaining: batch.units,
    received: expected !== undefined && expected >= batch.units ? expected - batch.units : undefined,
  } as const;
}
