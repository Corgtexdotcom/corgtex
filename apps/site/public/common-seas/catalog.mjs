// Shared, immutable rules for the game and the on-screen pro forma.
export const cities = [
  {
    name: "Port Meridian",
    short: "Meridian",
    kind: "Free harbour",
    perk: "Cheap distribution",
    factor: [0.96, 1, 1, 0.7, 0.66, 1, 1],
    demand: [1, 1.18, 0.92, 1.1],
    rent: 6,
  },
  {
    name: "Bracken",
    short: "Bracken",
    kind: "Garden coast",
    perk: "Low rent, fresh food",
    factor: [0.96, 0.5, 1.25, 1.08, 1.14, 1, 1],
    demand: [1.37, 0.75, 1.02, 0.86],
    rent: 3,
  },
  {
    name: "Ironvale",
    short: "Ironvale",
    kind: "Industrial north",
    perk: "Materials at half cost",
    factor: [0.5, 1.18, 1, 1, 1, 1, 1],
    demand: [0.88, 1.24, 1.4, 0.62],
    rent: 4,
  },
  {
    name: "Solara",
    short: "Solara",
    kind: "Sun coast",
    perk: "Visitors pay a premium",
    factor: [1.2, 0.91, 1.18, 1, 1.08, 0.95, 1],
    demand: [1.13, 0.72, 0.9, 1.64],
    rent: 6,
  },
  {
    name: "Kite Bay",
    short: "Kite Bay",
    kind: "Research islands",
    perk: "Cheap compute and experts",
    factor: [1.12, 1.14, 0.51, 1.1, 1, 0.62, 1],
    demand: [0.8, 1.55, 1.24, 0.95],
    rent: 7,
  },
];
export const epochs = [
  {
    name: "The Great Reopening",
    year: 1932,
    theme: "Open trade",
    intro:
      "After twelve silent years the sea lanes are open. Five cities need supplies. Establish a home market or beat the first ships to a distant shore.",
    pressure: "Imports are cheap. Ship space gets scarce in a boom.",
    demand: [1.12, 1, 1, 1.18],
    tax: 6,
    freight: 1,
    cap: 1.5,
    grant: 0,
  },
  {
    name: "The Five Ports Plan",
    year: 1964,
    theme: "Planned economy",
    intro:
      "The island councils have nationalised the docks. Public buyers guarantee demand at fixed ceilings. Can your circles prosper with quotas?",
    pressure: "State orders lead demand. Sales above the price ceiling do not clear.",
    demand: [1.1, 0.72, 2.25, 0.46],
    tax: 14,
    freight: 0.48,
    cap: 1.03,
    grant: 14,
  },
  {
    name: "Free Orbit",
    year: 2148,
    theme: "Private frontiers",
    intro:
      "The public ports have closed. Private carriers control every corridor. No sales levy, no guaranteed orders. Who can build a new trade network?",
    pressure: "Companies spend freely but carriers charge a steep premium.",
    demand: [1.02, 1.7, 0.3, 1.25],
    tax: 0,
    freight: 1.58,
    cap: 2,
    grant: 0,
  },
];
export const styles = [
  {
    name: "Precise",
    tag: "Follow my brief",
    desc: "Repeat your exact quantity, price and route when affordable. Stop short if the reserve would be breached.",
  },
  {
    name: "Guided",
    tag: "Work within limits",
    desc: "Adjust the price by up to 10% and scale output down to the local market. Keep the route and product.",
  },
  {
    name: "Independent",
    tag: "Pursue the outcome",
    desc: "Choose a market, price and batch size each day. The team may ship somewhere unexpected, but cannot spend your reserve or open sites.",
  },
];
export const goals = ["Earn a profit", "Reach more buyers", "Protect cash"];
// Personal orders are deterministic: the buyer states what they value before you decide.
export const challengeBuyers = [
  {
    name: "Mara · harbour dispatcher",
    priority: "A small, polished delivery",
    opening: "My dispatch crew needs a dependable small order. I can pay more for your attention.",
    margin: 12,
    reach: 6,
    reputation: 1,
    marginLine: "A careful finish is worth the premium. Keep the order focused.",
    reachLine: "I can take the extra, but my budget for quantity is tight.",
  },
  {
    name: "Ivo · night-market host",
    priority: "Enough for the whole market",
    opening: "The night market is filling up. Bring more and I can stretch the budget.",
    margin: 5,
    reach: 12,
    reputation: 1,
    marginLine: "I can add a little for the finish. What I really need is a bigger order.",
    reachLine: "Now we can serve the next stall too. That deserves a bigger payment.",
  },
  {
    name: "Sana · neighbourhood organiser",
    priority: "A relationship the neighbourhood remembers",
    opening:
      "Give us a fair first delivery and I will tell the neighbourhood. Ask for more cash if you need it.",
    margin: 9,
    reach: 9,
    reputation: 3,
    marginLine: "Agreed on the extra payment. There is a little less room for goodwill.",
    reachLine: "An extra delivery means another neighbour can join. We will remember that.",
  },
];
export const climateNames = ["Recovery", "Expansion", "Boom", "Recession", "Rebound"];
export const distances = [
  [0, 1, 1, 1, 1],
  [1, 0, 1, 2, 2],
  [1, 1, 0, 2, 2],
  [1, 2, 2, 0, 1],
  [1, 2, 2, 1, 0],
];
export const n = (v, min, max, def = min) =>
  Number.isFinite(+v) ? Math.max(min, Math.min(max, Math.round(+v))) : def;
export const nameOf = (i) => cities[i].name;
export const businessTypes = ["Per sale", "Subscription", "Commission"];
export const groups = ["Residents", "Companies", "Public buyers", "Visitors"];
export const material = ["Materials", "Food", "Compute", "Stock", "Transport", "Expert time", "In-house"];
export const costs = [10, 7, 5, 19, 9, 14, 0];
export const lab = ["Maya", "Noor", "Kit"];
export const wages = (firm) => 8 + firm.hires * 12 + firm.sites.reduce((t, i) => t + cities[i].rent, 0);
export const capacity = (firm) => 12 + firm.hires * 5 + firm.level * 4;
export function infer(idea = "") {
  const t = idea.toLowerCase();
  let input = 5,
    audience = 1,
    hours = 2,
    model = 0;
  if (
    /app\b|saas|data|ai\b|cyber|software|digital|cloud|online|hosting|game|platform|analytics|web|media/.test(
      t,
    )
  ) {
    input = 2;
    hours = 1;
    model = 1;
  }
  if (
    /farm|bak|cake|food|pizza|wine|coffee|cafe|tea\b|meal|garden|flower|fish|restaurant|bread|fruit|chocolate/.test(
      t,
    )
  ) {
    input = 1;
    hours = 1;
    audience = 0;
  }
  if (
    /maker|robot|factory|print|shipyard|craft|chair|furniture|metal|glass|wood|ceramic|house|build|cloth|fashion|jewel|shoe|bicycle|repair/.test(
      t,
    )
  ) {
    input = 0;
    audience = 0;
    hours = 2;
  }
  if (/import|trade|\bshop\b|retail|distribut|resale|\bstore\b|resell/.test(t)) {
    input = 3;
    hours = 1;
    audience = 0;
  }
  if (/transport|delivery|courier|shuttle|freight|ride|travel|tour|bike rental|logistics/.test(t)) {
    input = 4;
    hours = 1;
  }
  if (
    /tutor|salon|architect|walk|consult|law|clinic|therapy|studio|design|coaching|agency|research|learn|translation|school|lesson|clean|pet/.test(
      t,
    )
  ) {
    input = 6;
    hours = 2;
    model = 0;
  }
  if (/dog|personal|pet|home|famil|parent|neighbor|child|salon/.test(t)) audience = 0;
  if (/city|public|school|council|government|hospital/.test(t)) audience = 2;
  if (/hotel|resort|museum|tour|vacation|guest|surf|travel|festival/.test(t)) audience = 3;
  if (/subscription|monthly|retainer|saas|recurring|members/.test(t)) model = 1;
  if (/agency fee|broker|commission|marketplace|matching|connect/.test(t)) {
    model = 2;
    input = 2;
    hours = 1;
  }
  const line = { idea: idea.trim().slice(0, 66) || "Custom furniture", input, audience, hours, model };
  return { ...line, price: anchor(line), quantity: Math.floor(12 / hours) };
}
export const anchor = (l) =>
  Math.round((l.hours * 8 + costs[l.input] + 11) * (l.model === 1 ? 0.88 : l.model === 2 ? 3.6 : 1));
export const instant = (l) => l.input === 2 || l.input === 5 || l.input === 6;
export function quote(w, c, l, market = l.market) {
  const frame = epochs[w.regime],
    city = cities[market],
    local = c.sites.includes(market);
  const dist = distances[l.source][market],
    delay = instant(l) ? 0 : dist;
  const freight = instant(l) ? 0 : Math.round(dist * frame.freight * (w.climate === 2 ? 4 : 2));
  const supply = Math.round((costs[l.input] * cities[l.source].factor[l.input] * w.prices[l.input]) / 100);
  const cost = supply + freight + Math.max(2, l.hours * 3);
  const base = anchor(l);
  const fair = Math.round(
    base * (0.81 + city.demand[l.audience] * 0.17) * (w.climate === 2 ? 1.1 : w.climate === 3 ? 0.88 : 1),
  );
  const ceiling = Math.max(1, Math.round(base * frame.cap));
  const capacity = w.demand[market][l.audience];
  const buyers = Math.max(1, Math.floor(capacity / Math.max(1, w.crowd[market][l.audience])));
  const fee = l.model === 2 ? Math.floor(l.price / 4) : l.price;
  const net =
    fee - Math.round((fee * frame.tax) / 100) + (l.audience === 2 ? Math.round(frame.grant / 4) : 0);
  return { cost, supply, freight, delay, fair, ceiling, margin: net - cost, net, local, buyers, capacity };
}
export const levelCost = (c) => 150 + c.level * 115;
export const branches = (i) => 95 + cities[i].rent * 10;
export const guilds = ["Free Ports", "Sunrise Union", "Stone & Salt"];
export const colors = ["#087665", "#5e62a9", "#bb532e", "#ab6d09", "#216b88"];
export const compact = (s) =>
  String(s ?? "")
    .replace(/[\u0000-\u001f<>]/g, " ")
    .trim();

// The leadership comparison and settlement must quote the same plan.
export function decision(w, c, l, remaining = capacity(c) - c.used, budget = c.cash - wages(c) - c.reserve) {
  const score = (line) => {
    const x = quote(w, c, line),
      max = Math.max(0, Math.min(Math.floor(remaining / line.hours), Math.floor(budget / x.cost)));
    const reach = (x.local ? 1 : 0.78) * (0.88 + c.rep / 400),
      attract = Math.min(1.55, (x.fair / line.price) ** 1.9);
    const potential =
      w.day + x.delay > 60 || line.price > x.ceiling || line.price > x.fair * 1.48
        ? 0
        : Math.ceil(x.buyers * reach * attract);
    const qty =
      w.day + x.delay > 60
        ? 0
        : Math.max(
            0,
            Math.min(
              max,
              c.style === 2 ? Math.ceil(l.quantity * 1.6) : l.quantity,
              c.style === 0 ? l.quantity : potential + (c.goal === 1 && potential ? 1 : 0),
            ),
          );
    const utility =
      c.goal === 1
        ? Math.min(potential, qty) * 12 + Math.min(3, x.margin) * qty
        : qty * (x.margin - (c.goal === 2 ? x.delay * 6 + x.cost * 0.18 : x.delay * 1.7));
    return { ...x, qty, market: line.market, price: line.price, utility };
  };
  let best = score(l);
  if (c.style !== 0) {
    for (const market of c.style === 1
      ? [l.market]
      : [l.market, ...cities.map((_, i) => i).filter((i) => i !== l.market)]) {
      const q = quote(w, c, l, market),
        center = Math.min(q.ceiling, Math.round(q.fair * [1.04, 0.92, 1][c.goal]));
      const price = c.style === 1 ? n(center, Math.ceil(l.price * 0.9), Math.floor(l.price * 1.1)) : center;
      const guess = score({ ...l, market, price });
      if (c.style === 1 || guess.utility > best.utility) best = guess;
    }
    if (best.margin <= 0 || best.utility < 0) best.qty = 0;
  }

  return best;
}
