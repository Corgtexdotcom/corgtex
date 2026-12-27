import { describe, expect, it } from "vitest";
import { holdOptions, holdQuestion } from "./hold";

const inspection = {
  units: 45, proposedUnits: 36, unit: "stools", minYield: 95.25,
  previous: "Assembly", current: "Inspection", next: "Dispatch", service: false,
  question: "Inspection reported 36 of 45 stools, below the 95.25% minimum. Accept the loss, rework or reject the batch?",
};

describe("reviewing a held lot", () => {
  it("uses the current quantity and decimal threshold without interpreting a colleague’s note", () => {
    const text = holdQuestion("es", inspection);
    expect(text).toContain("95,25 %");
    expect(text).toContain("conservar 36 y registrar 9 como pérdida");
    expect(holdQuestion("es", { ...inspection, proposedUnits: null })).toBe(inspection.question);
    expect(holdQuestion("es", { ...inspection, proposedUnits: undefined })).toBe(inspection.question);
    expect(holdQuestion("en", inspection)).toBe(inspection.question);
  });

  it("charges a proposed loss only on release and makes the full rejection cost explicit", () => {
    const [release, rework, reject] = holdOptions("es", inspection);
    expect(release).toEqual(["release", "Aceptar pérdida", "Enviar 36 stools a Dispatch y registrar 9 como pérdida."]);
    expect(rework[2]).toContain("45 stools a Assembly sin registrar pérdidas");
    expect(reject[2]).toContain("45 stools");
    expect(holdOptions("en", inspection)[0][2]).toBe("Send 36 stools to Dispatch and record 9 lost.");
  });

  it("distinguishes a manual resume, first stage rework, and final shipment", () => {
    const [resume, rework] = holdOptions("es", { ...inspection, previous: undefined, proposedUnits: null });
    expect(resume).toEqual(["release", "Reanudar", "Reanudar en Inspection."]);
    expect(rework[2]).toContain("Mantener 45 stools en Inspection");
    expect(holdOptions("es", { ...inspection, next: undefined })[0][2]).toContain("Despachar 36 stools");
    const [finish, changes] = holdOptions("es", { ...inspection, service: true, next: undefined });
    expect(finish[2]).toContain("Completar 36");
    expect(changes[1]).toBe("Pedir cambios");
  });
});
