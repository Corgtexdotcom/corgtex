// Only counts belong in the shared title. Keep the route, parties and proof on the shipment.
export function shortageTitle({ locale, received, shipped }: {
  locale: "en" | "es"; received: number; shipped: number;
}) {
  return locale === "es"
    ? `Investigar faltante de ${shipped - received} · Recepción declarada de ${received} de ${shipped}`
    : `Check delivery shortage of ${shipped - received} · Reported receipt of ${received} of ${shipped}`;
}
