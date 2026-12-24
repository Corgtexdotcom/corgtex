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
const flows = [{ id: "mill", title: "Mill", unit: "logs", stages: [{ name: "Intake", circleId: "dock", roleId: "receiver" }] }];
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
      remaining: 12, received: 20, unit: "logs", eta: delivery.eta, etaPassed: false,
    });
    expect(fetch).toHaveBeenCalledWith(
      `/api/workspaces/work%20one/world?part=operations&batchId=${selection.batchId}&flowPage=2`,
      expect.objectContaining({ cache: "no-store", redirect: "error" }),
    );
    expect(await read()).toMatchObject({ direction: "inbound", received: undefined });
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
      etaPassed: false, dispatchEta: selected.dispatchEta,
    });
    for (const change of [{ canAct: false }, { delivery: { ...trip, arrivedAt: trip.eta } }, { delivery }]) {
      fetch.mockResolvedValueOnce(Response.json({ ...result, changes: { flows, selectedBatch: { ...selected, ...change } } }));
      expect(await read()).toBeNull();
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
