type Hold = {
  question: string | null;
  units: number;
  proposedUnits?: number | null;
  unit: string;
  minYield?: number;
};

// Only a yield check carries a proposed quantity. Manual questions are the
// author's words, even when they happen to match a generated question.
export function holdQuestion(locale: string, hold: Hold) {
  const { question, units, proposedUnits, unit, minYield } = hold;
  if (locale !== "es" || proposedUnits == null) return question;
  const threshold = minYield == null ? "" : ` del ${minYield.toLocaleString(locale)} %`;
  return `Rendimiento inferior al mínimo${threshold}. De ${units.toLocaleString(locale)} ${unit}, se propone conservar ${proposedUnits.toLocaleString(locale)} y registrar ${(units - proposedUnits).toLocaleString(locale)} como pérdida.`;
}

type Decision = {
  units: number;
  proposedUnits: number | null;
  unit: string;
  service: boolean;
  previous?: string;
  current: string;
  next?: string;
};

export function holdOptions(locale: string, { units, proposedUnits, unit, service, previous, current, next }: Decision) {
  const count = new Intl.NumberFormat(locale).format;
  const all = `${count(units)} ${unit}`;
  const output = proposedUnits === null ? "" : `${count(proposedUnits)} ${unit}`;
  const loss = proposedUnits === null ? "" : count(units - proposedUnits);
  if (locale === "es") {
    const move = next ? `Enviar ${output} a ${next}` : `${service ? "Completar" : "Despachar"} ${output}`;
    const rework = service
      ? (previous ? `Devolver la solicitud a ${previous} con tu nota.` : `Mantener la solicitud en ${current} con tu nota.`)
      : (previous ? `Devolver ${all} a ${previous} sin registrar pérdidas.` : `Mantener ${all} en ${current} sin registrar pérdidas.`);
    return [
      ["release", proposedUnits === null ? "Reanudar" : "Aceptar pérdida",
        proposedUnits === null ? `Reanudar en ${current}.` : `${move} y registrar ${loss} como pérdida.`],
      ["rework", service ? "Pedir cambios" : "Reprocesar", rework],
      ["reject", "Rechazar", service ? "Cerrar la solicitud sin completar el trabajo pendiente."
        : `Cerrar el lote y registrar como pérdida las unidades restantes (${all}).`],
    ] as const;
  }
  const move = next ? `Send ${output} to ${next}` : `${service ? "Complete" : "Ship"} ${output}`;
  return [
    ["release", proposedUnits === null ? "Resume" : "Accept loss",
      proposedUnits === null ? "Resume at this stage." : `${move} and record ${loss} lost.`],
    ["rework", service ? "Request changes" : "Rework", service
      ? (previous ? `Return this request to ${previous} with your note.` : `Keep this request at ${current} with your note.`)
      : `Return ${all} to ${previous ?? current}.`],
    ["reject", "Reject", service ? "Close this request without completing the remaining work."
      : `Close this batch and record all remaining ${all} as lost.`],
  ] as const;
}
