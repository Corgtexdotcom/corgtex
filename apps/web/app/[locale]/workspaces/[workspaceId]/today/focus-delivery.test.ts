import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadFocusDelivery } from "./focus-delivery";

const selection = {
  workspaceId: "work one", memberId: "viewer", batchId: "e5e8bdf7-2de6-4461-b981-d349c06d8051", flowPage: 2,
};
const delivery = { direction: "inbound", eta: "2026-12-24T05:30:00.000Z" };
const batch = {
  id: selection.batchId, flowId: "mill", supplier: "Forest", label: "Oak A", stage: 0,
  units: 12, received: 0, expectedUnits: 32, status: "incoming", delivery, canAct: true,
};
const flows = [{ id: "mill", title: "Mill", unit: "logs", stages: [{ name: "Intake", minYield: 98.75, circleId: "dock", roleId: "receiver" }] }];
const result = { memberId: "viewer", workspaceId: "work one", changes: { flows, selectedBatch: batch } };
const read = () => loadFocusDelivery(selection, new AbortController().signal);

describe("Focus delivery", () => {
  beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(Date.parse(delivery.eta) - 1); });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("requests the exact authorized selection and separates outstanding units from quantities already received", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(Response.json({
      ...result, changes: { flows, selectedBatch: { ...batch, expectedUnits: undefined } },
    }));
    vi.stubGlobal("fetch", fetch);
    expect(await read()).toEqual({
      label: "Oak A", direction: "inbound", supplier: "Forest", flow: "Mill", stage: "Intake", roleId: "receiver",
      remaining: 12, received: 20, unit: "logs", eta: delivery.eta, etaPassed: false, flowPage: 2,
    });
    expect(fetch).toHaveBeenCalledWith(
      `/api/workspaces/work%20one/world?part=operations&batchId=${selection.batchId}&flowPage=2&locateBatch=1&receiptPage=1`,
      expect.objectContaining({ cache: "no-store", redirect: "error" }),
    );
    expect(await read()).toMatchObject({ direction: "inbound", received: undefined });
  });

  it("keeps the whole order's held total separate from the selected page of inspection questions", async () => {
    const lot = { id: "fourth", label: "Fourth lot", units: 2, stage: 1, question: "Check the stain." };
    const receipts = {
      balance: { holds: [{ units: 8 }, { units: 3 }] },
      holds: { page: 2, pages: 2, items: [lot] },
    };
    const flow = { ...flows[0], stages: [...flows[0].stages, { name: "Inspection" }] };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({
      ...result, changes: { flows: [flow], selectedBatch: { ...batch, receipts } },
    }));
    vi.stubGlobal("fetch", fetch);
    const resultPage = await loadFocusDelivery({ ...selection, holdPage: 2 }, new AbortController().signal);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toContain("&receiptPage=1&holdPage=2");
    expect(resultPage).toMatchObject({
      remaining: 12, received: 20,
      holds: { units: 11, page: 2, pages: 2, items: [{ ...lot, stage: "Inspection" }] },
    });
  });

  it("follows the inspector's assigned lot even without a trip, and clears it on transfer or an inconsistent proposal", async () => {
    const held = { ...batch, delivery: undefined, status: "held", sourceBatchId: "source",
      question: "Inspect the grain.", proposedUnits: 9, received: 12 };
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const select = (change: object) => fetch.mockResolvedValueOnce(Response.json({
      ...result, changes: { flows, selectedBatch: { ...held, ...change } },
    }));
    select({});
    expect(await read()).toMatchObject({ direction: "held", units: 12, proposedUnits: 9, minYield: 98.75,
      question: held.question, sourceBatchId: "source", supplier: "Forest" });
    select({ delivery: { ...delivery, arrivedAt: delivery.eta }, sourceBatchId: undefined, proposedUnits: null });
    expect(await read()).toMatchObject({ direction: "held", proposedUnits: null });
    for (const change of [{ canAct: false }, { status: "active", question: null }, { id: "other" }]) {
      select(change);
      expect(await read()).toBeNull();
    }
  });

  it("keeps released stock separate from the supplier balance and the sibling still on hold", async () => {
    const decision = { kind: "release", note: "Pallet A seal verified." };
    const sibling = { id: "second", label: "Oak 13–24", units: 12, stage: 0, question: "Inspect pallet B." };
    const active = { ...batch, status: "active", assignedStock: true, question: null, proposedUnits: null,
      received: 12, scrap: 0, delivery: undefined, stockDecision: decision };
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const select = (change: object) => fetch.mockResolvedValueOnce(Response.json({
      ...result, changes: { flows, selectedBatch: { ...active, ...change } },
    }));
    select({ sourceBatchId: "source", sourceDue: 8, sourceHolds: { units: 12, items: [sibling], page: 1, pages: 1 } });
    expect(await read()).toMatchObject({ direction: "stock", supplier: "Forest", stage: "Intake", units: 12,
      decision, remaining: 8, sourceBatchId: "source", holds: { units: 12, items: [{ ...sibling, stage: "Intake" }] } });
    select({ delivery: { ...delivery, arrivedAt: delivery.eta }, stockDecision: undefined,
      receipts: { balance: { due: 0, holds: [] }, holds: { page: 1, pages: 1, items: [] } } });
    expect(await read()).toMatchObject({ direction: "stock", remaining: 0, decision: undefined });
    for (const change of [{ assignedStock: undefined }, { canAct: false }, { proposedUnits: 8 }, { delivery },
      { delivery: { ...delivery, direction: "outbound", arrivedAt: delivery.eta } }]) {
      select(change);
      expect(await read()).toBeNull();
    }
  });

  it("follows an active or held service request only while it is this person's work", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const select = (change: object) => fetch.mockResolvedValueOnce(Response.json({
      ...result, changes: { flows: [{ ...flows[0], finish: "complete" }],
        selectedBatch: { ...batch, status: "active", delivery: undefined, ...change } },
    }));
    const update = { kind: "handoff", note: "Credit restored." };
    const requestedChange = "Credit the photographer.";
    select({ serviceUpdate: update, requestedChange });
    expect(await read()).toMatchObject({ direction: "service", requester: "Forest", stage: "Intake", update, requestedChange });
    select({ status: "held", question: "Confirm credit?" });
    expect(await read()).toMatchObject({ direction: "service", question: "Confirm credit?" });
    for (const change of [{ canAct: false }, { status: "shipped" }, { id: "other" }]) {
      select(change);
      expect(await read()).toBeNull();
    }
  });

  it("opens a read-only service result only for the exact completed request with a current desk projection", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const serviceResult = { completedAt: delivery.eta, correction: { requested: "Add credit", handoff: "Credit added" } };
    const select = (change: object) => fetch.mockResolvedValueOnce(Response.json({
      ...result, changes: { flows: [{ ...flows[0], finish: "complete" }],
        selectedBatch: { ...batch, status: "shipped", delivery: undefined, received: 15, canAct: false, serviceResult, ...change } },
    }));
    select({});
    expect(await read()).toMatchObject({ direction: "completed", requester: "Forest", units: 12, received: 15, result: serviceResult });
    for (const change of [{ serviceResult: undefined }, { id: "other" }, { canAct: true }, { status: "rejected" },
      { delivery }, { serviceResult: { completedAt: "missing" } }]) {
      select(change);
      expect(await read()).toBeNull();
    }
  });

  it("marks the ETA as passed on refresh and names only the role for this stage", async () => {
    const owners = { circleId: "dock", roleId: "receiver", roleName: "Dock lead" };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...result, owners }))
      .mockResolvedValueOnce(Response.json({ ...result, owners: { ...owners, roleId: "other" } }))
      .mockResolvedValueOnce(Response.json({ ...result, owners: { ...owners, circleId: "other" } }));
    vi.stubGlobal("fetch", fetch);
    vi.mocked(Date.now).mockReturnValue(Date.parse(delivery.eta));
    expect(await read()).toMatchObject({ etaPassed: true, roleName: "Dock lead" });
    expect((await read())?.roleName).toBeUndefined();
    expect((await read())?.roleName).toBeUndefined();
  });

  it("shows the active dispatch even on a former inbound order and clears it on confirmation or reassignment", async () => {
    const trip = { ...delivery, direction: "outbound", destination: "Lakeside", carrier: "Oak Express" };
    const selected = {
      ...batch, status: "shipped", delivery: trip, dispatchEta: "2026-12-24T04:30:00.000Z", received: 20,
    };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...result, changes: { flows, selectedBatch: selected } }));
    vi.stubGlobal("fetch", fetch);
    expect(await read()).toEqual({
      label: "Oak A", direction: "outbound", flow: "Mill", stage: "Intake", roleId: "receiver",
      shipped: 12, unit: "logs", destination: trip.destination, carrier: "Oak Express", eta: trip.eta,
      etaPassed: false, dispatchEta: selected.dispatchEta, supplier: "Forest", flowPage: 2,
    });
    for (const change of [{ canAct: false }, { delivery: { ...trip, arrivedAt: trip.eta } }, { delivery }]) {
      fetch.mockResolvedValueOnce(Response.json({ ...result, changes: { flows, selectedBatch: { ...selected, ...change } } }));
      expect(await read()).toBeNull();
    }
  });

  it("shows an untracked dispatch without copying a supplier journey or falling back to an unrelated load", async () => {
    const inbound = { ...delivery, arrivedAt: delivery.eta, destination: "Dock", carrier: "Inbound only" };
    const selected = { ...batch, status: "shipped", canAct: false, untrackedDispatchAt: "2026-12-24T07:30:00.000Z",
      delivery: inbound, received: 20, scrap: 8, sourceBatchId: "original" };
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const select = (change: object) => fetch.mockResolvedValueOnce(Response.json({
      ...result, changes: { flows, selectedBatch: { ...selected, ...change } },
    }));
    for (const trip of [undefined, inbound]) {
      select({ delivery: trip });
      const detail = await read();
      expect(detail).toMatchObject({ direction: "untracked", units: 12, received: 20, scrap: 8,
        dispatchedAt: selected.untrackedDispatchAt, supplier: "Forest", sourceBatchId: "original" });
      for (const key of ["receipt", "eta", "destination", "carrier"]) expect(detail).not.toHaveProperty(key);
    }
    select({ proofRecordedAt: "2026-12-25T10:30:00.000Z", deliveryProofNote: "Receipt 843" });
    expect(await read()).toMatchObject({ dispatchedAt: selected.untrackedDispatchAt,
      proofRecordedAt: "2026-12-25T10:30:00.000Z", proofNote: "Receipt 843", units: 12 });
    for (const change of [{ id: "other" }, { untrackedDispatchAt: undefined }, { canAct: true }, { delivery },
      { delivery: { ...inbound, direction: "outbound" } }, { untrackedDispatchAt: "invalid" }]) {
      select(change);
      expect(await read()).toBeNull();
    }
  });

  it("shows a closed dispatch as a receipt only with current role proof and an outbound arrival", async () => {
    const trip = { ...delivery, direction: "outbound", destination: "Lakeside", arrivedAt: delivery.eta };
    const selected = { ...batch, status: "shipped", delivery: trip, canAct: false, canReviewDelivery: true,
      received: 20, scrap: 8, sourceBatchId: "original", followUps: [{ id: "check", title: "Inspect grain", completed: true }] };
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const select = (change: object) => fetch.mockResolvedValueOnce(Response.json({
      ...result, changes: { flows, selectedFlowPage: 3, selectedBatch: { ...selected, ...change } },
    }));
    select({});
    expect(await read()).toMatchObject({ direction: "outbound", shipped: 12, destination: "Lakeside",
      flowPage: 3, supplier: "Forest", sourceBatchId: "original", followUps: selected.followUps,
      receipt: { arrivedAt: delivery.eta, received: 20, scrap: 8 } });
    for (const change of [{ id: "other" }, { canReviewDelivery: undefined }, { canAct: true },
      { delivery: { ...trip, direction: "inbound" } }, { delivery: { ...trip, arrivedAt: undefined } }]) {
      select(change);
      expect(await read()).toBeNull();
    }
  });

  it("distinguishes held sibling lots from units on the truck, including when the final receipt ships", async () => {
    const lot = { id: "first", label: "First lot", units: 5, stage: 0, question: "Check the stain." };
    const holds = { page: 1, pages: 1, items: [lot] };
    const trip = { ...delivery, direction: "outbound", destination: "Lakeside" };
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const detail of [
      { sourceBatchId: "source", sourceHolds: { ...holds, units: 5 } },
      { receipts: { balance: { holds: [{ units: 5 }] }, holds } },
    ]) {
      fetch.mockResolvedValueOnce(Response.json({ ...result, changes: { flows, selectedBatch: {
        ...batch, status: "shipped", delivery: trip, ...detail,
      } } }));
      expect(await read()).toMatchObject({
        direction: "outbound", shipped: 12, holds: { units: 5, items: [{ ...lot, stage: "Intake" }] },
      });
    }
  });

  it("clears the view on reassignment, completion, mismatched identity or loss of access", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const update of [
      { ...result, workspaceId: "other" }, { ...result, memberId: "another" },
      { ...result, changes: { flows, selectedBatch: null, batches: [batch] } },
      ...[{ canAct: false }, { id: "other" }, { flowId: "missing" }, { status: "active" },
        { delivery: { ...delivery, arrivedAt: delivery.eta } }, { delivery: { ...delivery, direction: "outbound" } },
      ].map(change => ({ ...result, changes: { flows, selectedBatch: { ...batch, ...change } } })),
    ]) {
      fetch.mockResolvedValueOnce(Response.json(update));
      expect(await read()).toBeNull();
    }
    fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect(await read()).toBeNull();
  });
});
