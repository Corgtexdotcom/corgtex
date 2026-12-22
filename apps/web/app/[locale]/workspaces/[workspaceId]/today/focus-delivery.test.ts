import { afterEach, describe, expect, it, vi } from "vitest";
import { loadFocusDelivery } from "./focus-delivery";

const selection = {
  workspaceId: "work one", memberId: "viewer", batchId: "e5e8bdf7-2de6-4461-b981-d349c06d8051", flowPage: 2,
};
const delivery = { direction: "inbound", eta: "2026-12-24T05:30:00.000Z" };
const batch = {
  id: selection.batchId, flowId: "mill", supplier: "Forest", label: "Oak A", stage: 0,
  units: 12, received: 0, expectedUnits: 32, status: "incoming", delivery, canAct: true,
};
const flows = [{ id: "mill", title: "Mill", unit: "logs", stages: [{ name: "Intake", roleId: "receiver" }] }];
const result = { memberId: "viewer", workspaceId: "work one", changes: { flows, selectedBatch: batch } };
const read = () => loadFocusDelivery(selection, new AbortController().signal);

describe("Focus delivery", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("requests the exact authorized selection and separates outstanding units from quantities already received", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(Response.json({
      ...result, changes: { flows, selectedBatch: { ...batch, expectedUnits: undefined } },
    }));
    vi.stubGlobal("fetch", fetch);
    expect(await read()).toEqual({
      label: "Oak A", supplier: "Forest", flow: "Mill", stage: "Intake", roleId: "receiver",
      remaining: 12, received: 20, unit: "logs", eta: delivery.eta,
    });
    expect(fetch).toHaveBeenCalledWith(
      `/api/workspaces/work%20one/world?part=operations&batchId=${selection.batchId}&flowPage=2`,
      expect.objectContaining({ cache: "no-store", redirect: "error" }),
    );
    expect((await read())?.received).toBeUndefined();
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
