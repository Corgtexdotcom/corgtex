import { expect, it } from "vitest";
import { renderFocusSuggestion } from "./focus-suggestion";

const task = { title: "Share the rota", notes: "Turnos del sábado are unapproved." };

it.each([
  ["Use the lobby. Do not use the studio.", "lobby", "studio"],
  ["The lobby needs twelve chairs.", "lobby", "chairs"],
  ["The studio is open.", "rota", "studio"],
])("rejects two real phrases without a choice between them in %s", (notes, quote, alternative) => {
  expect(() => renderFocusSuggestion({ issue: "choice", quote, alternative }, { ...task, notes }, "en"))
    .toThrow("A suggestion is unavailable");
});

it("recognizes an explicit choice later in the notes and keeps the original Spanish wording", () => {
  const notes = "Se cerró el anexo. Podemos usar el anexo nuevo o la biblioteca.";
  expect(renderFocusSuggestion({ issue: "choice", quote: "anexo nuevo", alternative: "biblioteca" },
    { ...task, notes }, "es").draft).toBe("¿Qué opción preferimos, «anexo nuevo» o «biblioteca»?");
});

it("can ask about two offered times without scheduling anything", () => {
  const selection = { issue: "choice", quote: "10:30", alternative: "14:30" };
  expect(renderFocusSuggestion(selection, { ...task, notes: "Pickup at 10:30 or 14:30." }, "en").draft)
    .toBe("Which should we go with, “10:30” or “14:30”?");
});

it("localizes the question but never rewrites the selected evidence", () => {
  const selection = { issue: "approval", quote: "Turnos del sábado" };
  expect(renderFocusSuggestion(selection, task, "es")).toEqual({
    reason: "Confirma si hace falta una aprobación antes de avanzar.",
    quote: selection.quote,
    draft: "¿Quién debe dar el visto bueno a «Turnos del sábado», si hace falta?",
  });
  expect(renderFocusSuggestion({ issue: "timing", quote: "the rota" }, { ...task, notes: "Deadline pending." }, "en").draft)
    .toBe("When do we need “the rota” ready?");
});

it.each([
  ["Use lobby or studio? Update: lobby confirmed.", "choice", "lobby", "studio"],
  ["No podemos usar el patio o la sala. Solo queda el vestíbulo.", "choice", "patio", "sala"],
  ["No longer waiting on keys. Open the room.", "dependency", "keys"],
  ["No approval needed for room access.", "approval", "room access"],
  ["No approval needed for room access. Which time works?", "approval", "room access"],
  ["Hall rental budget already approved at €80.", "budget", "Hall rental"],
  ["Final rota due by Friday.", "timing", "Final rota"],
  ["Jamie already owns the shift.", "handoff", "the shift"],
  ["Spec says true or false is invalid.", "choice", "true", "false"],
  ["Share the rota.", "timing", "the rota"],
])("does not invent a missing requirement in %s", (notes, issue, quote, alternative?: string) => {
  expect(() => renderFocusSuggestion({ issue, quote, alternative }, { title: "Task", notes }, "en"))
    .toThrow("A suggestion is unavailable");
});

it.each([
  ["Waiting on keys.", "dependency", "keys"],
  ["¿Quién se encarga del taller?", "handoff", "taller"],
  ["Budget unknown for room hire.", "budget", "room hire"],
])("recognizes an explicit blocker in %s", (notes, issue, quote) => {
  expect(renderFocusSuggestion({ issue, quote }, { title: "Task", notes }, "en").draft).toContain(quote);
});

it.each([
  ["Send the invoice", "Do not send the invoice. Waiting for approval."],
  ["Enviar el informe", "No enviar hasta recibir la aprobación."],
  ["Share the report", "Update: already sent."],
  ["Send the quote", "On hold until tomorrow."],
])("withholds a plan when the notes contradict %s", (title, notes) => {
  expect(() => renderFocusSuggestion({ issue: "plan", quote: title }, { title, notes }, "en"))
    .toThrow("A suggestion is unavailable");
});

it("prepares a whole task instruction, including its conditions, as an editable proposal", () => {
  const quote = "Review the sample schedule before printing";
  expect(renderFocusSuggestion({ issue: "plan", quote }, { ...task, notes: "The team is ready. " + quote + "." }, "en"))
    .toEqual({ intent: "comment", quote, reason: "The task already gives a concrete step.",
      draft: "Proposed next step — Review the sample schedule before printing." });
  const title = "Comprobar el enlace de cancelación.";
  expect(renderFocusSuggestion({ issue: "plan", quote: title }, { title, notes: "" }, "es").draft)
    .toBe("Próximo paso propuesto — Comprobar el enlace de cancelación.");
});

it.each([
  ["Review the rota if the team agrees.", "Review the rota"],
  ["Do not open the room.", "open the room"],
  ["Prepare the room.", "Prepare the hall"],
  ["Review the rota or the budget.", "Review the rota or the budget"],
  ["I finished the setup.", "I finished the setup"],
  ["Review is complete.", "Review is complete"],
  ["Share with @everyone.", "Share with @everyone"],
  ["Check example.org", "Check example.org"],
])("refuses edited, conditional fragments or unsafe instructions from %s", (notes, quote) => {
  expect(() => renderFocusSuggestion({ issue: "plan", quote }, { title: "Task", notes }, "en"))
    .toThrow("A suggestion is unavailable");
});

it.each([
  null, {}, { issue: "permission", quote: "the rota" },
  { issue: "timing", quote: "approved" },
  { issue: "timing", quote: "the rota", draft: "I will send it on Friday." },
  { issue: "choice", quote: "the rota" },
  { issue: "choice", quote: "the rota", alternative: "the rota" },
  { issue: "choice", quote: "the rota", alternative: "another option" },
  { issue: "timing", quote: "the rota", alternative: "sábado" },
])("rejects unsupported or invented selections (%#)", output => {
  expect(() => renderFocusSuggestion(output, task, "en")).toThrow("A suggestion is unavailable");
});

it.each([
  "@here", "<b>news</b>", "[link](url)", "https://example.test", "test.org",
  "first\nsecond", "task\u202econtent", " ".repeat(3), "x".repeat(65),
])("rejects unsafe source text even when copied exactly (%#)", quote => {
  expect(() => renderFocusSuggestion({ issue: "scope", quote }, { ...task, title: quote }, "en"))
    .toThrow("A suggestion is unavailable");
});
