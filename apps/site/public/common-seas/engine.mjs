import { cupView, playCup } from "./port-cup.mjs";
import {
  decision,
  cities,
  epochs,
  styles,
  goals,
  groups,
  guilds,
  n,
  compact,
  anchor,
  quote,
  infer,
  capacity,
  wages,
  branches,
  levelCost,
  nameOf,
  challengeBuyers,
} from "./catalog.mjs";
const requireRule = (test, message) => {
  if (!test) throw Error(message);
};
const find = (w, id) => w.firms.find((c) => c.id === id);
const random = (w) => (w.seed = (Math.imul(w.seed, 1664525) + 1013904223) >>> 0) / 4294967296;
const sum = (a, f) => a.reduce((s, c) => s + f(c), 0);
const matrix = (f) => cities.map((_, i) => groups.map((_, j) => f(i, j)));
const starters = [
  ["Copper Cloud", "Local bookkeeping software"],
  ["Fern & Finch", "Orchard boxes"],
  ["Kiln House", "Ceramic dinnerware"],
  ["Salt Air", "Walking tours"],
  ["North Star", "School science kits"],
  ["Blue Crane", "Harbour freight"],
  ["Otter Co.", "Neighborhood pet care"],
  ["Brass Works", "Factory repairs"],
  ["Casa Lume", "Hotel linen rental"],
  ["Helix", "Weather data subscription"],
  ["Mariner", "Wholesale hardware"],
  ["Kestrel", "Coffee roastery"],
  ["Elm & Bow", "Custom furniture"],
  ["Island Path", "Museum tickets"],
  ["Relay", "Freelancer marketplace"],
  ["Riverbloom", "Bread subscription"],
  ["Cobalt", "Hospital equipment"],
  ["Current", "Shuttle rides"],
];
const dayNews = [
  ["The sea lanes reopen", "Wharves are hiring. Local buyers want dependable supply."],
  ["Orders are picking up", "Firms have room in their budgets. A second workshop could pay for itself."],
  ["A rush for cargo space", "Buyers pay more. Freight and material prices are rising too."],
  ["Credit dries up", "Visitor demand falls hardest. Public contracts provide a cushion."],
  ["The tide turns", "Confidence is returning. Position stock ahead of the next surge."],
];
function record(c, w, who, title, text) {
  c.log.unshift({ day: w.day, who, title, text });
  c.log.length = Math.min(26, c.log.length);
}
function headline(w, title, text) {
  w.news.unshift({ day: w.day, title, text });
  w.news.length = Math.min(w.news.length, 16);
}
function choose(val, length) {
  requireRule(Number.isInteger(val) && val >= 0 && val < length, "Choose a listed option.");
  return val;
}
function plan(raw, home) {
  const idea = compact(raw?.idea).slice(0, 66);
  requireRule(idea.length > 1, "Describe what you will sell.");
  const d = infer(idea);
  return {
    idea,
    input: n(raw.input, 0, 6, d.input),
    audience: n(raw.audience, 0, 3, d.audience),
    hours: n(raw.hours, 1, 6, d.hours),
    model: n(raw.model, 0, 2, d.model),
    price: n(raw.price, 1, 600, d.price),
    quantity: n(raw.quantity, 0, 42, d.quantity),
    market: n(raw.market, 0, 4, home),
    source: n(raw.source, 0, 4, home),
  };
}
function business(id, human, name, home, line, style, day) {
  return {
    id,
    human,
    name,
    home,
    lines: [line],
    sites: [home],
    style,
    goal: 0,
    level: 0,
    hires: 0,
    started: day,
    cash: 600,
    reserve: 100,
    rep: 50,
    profit: 0,
    sold: 0,
    served: [0, 0, 0, 0, 0],
    guild: null,
    recognition: 0,
    badges: [],
    deals: 0,
    log: [],
    used: 0,
    history: [],
    subscribers: {},
    contract: null,
    rescues: 0,
    pending: [],
    today: 0,
    committed: 0,
  };
}
function open(w) {
  const old = w.climate,
    day = w.day,
    phase = w.calendar.filter((x) => day >= x.from).at(-1);
  w.climate = phase.type;
  w.phase = phase;
  if (old !== phase.type) {
    const story = day === 1 ? [epochs[w.regime].name, epochs[w.regime].intro] : dayNews[phase.type];
    headline(w, ...story);
  }
  const surge = Math.floor(random(w) * 5),
    buyer = Math.floor(random(w) * 4);
  w.rush = { city: surge, audience: buyer };
  w.crowd = matrix((i, j) =>
    sum(w.firms, (c) => c.lines.filter((l) => l.market === i && l.audience === j && l.quantity > 0).length),
  );
  w.demand = matrix((i, j) => {
    const g = [0.93, 1.12, 1.54, 0.63, 1.17][w.climate];
    const cycle = j === 2 ? 1 + (g - 1) * 0.32 : j === 3 ? Math.max(0.35, g + (g - 1) * 0.5) : g;
    return Math.max(
      2,
      Math.round(
        (8 + w.firms.length * 0.18) *
          cities[i].demand[j] *
          epochs[w.regime].demand[j] *
          cycle *
          (0.83 + 0.34 * random(w)) *
          (i === surge && j === buyer ? 1.75 : 1),
      ),
    );
  });
  w.prices = Array.from({ length: 7 }, (_, i) =>
    i === 6 ? 0 : Math.round((82 + random(w) * 34) * [0.94, 1, 1.38, 0.86, 1.05][w.climate]),
  );
  const shortage = Math.floor(random(w) * 6);
  w.prices[shortage] += 33;
  w.shortage = shortage;
  w.jobs = cities.map((city, i) => ({
    city: i,
    day,
    units: 2 + ((day + i) % 2),
    bonus: 12 + 3 * ((day + i) % 4),
    winner: null,
  }));
  if (day % 5 === 1) {
    const a = w.regime === 1 ? 2 : buyer;
    w.tender = {
      city: surge,
      audience: a,
      from: day,
      until: day + 4,
      units: 10 + Math.floor(random(w) * 9),
      award: 120 + Math.floor(random(w) * 81),
    };
  }
}
export function newWorld(season = 1) {
  const shift = (season * 3) % 5;
  const w = {
    season,
    seed: (season * 86413 + 351) >>> 0,
    regime: (season - 1) % 3,
    day: 1,
    seq: 0,
    firms: [],
    news: [],
    deals: [],
    cargo: [],
    calendar: [
      { from: 1, type: 0 },
      { from: 7 + shift, type: 1 },
      { from: 15 + shift, type: 2 },
      { from: 24 + shift, type: 3 },
      { from: 33 + shift, type: 4 },
      { from: 43 + shift, type: 2 },
      { from: 51 + shift, type: 3 },
      { from: 57, type: 4 },
    ],
  };
  starters.forEach(([name, idea], i) => {
    const where = i % 5,
      l = plan({ idea }, where),
      c = business("b" + i, false, name, where, l, i % 3, 1);
    if (w.regime < 2)
      l.idea =
        { 0: "Ledger bureau subscriptions", 9: "Weather telegrams", 14: "Independent agents’ exchange" }[i] ??
        l.idea;
    c.guild = i % 4 === 3 ? null : i % 3;
    c.goal = (i * 7 + season) % 3;
    c.reserve = 75;
    c.lines[0].price += (i % 5) - 2;
    w.firms.push(c);
  });
  open(w);
  return w;
}
export function found(w, a) {
  const name = compact(a.name).slice(0, 28),
    home = choose(a.home, 5);
  requireRule(name.length >= 2, "Give your company a name.");
  requireRule(
    !w.firms.some((c) => c.name.toLowerCase() === name.toLowerCase()),
    "That company already trades here.",
  );
  requireRule(w.firms.length < 100, "This playtest world is full.");
  const line = plan(a.line, home);
  line.source = home;
  const c = business("p" + ++w.seq, true, name, home, line, choose(a.style ?? 1, 3), w.day);
  c.goal = choose(a.goal ?? 0, 3);
  // Vacate an unencumbered AI seat where possible. A rival with cargo or contracts finishes the job.
  let bots = w.firms.filter((b) => !b.human);
  const idle = bots.find(
    (b) =>
      !b.contract &&
      !w.cargo.some((v) => v.id === b.id) &&
      !w.deals.some((d) => d.buyer === b.id || d.seller === b.id),
  );
  if (idle && bots.length > 6) w.firms.splice(w.firms.indexOf(idle), 1);
  w.firms.push(c);
  w.crowd = matrix((i, j) =>
    sum(w.firms, (f) => f.lines.filter((l) => l.market === i && l.audience === j && l.quantity > 0).length),
  );
  record(
    c,
    w,
    0,
    "First day in " + nameOf(home),
    "We can sell " + line.idea + " today. I will check demand at settlement. You can still change our plan.",
  );
  headline(w, name + " opens in " + nameOf(home), line.idea + " · " + styles[c.style].name + " leadership");
  return c.id;
}
// Reward delivered work. Wholesale transfers alone cannot buy a place on the podium.
const points = (c) =>
  Math.max(
    0,
    Math.round(
      (c.service ?? 0) +
        c.rep +
        Math.min(c.sold, c.profit - (c.transferSurplus ?? 0)) +
        c.recognition -
        c.rescues * 90,
    ),
  );
function spend(c, cost) {
  requireRule(c.cash >= cost, "You need " + (cost - c.cash) + " more credits.");
  c.cash -= cost;
  c.today -= cost;
}
function dealEvent(w, c, d, title, detail) {
  record(c, w, 1, title, detail);
  d.status = title;
}
const wholesaleValue = (l) => Math.floor(anchor(l) / (l.model === 2 ? 4 : 1));
const dealPrice = (w, c, l) => Math.max(quote(w, c, l).cost + 2, Math.round(wholesaleValue(l) * 0.67));
function sign(w, d) {
  const seller = find(w, d.seller),
    buyer = find(w, d.buyer),
    l = seller.lines[d.index];
  requireRule(JSON.stringify(l) === d.terms, "The supplier changed its line. Request a fresh quote.");
  const q = quote(w, seller, l, d.market),
    units = d.units,
    amount = d.price * units;
  requireRule(w.day + q.delay <= 60, "This shipment would miss the season.");
  requireRule(seller.used + units * l.hours <= capacity(seller), "The supplier has no more capacity today.");
  requireRule(
    buyer.cash >= amount && seller.cash + amount >= q.cost * units,
    "One partner has insufficient working capital.",
  );
  requireRule(
    !buyer.human ? buyer.cash - amount >= buyer.reserve : true,
    "The buyer needs to protect its reserve.",
  );
  requireRule(!seller.human ? d.price >= q.cost + 1 : true, "The supplier needs to cover costs.");
  spend(buyer, amount);
  seller.cash += amount;
  seller.today += amount;
  spend(seller, q.cost * units);
  seller.used += units * l.hours;
  seller.pendingSurplus = (seller.pendingSurplus ?? 0) + Math.max(0, amount - q.cost * units);
  seller.deals++;
  buyer.deals++;
  w.cargo.push({
    id: buyer.id,
    market: d.market,
    from: l.source,
    line: { ...l, price: d.retail },
    qty: units,
    arrive: w.day + q.delay,
    cost: d.price,
    created: w.day,
    wholesale: true,
  });
  const text = units + " × " + l.idea + " at " + d.price + " each for " + nameOf(d.market);
  dealEvent(w, seller, d, "Sold to " + buyer.name, text);
  dealEvent(w, buyer, d, "Bought from " + seller.name, text);
  w.deals = w.deals.filter((v) => v !== d);
  return "Deal signed. " + text + ".";
}
function propose(w, c, a) {
  const other = find(w, a.other);
  requireRule(other && other !== c, "Choose another firm.");
  const buyer = a.side === "sell" ? other : c,
    seller = buyer === c ? other : c;
  const index = choose(a.index ?? 0, seller.lines.length),
    l = seller.lines[index];
  const market = buyer.human && buyer === c ? choose(a.market, 5) : buyer.home;
  const price = n(a.price, 1, 220),
    units = n(a.units, 1, 12);
  requireRule(
    w.deals.filter((d) => d.buyer === c.id || d.seller === c.id).length < 16,
    "Close a pending negotiation first.",
  );
  requireRule(
    !w.deals.some((d) => d.seller === seller.id && d.buyer === buyer.id && d.index === index),
    "There is already an offer between these firms for this line.",
  );
  requireRule(
    seller.used + l.hours * units <= capacity(seller),
    "Request a smaller lot. Your supplier has limited hours.",
  );
  const d = {
    id: ++w.seq,
    buyer: buyer.id,
    seller: seller.id,
    terms: JSON.stringify(l),
    product: l.idea,
    index,
    units,
    market,
    price,
    retail: buyer === c ? n(a.retail, 1, 600, anchor(l)) : anchor(l),
    to: other.id,
    expires: Math.min(w.day + 2, 60),
  };
  w.deals.push(d);
  if (!other.human) return botReply(w, c, other, d);
  record(other, w, 1, "Offer from " + c.name, units + " × " + l.idea + " at " + price + " each.");
  return "Offer sent. Check Agreements for a reply.";
}
function botReply(w, c, other, d) {
  const seller = find(w, d.seller),
    l = seller.lines[d.index],
    target = dealPrice(w, seller, { ...l, market: d.market });
  if (
    other === seller ? d.price >= target : d.price <= Math.min(target, Math.floor(wholesaleValue(l) * 0.79))
  )
    return sign(w, d);
  d.price = other === seller ? target : Math.min(target, Math.floor(wholesaleValue(l) * 0.79));
  d.to = c.id;
  record(
    c,
    w,
    1,
    other.name + " countered",
    d.units + " × " + l.idea + " for " + d.price + " each. Accept or negotiate in Agreements.",
  );
  return other.name + " proposes " + d.price + " each. See Agreements.";
}
function personalOrder(w, c) {
  if (c.challenge?.day === w.day) return c.challenge;
  const buyerIndex = (Number(c.id.slice(1)) + w.day + w.season) % challengeBuyers.length;
  const buyer = challengeBuyers[buyerIndex],
    l = c.lines[0];
  const units = l.hours > 3 ? 1 : 2;
  const costPerUnit = quote(w, c, { ...l, source: c.home }, c.home).cost;
  return {
    day: w.day,
    buyerIndex,
    buyer: buyer.name,
    priority: buyer.priority,
    line: buyer.opening,
    product: l.idea,
    unitHours: l.hours,
    costPerUnit,
    round: 0,
    status: "open",
    offer: {
      units,
      hours: units * l.hours,
      cost: units * costPerUnit,
      gain: 18 + units * 4,
      rep: buyer.reputation,
    },
    result: null,
  };
}
function orderRevision(w, c, order) {
  return JSON.stringify([w.season, order.day, c.id, order.round, order.status, order.product, order.offer]);
}
function orderProblem(c, offer, extraHours = 0) {
  if (c.used + offer.hours + extraHours > capacity(c))
    return "Too few free hours. Keep the smaller offer or walk away.";
  if (c.cash < offer.cost) return "Too little working capital for this order.";
  return null;
}
function counterOffer(order, decision) {
  const buyer = challengeBuyers[order.buyerIndex],
    old = order.offer;
  return decision === "margin"
    ? { ...old, gain: old.gain + buyer.margin, rep: Math.max(0, old.rep - 1) }
    : {
        ...old,
        units: old.units + 1,
        hours: old.hours + order.unitHours,
        cost: old.cost + order.costPerUnit,
        gain: old.gain + buyer.reach,
        rep: old.rep + 1,
      };
}
function challengeView(w, c) {
  if (w.day > 60) return null;
  const order = personalOrder(w, c);
  const lockReason = orderProblem(c, order.offer);
  return {
    ...order,
    revision: orderRevision(w, c, order),
    canLock: order.status === "open" && !lockReason,
    lockReason,
    // offer.hours are delivery hours; totalHours includes every negotiation hour already spent.
    totalHours: order.offer.hours + order.round,
    choices:
      order.status === "open" && order.round < 2
        ? ["margin", "reach"].map((id) => {
            const offer = counterOffer(order, id),
              reason = orderProblem(c, offer, 1);
            return {
              id,
              label: id === "margin" ? "Ask for a premium" : "Offer a bigger order",
              detail:
                id === "margin"
                  ? "More cash, less goodwill. Spend 1 hour negotiating."
                  : "Serve one more buyer. Spend 1 hour negotiating plus the extra production hours.",
              offer,
              totalHours: offer.hours + order.round + 1,
              additionalHours: offer.hours + 1,
              available: !reason,
              reason,
            };
          })
        : [],
  };
}
function negotiatePersonalOrder(w, c, a) {
  requireRule(a.day === w.day, "This buyer left at the closing bell. Open today’s invitation.");
  requireRule(
    ["lock", "margin", "reach", "walk"].includes(a.decision),
    "Choose a listed negotiation response.",
  );
  const current = personalOrder(w, c);
  requireRule(
    typeof a.revision === "string" && a.revision === orderRevision(w, c, current),
    "The offer changed. Read the latest terms before replying.",
  );
  requireRule(
    current.status === "open",
    "You already finished your personal order today. A new buyer arrives after the daily close.",
  );
  // Validate before committing: rejected public actions never consume hours or change terms.
  const order = structuredClone(current);
  if (a.decision === "walk") {
    order.status = "walked";
    order.line = "Understood. Keep your team free for another opportunity.";
    order.result =
      "Passed on the order. Your " +
      order.round +
      " negotiation hours remain spent; a new invitation arrives after the daily close.";
  } else if (a.decision === "lock") {
    const offer = order.offer,
      problem = orderProblem(c, offer);
    requireRule(!problem, problem);
    spend(c, offer.cost);
    c.cash += offer.cost + offer.gain;
    c.today += offer.cost + offer.gain;
    c.used += offer.hours;
    c.sold += offer.units;
    c.served[c.home] += offer.units;
    c.service = (c.service ?? 0) + offer.units * Math.min(2, order.unitHours);
    const repGain = Math.min(100 - c.rep, offer.rep);
    c.rep += repGain;
    if (!c.badges.includes("First sale")) c.badges.push("First sale");
    order.status = "delivered";
    order.line = "Delivered. You have a deal — and a place in my address book.";
    order.result =
      "Order landed! +" +
      offer.gain +
      " credits, +" +
      repGain +
      " reputation. " +
      offer.units +
      " delivered in " +
      (offer.hours + order.round) +
      " total hours.";
    record(c, w, 0, "Personal order delivered", order.result + " Buyer: " + order.buyer + ".");
  } else {
    requireRule(order.round < 2, "The buyer has made a final offer. Lock it in or walk away.");
    const offer = counterOffer(order, a.decision),
      problem = orderProblem(c, offer, 1);
    requireRule(!problem, problem);
    c.used++;
    order.round++;
    order.offer = offer;
    order.line = challengeBuyers[order.buyerIndex][a.decision + "Line"];
    if (order.round === 2) order.line += " That is my final offer.";
  }
  c.challenge = order;
  return order.result ?? order.line;
}
export function act(w, id, a) {
  const c = find(w, id);
  requireRule(c?.human && w.day <= 60, "Join this season first.");
  requireRule(a && typeof a === "object" && !Array.isArray(a), "Choose a company action.");
  const i = a.index ?? 0;
  switch (a.type) {
    case "cup": {
      const result = playCup(w, c, a);
      if (!result) return "Pitch played.";
      const title = result.won ? "Port Cup victory" : "Port Cup result";
      const summary = `${result.claimed.length} ports secured, +${result.payout} credits.${result.unlocked ? " Sprints now cost one hour." : ""}`;
      record(c, w, 2, title, summary);
      return summary;
    }
    case "challenge":
      return negotiatePersonalOrder(w, c, a);
    case "express": {
      const city = choose(a.city, 5),
        job = w.jobs[city],
        l = c.lines[choose(a.index ?? 0, c.lines.length)];
      requireRule(a.day === w.day, "Orders changed at the closing bell. Check today’s board.");
      requireRule(c.sites.includes(city) && !job.winner, "That job is no longer available here.");
      requireRule(c.expressDay !== w.day, "You already took an express job today.");
      requireRule(c.used + job.units * l.hours <= capacity(c), "Your team has too few free hours today.");
      const q = quote(w, c, { ...l, source: city }, city),
        cost = q.cost * job.units;
      const gain = job.units * job.bonus;
      spend(c, cost);
      c.cash += cost + gain;
      c.today += cost + gain;
      c.used += job.units * l.hours;
      c.sold += job.units;
      c.served[city] += job.units;
      c.service = (c.service ?? 0) + job.units * Math.min(2, l.hours);
      if (!c.badges.includes("First sale")) c.badges.push("First sale");
      c.expressDay = w.day;
      c.rep = n(c.rep + 2, 0, 100);
      job.winner = c.name;
      record(
        c,
        w,
        0,
        "Express order delivered",
        job.units +
          " × " +
          l.idea +
          " in " +
          nameOf(city) +
          " earned " +
          gain +
          " net. We used " +
          job.units * l.hours +
          " hours.",
      );
      headline(
        w,
        c.name + " won the rush order",
        nameOf(city) + " paid for " + job.units + " × " + l.idea + ".",
      );
      return "Delivered to " + nameOf(city) + "! +" + gain + " credits and +2 reputation.";
    }
    case "brief": {
      const l = c.lines[0];
      requireRule(
        a.base === JSON.stringify([l, c.style, c.goal]),
        "Your plan changed after the draft. Ask for a new brief.",
      );
      requireRule(
        !w.deals.some((d) => d.seller === id && d.index === 0),
        "Close open negotiations for this line first.",
      );
      const market = choose(a.market, 5),
        style = choose(a.style, 3),
        goal = choose(a.goal, 3);
      requireRule(
        Number.isInteger(a.price) &&
          a.price >= 1 &&
          a.price <= 600 &&
          Number.isInteger(a.quantity) &&
          a.quantity >= 0 &&
          a.quantity <= 42,
        "Invalid price or quantity.",
      );
      if (l.quantity) w.crowd[l.market][l.audience]--;
      c.lines[0] = { ...l, market, price: a.price, quantity: a.quantity };
      if (a.quantity) w.crowd[market][l.audience]++;
      c.style = style;
      c.goal = goal;
      record(
        c,
        w,
        2,
        "New direction confirmed",
        styles[style].name +
          " · " +
          goals[goal] +
          " · " +
          a.quantity +
          " at " +
          a.price +
          " in " +
          nameOf(market) +
          ".",
      );
      return "Brief confirmed. Your circles have the new direction.";
    }
    case "policy":
      c.style = choose(a.style, 3);
      c.goal = choose(a.goal, 3);
      c.reserve = n(a.reserve, 0, 5000);
      record(
        c,
        w,
        2,
        "Mandate changed",
        styles[c.style].name +
          " · " +
          goals[c.goal] +
          " · Keep " +
          c.reserve +
          " available before new production.",
      );
      return "Mandate updated for all circles.";
    case "line": {
      const k = choose(i, c.lines.length + 1),
        l = plan(a.line, c.home);
      requireRule(c.sites.includes(l.source), "Open a site there before moving production.");
      requireRule(
        !w.deals.some((d) => d.seller === id && d.index === k),
        "Close this line’s open negotiations before editing it.",
      );
      if (k === c.lines.length) {
        requireRule(k < 4, "The firm supports four lines.");
        spend(c, 65);
      }
      const old = c.lines[k];
      if (old?.quantity) w.crowd[old.market][old.audience]--;
      c.lines[k] = l;
      if (l.quantity) w.crowd[l.market][l.audience]++;
      record(
        c,
        w,
        0,
        "New brief for " + l.idea,
        nameOf(l.source) + " → " + nameOf(l.market) + " · " + l.quantity + " daily at " + l.price + ".",
      );
      return "Your circle will use the new brief at settlement.";
    }
    case "site": {
      const city = choose(a.city, 5);
      requireRule(!c.sites.includes(city), "You already have a site there.");
      spend(c, branches(city));
      c.sites.push(city);
      record(
        c,
        w,
        1,
        "Opened in " + nameOf(city),
        "Local production is unlocked. Sales also get a local advantage.",
      );
      return "Site opened. Choose it in the production brief.";
    }
    case "upgrade":
      requireRule(c.level < 4, "All equipment is installed.");
      spend(c, levelCost(c));
      c.level++;
      return "Four extra daily hours unlocked.";
    case "hire":
      requireRule(c.hires < 5, "Your circles are fully staffed.");
      spend(c, 110);
      c.hires++;
      return "A teammate adds five hours a day. Wages rise by 12.";
    case "guild":
      c.guild = a.guild === null ? null : choose(a.guild, 3);
      return c.guild === null ? "Trading independently." : "Welcome to " + guilds[c.guild] + ".";
    case "bid":
      requireRule(
        !c.contract &&
          c.lastTender !== w.tender.from &&
          w.day <= w.tender.until &&
          w.tender.until - w.day >= 1,
        "Wait for the next tender.",
      );
      c.lastTender = w.tender.from;
      c.contract = { ...w.tender, progress: 0 };
      return "Tender entered. Sales in this market now count.";
    case "propose":
      return propose(w, c, a);
    case "respond": {
      const d = w.deals.find((v) => v.id === a.id && (v.seller === id || v.buyer === id));
      requireRule(d, "This offer has closed.");
      if (a.decision === "cancel") {
        w.deals = w.deals.filter((v) => v !== d);
        return "Negotiation closed.";
      }
      requireRule(d.to === id, "It’s the other company’s turn.");
      if (a.decision === "accept") return sign(w, d);
      requireRule(a.decision === "counter", "Choose a response.");
      d.price = n(a.price, 1, 220);
      d.to = d.seller === id ? d.buyer : d.seller;
      const other = find(w, d.to);
      if (!other.human) return botReply(w, c, other, d);
      record(other, w, 1, c.name + " countered", d.units + " × " + d.product + " at " + d.price + " each.");
      return "Counteroffer sent.";
    }
    case "rescue":
      requireRule(c.cash < 85, "Emergency working capital opens below 85 credits.");
      c.cash += 200;
      c.rescues++;
      return "Co-op advance received. The turnaround costs 90 points.";
    default:
      throw Error("Unknown company action.");
  }
}

function operate(w, c) {
  const overhead = Math.min(c.cash, wages(c));
  spend(c, overhead);
  const choices = [];
  for (const l of c.lines) {
    const p = decision(w, c, l, capacity(c) - c.used, c.cash - c.reserve);
    c.used += p.qty * l.hours;
    if (p.qty) {
      spend(c, p.cost * p.qty);
      w.cargo.push({
        id: c.id,
        market: p.market,
        from: l.source,
        line: { ...l, market: p.market, price: p.price },
        qty: p.qty,
        arrive: w.day + p.delay,
        created: w.day,
        cost: p.cost,
        wholesale: false,
      });
    }
    const changed = p.price !== l.price || p.market !== l.market || p.qty !== l.quantity;
    choices.push({
      product: l.idea,
      market: p.market,
      qty: p.qty,
      price: p.price,
      changed,
      requested: l.market,
    });
    if (c.human && changed) {
      const why =
        p.qty === 0
          ? w.day + p.delay > 60
            ? "The route would miss the closing bell."
            : c.cash - p.cost < c.reserve
              ? "The cash reserve blocked another batch."
              : "Capacity or buyer economics put this run on hold."
          : p.market !== l.market
            ? "A different city offered a better fit for our goal."
            : c.style === 0
              ? "We hit the budget or hours limit."
              : "We adjusted to today’s prices and available buyers.";
      record(
        c,
        w,
        1,
        p.qty ? "Adjusted " + l.idea : "Paused " + l.idea,
        why +
          " " +
          p.qty +
          " at " +
          p.price +
          " in " +
          nameOf(p.market) +
          " vs " +
          l.quantity +
          " at " +
          l.price +
          " in " +
          nameOf(l.market) +
          ".",
      );
    }
  }
  c.lastPlan = choices;
}
function clear(w) {
  const ready = w.cargo.filter((v) => v.arrive <= w.day);
  w.cargo = w.cargo.filter((v) => v.arrive > w.day);
  const room = structuredClone(w.demand),
    pool = new Map(w.firms.map((c) => [c.id, c]));
  const books = ready
    .map((v) => {
      const c = pool.get(v.id),
        l = v.line,
        q = quote(w, c, l, v.market),
        key = [v.market, l.audience, l.idea].join("|");
      const repeat = l.model === 1 ? Math.min(c.subscribers[key] || 0, v.qty) : 0;
      const merit =
        (q.fair / l.price) * (0.78 + c.rep / 210) * (q.local ? 1.19 : 1) * (0.92 + 0.16 * random(w));
      return { v, c, l, q, key, repeat, merit, fill: 0 };
    })
    .sort((a, b) => b.merit - a.merit);
  // Repeat customers keep first claim. Then each ranked bid gets one buyer per pass.
  for (const b of books) {
    const { v, l, q, repeat, c } = b;
    const allowed = l.price <= q.ceiling && l.price <= q.fair * 1.48;
    b.limit = allowed
      ? Math.min(v.qty, Math.max(1, Math.round(q.capacity * Math.min(1, b.merit * 0.88))))
      : 0;
    const take = Math.min(b.limit, repeat, room[v.market][l.audience]);
    b.fill = take;
    room[v.market][l.audience] -= take;
    if (l.model === 1) c.subscribers[b.key] = 0;
  }
  for (let i = 0; i < 42; i++) {
    let trading = false;
    for (const b of books) {
      const { v, l } = b;
      if (b.fill >= b.limit || !room[v.market][l.audience]) continue;
      b.fill++;
      room[v.market][l.audience]--;
      trading = true;
    }
    if (!trading) break;
  }
  for (const b of books) {
    const { v, c, l, q, fill, key } = b;
    const revenue = q.net * fill;
    c.cash += revenue;
    c.today += revenue;
    c.sold += fill;
    c.served[v.market] += fill;
    c.service = (c.service ?? 0) + fill * (Math.min(2, l.hours) + (room[v.market][l.audience] === 0 ? 2 : 0));
    c.rep = n(c.rep + (fill === v.qty ? 1 : fill === 0 ? -2 : 0), 0, 100);
    if (l.model === 1) c.subscribers[key] = Math.floor(fill * 0.7);
    if (c.contract?.city === v.market && c.contract.audience === l.audience) c.contract.progress += fill;
    if (c.human) {
      const failure =
        l.price > q.ceiling
          ? " Above the legal price ceiling."
          : l.price > q.fair * 1.48
            ? " Buyers refused the price."
            : fill < v.qty
              ? " Other offers took the remaining demand."
              : "";
      record(
        c,
        w,
        0,
        (v.wholesale ? "Resold " : "Sold ") + fill + " of " + v.qty + " · " + nameOf(v.market),
        l.idea +
          " earned " +
          revenue +
          " after levy. Lot cost " +
          v.cost * v.qty +
          "." +
          failure +
          (fill < v.qty ? " Unsold work expired." : ""),
      );
    }
  }
  w.lastSales = matrix((i, j) => w.demand[i][j] - room[i][j]);
}
function honour(w, c) {
  if (c.contract) {
    const job = c.contract;
    if (job.progress >= job.units) {
      c.cash += job.award;
      c.today += job.award;
      c.recognition += 60;
      record(c, w, 2, "Tender won", "The city paid " + job.award + " credits. We earned 60 standing points.");
      headline(
        w,
        c.name + " won the " + nameOf(job.city) + " tender",
        job.units + " orders fulfilled for " + groups[job.audience].toLowerCase() + ".",
      );
      c.contract = null;
    } else if (job.until <= w.day) {
      record(
        c,
        w,
        2,
        "Tender closed",
        "We met " + job.progress + " of " + job.units + " orders. No bonus this round.",
      );
      c.contract = null;
    }
  }
  c.transferSurplus = (c.transferSurplus ?? 0) + (c.pendingSurplus ?? 0);
  c.pendingSurplus = 0;
  c.profit += c.today;
  c.history.push({ day: w.day, net: c.today, cash: c.cash, sold: c.sold });
  const badges = [
    ["First sale", c.sold > 0],
    ["Trading partners", c.deals >= 1],
    ["Three shores", c.served.filter(Boolean).length >= 3],
    ["Full circle", c.served.every(Boolean)],
    ["Century", c.sold >= 100],
    ["Builder", c.sites.length >= 3],
    ["Civic trust", c.recognition > 0],
    ["Weatherproof", w.climate === 3 && c.today > 0],
    ["Five strong", c.history.length >= 5 && c.history.slice(-5).every((r) => r.net > 0)],
  ];
  for (const [label, earned] of badges)
    if (earned && !c.badges.includes(label)) {
      c.badges.push(label);
      if (c.human) record(c, w, 2, "Milestone · " + label, "Earned on day " + w.day + ".");
    }
  if (c.human)
    record(
      c,
      w,
      2,
      "Day " + w.day + " closed at " + (c.today >= 0 ? "+" : "") + c.today,
      "Cash " +
        c.cash +
        " · " +
        c.sold +
        " customers served so far." +
        (c.cash - c.reserve < wages(c) + 30 ? " We need more working capital or a lower reserve." : ""),
    );
  c.used = 0;
  c.today = 0;
}
function manageBot(w, c) {
  if (c.cash < 85) {
    c.cash += 200;
    c.rescues++;
  }
  if (c.cash >= levelCost(c) + 145 && c.level < 4 && w.day % 7 === 0 && w.day <= 49) {
    spend(c, levelCost(c));
    c.level++;
  }
  const line = c.lines[0];
  if (!w.deals.some((d) => d.seller === c.id)) {
    line.quantity = Math.min(Math.floor(capacity(c) / line.hours), 10);
    const q = quote(w, c, line);
    line.price = Math.min(q.ceiling, Math.round(q.fair * (0.9 + random(w) * 0.18)));
    if (c.history.length > 2 && c.history.slice(-2).every((v) => v.net <= 0))
      line.market = Math.floor(random(w) * 5);
  }
  if (
    !c.contract &&
    w.day === w.tender.from &&
    line.audience === w.tender.audience &&
    line.market === w.tender.city
  )
    c.contract = { ...w.tender, progress: 0 };
}
export function advance(w) {
  requireRule(w.day <= 60, "The season is over.");
  for (const c of w.firms) {
    if (!c.human) manageBot(w, c);
    operate(w, c);
  }
  clear(w);
  for (const c of w.firms) honour(w, c);
  w.deals = w.deals.filter((d) => d.expires > w.day);
  w.day++;
  if (w.day <= 60) open(w);
}
function listing(c) {
  const { id, name, human, home, sites, rep, guild, sold, started, badges, lines, level } = c;
  return {
    id,
    name,
    human,
    home,
    sites,
    rep,
    guild,
    sold,
    started,
    badges,
    lines,
    level,
    score: points(c),
    hours: capacity(c) - c.used,
  };
}
export function podium(w) {
  return w.firms
    .map(listing)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, 5)
    .map(({ id, name, human, score }) => ({ id, name, human, score }));
}
function allianceStandings(firms) {
  return guilds
    .map((name, i) => ({
      name,
      id: i,
      members: firms.filter((f) => f.guild === i).length,
      score: sum(firms.filter((f) => f.guild === i).slice(0, 5), (f) => f.score),
    }))
    .sort((a, b) => b.score - a.score);
}
export function winningAlliance(w) {
  const ranked = w.firms.map(listing).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return allianceStandings(ranked)[0];
}
export function snapshot(w, me) {
  const { day, regime, climate, phase, prices, shortage, rush, demand, crowd, tender, news, season } = w;
  const firms = w.firms.map(listing).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const publicShips = w.cargo
    .map((v) => ({ from: v.from, to: v.market, progress: (day - v.created) / (v.arrive - v.created + 1) }))
    .slice(-28);
  const c = find(w, me);
  let hours = c ? capacity(c) - c.used : 0,
    budget = c ? c.cash - wages(c) - c.reserve : 0;
  const company = c
    ? {
        ...c,
        challenge: challengeView(w, c),
        cup: cupView(w, c),
        subscribers: undefined,
        plans: c.lines.map((l) => {
          const p = decision(w, c, l, hours, budget);
          hours -= p.qty * l.hours;
          budget -= p.qty * p.cost;
          return p;
        }),
        score: points(c),
      }
    : null;
  return {
    day,
    regime,
    climate,
    phase,
    prices,
    shortage,
    rush,
    demand,
    crowd,
    tender,
    news,
    season,
    firms,
    company,
    jobs: w.jobs,
    story: day === 1 ? epochs[regime].intro : dayNews[climate][1],
    publicShips,
    deals: me
      ? w.deals.filter((d) => d.buyer === me || d.seller === me).map(({ terms, ...rest }) => rest)
      : [],
    cargo: me ? w.cargo.filter((v) => v.id === me) : [],
    alliances: allianceStandings(firms),
  };
}
