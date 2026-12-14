import { createTranslator } from "next-intl";

const en = {
  open: "Check an amount",
  close: "Close amount check",
  label: "One-time cost in euros",
  compare: "Check",
  scope: "This checks one practice. It cannot approve spending or make a payment.",
  invalid: "Enter €0 to €10,000,000 with up to two decimal places, without thousands separators.",
  changed: "The records changed. Review the latest terms and check the amount again.",
  over: "{cost} exceeds the {limit} limit. This practice cannot cover it.",
  quote: "{cost} is within the limit. {lead} must record a quote and get advice from everyone named before deciding.",
  requote: "The open quote is for {quoted}. To consider {cost}, {lead} must replace the quote and seek fresh advice.",
  pending: "The {cost} quote awaits a decision. Check who has replied. Every named adviser must respond before {lead} decides.",
  decide: "All advisers have replied on the {cost} quote. You still need to record the decision and your reason.",
  advise: "Your advice is due on the {cost} quote. {lead} can decide once everyone named has replied.",
  different: "The decision covers only the {quoted} quote. A different cost needs a new decision.",
  recorded: "{cost} matches the one-time decision. Check the exact terms and whether the purchase already happened. This decision cannot be reused.",
  inactive: "This practice cannot authorize a new cost.",
  unknown: "The amount cannot be verified. Check the original decision with your team.",
};

const es: typeof en = {
  open: "Comprobar un importe",
  close: "Cerrar la comprobación",
  label: "Gasto único en euros",
  compare: "Comprobar",
  scope: "La comparación se limita a esta práctica. No autoriza gastos ni realiza pagos.",
  invalid: "Escribe una cifra de 0 a 10 000 000 € con un máximo de dos decimales y sin separadores de miles.",
  changed: "Los registros han cambiado. Revisa las condiciones y vuelve a comprobar el importe.",
  over: "{cost} supera el límite de {limit}. Esta práctica no cubre ese gasto.",
  quote: "{cost} está dentro del límite. {lead} debe registrar un presupuesto y consultar a todas las personas designadas antes de decidir.",
  requote: "El presupuesto pendiente es de {quoted}. Para valorar {cost}, {lead} debe cambiar el presupuesto y repetir la consulta.",
  pending: "El presupuesto de {cost} sigue pendiente. Comprueba quién ha respondido. Todas las personas designadas deben responder antes de que {lead} decida.",
  decide: "Ya están todas las respuestas sobre el presupuesto de {cost}. Te falta registrar la decisión y el motivo.",
  advise: "Falta tu opinión sobre el presupuesto de {cost}. {lead} podrá decidir cuando todas las personas designadas hayan respondido.",
  different: "La decisión solo cubre el presupuesto de {quoted}. Otro importe requiere una nueva decisión.",
  recorded: "{cost} coincide con el gasto único aprobado. Comprueba las condiciones y si la compra ya se realizó. Esta decisión no se puede reutilizar.",
  inactive: "Esta práctica no puede autorizar un nuevo gasto.",
  unknown: "No se pudo verificar el importe. Consulta la decisión original con tu equipo.",
};

export function spendingCopy(locale: string) {
  return createTranslator({ locale, timeZone: "UTC", messages: locale === "es" ? es : en });
}
