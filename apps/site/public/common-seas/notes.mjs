import { cities, groups, nameOf, quote, wages, capacity } from "./catalog.mjs";
export function notes(w, c, role, question) {
  const l = c.lines[0],
    p = c.plans[0],
    q = quote(w, c, l);
  if (/\b(?:changed|different|adjusted|deviated|brief)\b/i.test(question)) {
    const prior = `${l.quantity} at ${l.price} in ${nameOf(l.market)}`;
    const next = `${p.qty} at ${p.price} in ${nameOf(p.market)}`;
    const basis = c.history.length
      ? "Last close was " + c.history.at(-1).net + " credits. "
      : "Our first close is still ahead. ";
    return (
      basis +
      (next === prior
        ? "The plan matches your brief of " + prior + "."
        : "You asked for " +
          prior +
          ". We plan " +
          next +
          ". " +
          (p.market !== l.market
            ? "The new route better fits our goal."
            : p.qty < l.quantity
              ? "Check available hours, demand and cash after reserve."
              : "We adjusted for the going price."))
    );
  }
  if (/\b(?:need|help|blocked|blocking|resources|capacity)\b/i.test(question)) {
    const free = capacity(c) - c.used,
      cost = l.quantity * q.cost,
      allowed = Math.max(0, c.cash - wages(c) - c.reserve);
    const hours = l.quantity * l.hours;
    const action =
      hours > free
        ? "Cut the batch by " + (l.quantity - Math.floor(free / l.hours)) + " or add capacity."
        : cost > allowed
          ? "We need " + (cost - allowed) + " more credits or a smaller batch."
          : w.day + q.delay > 60
            ? "Switch to a closer market before the season ends."
            : q.margin <= 0
              ? "Reprice this line to cover costs."
              : "The brief is funded. I’d leave the reserve in place.";
    return `The first line needs ${hours} of ${free} free hours and ${cost} of ${allowed} spendable credits after rent, wages and reserve. ${action}`;
  }
  if (/\b(?:where|which market|competition|destination)\b/i.test(question)) {
    const ranked = cities
      .map((_, market) => {
        const z = quote(w, c, l, market);
        const rivals = Math.max(0, w.crowd[market][l.audience] - (l.market === market && l.quantity ? 1 : 0));
        const expected = Math.min(
          l.quantity,
          Math.floor(z.capacity / (rivals + 1)),
          Math.floor((capacity(c) - c.used) / l.hours),
          Math.floor(Math.max(0, c.cash - wages(c) - c.reserve) / z.cost),
        );
        const worth = z.margin * expected;
        return { market, ...z, rivals, expected, worth };
      })
      .filter((z) => z.worth > 0 && l.price <= Math.min(z.ceiling, z.fair * 1.48) && z.delay + w.day <= 60)
      .sort((a, b) => b.worth - a.worth || a.delay - b.delay);
    const best = ranked[0];
    return best
      ? `I’d try ${nameOf(best.market)}. With ${best.capacity} possible orders and ${best.rivals} competing lines, I estimate ${best.expected} sales at ${best.margin} margin each. Allow ${best.delay} days in transit. Demand may move.`
      : "No city looks profitable at this price and available capacity. Check the price ceiling, batch size and cash first.";
  }
  const top = w.demand.map((d, i) => [i, d[l.audience]]).sort((a, b) => b[1] - a[1])[0];
  return [
    groups[l.audience] +
      " in " +
      nameOf(top[0]) +
      " have room for " +
      top[1] +
      " orders. Our current target is " +
      nameOf(l.market) +
      ". Check competitors before switching.",
    "The route from " +
      nameOf(l.source) +
      " to " +
      nameOf(l.market) +
      " costs " +
      q.cost +
      " per unit, including " +
      q.freight +
      " freight. " +
      (q.delay ? "Allow " + q.delay + " days." : "We can deliver today."),
    "We have " +
      c.cash +
      " credits and are protecting " +
      c.reserve +
      ". " +
      (c.history.length ? "Last close was " + c.history.at(-1).net + ". " : "") +
      "Under this mandate our next plan is " +
      p.qty +
      " at " +
      p.price +
      " in " +
      nameOf(p.market) +
      ".",
  ][role];
}
