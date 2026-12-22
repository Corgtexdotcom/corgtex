import { cupBoard } from "./cup-board.mjs";
import { atlas } from "./atlas.mjs";
import { city } from "./city.mjs";
import { icons } from "./icons.mjs";
import { portrait } from "./portraits.mjs";
import {
  decision,
  cities,
  epochs,
  styles,
  goals,
  climateNames,
  n,
  nameOf,
  businessTypes,
  groups,
  material,
  lab,
  wages,
  capacity,
  infer,
  anchor,
  quote,
  levelCost,
  branches,
  guilds,
  colors,
} from "./catalog.mjs";
const $ = (s) => document.querySelector(s),
  el = (id) => document.getElementById(id);
const h = (v) =>
  String(v ?? "").replace(
    /[<>&"']/g,
    (x) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[x],
  );
const icon = (k) => icons[k] || "",
  fmt = (v) => Number(v).toLocaleString("en-US"),
  num = (v) => (v > 0 ? "+" + fmt(v) : fmt(v));
const money = (v) => '<span class="cash">' + icon("Coins") + fmt(v) + "</span>";
const b = (text, action, symbol = "", cls = "btn", disabled = false) =>
  `<button type="button" class="${cls}" data-a="${h(action)}" ${disabled ? "disabled" : ""}>${icon(symbol)}${h(text)}</button>`;
const mark = (text, t = "") => `<span class="tag ${t}">${h(text)}</span>`;
const field = (title, name, value, extra = "") =>
  `<label>${h(title)}<input name="${name}" value="${h(value)}" ${extra}></label>`;
const options = (arr, i) =>
  arr.map((v, k) => `<option value="${k}" ${k === i ? "selected" : ""}>${h(v)}</option>`).join("");
const select = (title, name, arr, i) =>
  `<label>${h(title)}<select name="${name}">${options(arr, i)}</select></label>`;
const line = (title, detail, right = "") =>
  `<div class="row"><div><strong>${h(title)}</strong>${detail ? "<small>" + h(detail) + "</small>" : ""}</div>${right}</div>`;
const lead = (label, title, s = "") =>
  `<div class="heading"><div class="eyebrow">${h(label)}</div><h2>${h(title)}</h2>${s ? "<p>" + h(s) + "</p>" : ""}</div>`;
const empty = (s) => '<p class="empty">' + h(s) + "</p>";
const endButton = (s) => `<button type="submit" class="primary wide">${h(s)}${icon("ArrowRight")}</button>`;
const paths = [
  ["Today", "Sun"],
  ["World", "Map"],
  ["Company", "BriefcaseBusiness"],
  ["Team", "Users"],
  ["Market", "Store"],
  ["Agreements", "Handshake"],
  ["Standings", "Trophy"],
];
const labels = ["Customers", "Supply", "Operations"];
const places = ["Anchor", "Sprout", "Mountain", "Sun", "Zap"];
const phone = () => matchMedia("(max-width: 760px)").matches;
const drawID = () =>
  crypto.randomUUID?.() ||
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (x) => x.toString(16)).join("-");
const defaultDraft = () => ({ name: "", idea: "", home: 0, style: 1, goal: 0 });
let state,
  w,
  c,
  page = "Today",
  selection = 0,
  draft = defaultDraft(),
  modal = "",
  scene = "atlas",
  talker = 0,
  notes = [],
  busy = false,
  wait = false,
  offset = 0,
  unread = false,
  loading = false,
  lastMap = "",
  lastNotice,
  unsure,
  failed = false;
const frame = () => epochs[w.regime],
  myRank = () => w.firms.findIndex((f) => f.id === c.id) + 1;
const getFirm = (id) => w.firms.find((v) => v.id === id);
const heading = (name, sub) =>
  `<div class="heading"><div class="eyebrow">${h(sub)}</div><h2 id="heading">${h(name)}</h2></div>`;
const submitters = {};
const params = new URLSearchParams(location.search);
let practiceMode = params.get("practice") === "1";
function rival() {
  if (!state.shared || Number(params.get("season")) !== state.season) return null;
  const other = getFirm(params.get("rival"));
  return other?.human && other.id !== c?.id ? other : null;
}
function invite() {
  const link = new URL("/game", location.origin);
  if (c && state.shared) {
    link.searchParams.set("season", state.season);
    link.searchParams.set("rival", c.id);
  }
  return link.href;
}
function people() {
  const live = state.shared;
  sheet(
    live ? "Bring a rival" : "Practice market",
    live ? "One market · Day " + w.day + " of 60" : "Only on this device",
    `<div class="stack">
  ${
    live
      ? `<p>Invite a friend to trade with you or race you up the standings. They join this season with their own company and 600 credits.</p>
   <label>Invitation link<input id="invitation" readonly value="${h(invite())}"></label>${b("Copy invitation", "copy", "UserRoundPlus", "primary wide")}
   ${c ? `<section class="soft"><h3>Your company is saved</h3><p>This browser holds your seat. Get a private code before you switch devices or clear cookies.</p>${b("Get recovery code", "backup", "", "btn wide")}</section>` : b("Recover a company", "recover", "", "btn wide")}
   <section><h3>Player companies</h3>${table(w.firms.filter((f) => f.human)) || empty("Be the first to open a company.")}</section>
   <a class="returnLink" href="/game?practice=1">Play a faster practice season</a>`
      : `<p>Run through the season against simulated firms. You choose when each day ends. Your results stay separate from the shared standings.</p>
  <a class="primary wide" href="/game">Check the live league</a>`
  }
  <a class="returnLink" href="/">Back to Corgtex</a></div>`,
    "people",
  );
}
async function backup() {
  if (wait) return;
  wait = true;
  try {
    const { code } = await call("backup", { season: state.season });
    if (modal && !["people", "help"].includes(modal)) return;
    sheet(
      "Keep this private",
      "One use · This season",
      `<p>Anyone with this code can move the company. Store it somewhere safe. Using it signs out the old browser. Requesting another code replaces this one.</p><label>Recovery code<input id="invitation" readonly value="${h(code)}" autocomplete="off" spellcheck="false"></label>${b("Copy private code", "copy", "", "primary wide")}<p>On the other device, go to /game and select Recover a company.</p>`,
      "backup",
    );
  } catch (e) {
    if (modal) el("problem").textContent = e.message;
    else toast(e.message, true);
  } finally {
    wait = false;
  }
}
async function recover({ code }) {
  if (wait) return;
  wait = true;
  try {
    const data = await call("recover", { season: state.season, code });
    closeSheet();
    apply(data, true);
    go("Today");
    toast("Company recovered. This is now your active browser.");
  } catch (e) {
    if (modal) el("problem").textContent = e.message;
    else toast(e.message, true);
  } finally {
    wait = false;
  }
}
const ideas = [
  "Coffee roastery",
  "Custom furniture",
  "Mobile software subscription",
  "School tutoring",
  "Courier service",
  "Freelancer marketplace",
  "Dental studio",
  "Wholesale shop",
];
function surprise() {
  const pick = (items) => items[Math.floor(Math.random() * items.length)];
  const adjective = pick([
    "Bright",
    "Wild",
    "North",
    "Tidal",
    "Golden",
    "Silver",
    "First",
    "Velvet",
    "Blue",
    "Red",
    "Little",
    "Copper",
    "Fast",
  ]);
  const noun = pick([
    "Finch",
    "Kite",
    "Arrow",
    "Comet",
    "Wren",
    "Otter",
    "Pine",
    "Cloud",
    "Fern",
    "Cove",
    "Spark",
    "Beam",
    "Orchid",
    "Lotus",
  ]);
  draft.name = adjective + " " + noun;
  if (w.firms.some((f) => f.name === draft.name))
    draft.name += " " + (w.firms.filter((f) => f.human).length + 1);
  draft.idea = pick(ideas.filter((x) => x !== draft.idea));
  render();
}
function cupLabel() {
  const { result, opponent, turn } = c.cup;
  if (result) return "Port Cup · " + (result.won ? "Victory" : "Results") + " · +" + result.payout;
  return (turn ? "Resume against " : "Play against ") + opponent.name;
}
function openCup() {
  const { result, turn } = c.cup;
  let title = "Win two ports";
  if (result) title = !result.won ? "Rival takes the cup" : result.claimed.length === 3 ? "Clean sweep!" : "The cup is yours!";
  sheet(
    title,
    "Port Cup · Day " + w.day + (result ? " · Final" : " · Play " + (turn + 1) + " of 3"),
    cupBoard(c.cup, state.shared, c.challenge?.status === "open"),
    "cup",
  );
  // Replacing a dialog's contents removes the focused play. Announce the next round.
  const heading = el("heading");
  heading.tabIndex = -1;
  heading.setAttribute("aria-label", el("sheet").querySelector(".eyebrow").textContent + ". " + title);
  heading.focus({ preventScroll: true });
}
function challengeCard() {
  const job = c.challenge;
  if (!job) return "";
  if (job.status === "open") {
    return `<section class="offer personal"><div class="eyebrow">${icon("Handshake")} ${job.round ? "Counteroffer received" : "A buyer is waiting"}</div>
   <h3>${h(job.buyer)} wants ${job.offer.units}</h3><p>${h(job.product)} · ${job.offer.hours}h of work · +${job.offer.gain} profit</p>
   ${b(job.round ? "Continue negotiating" : "Hear the offer", "bargain", "ArrowUpRight", "dark wide")}</section>`;
  }
  return `<section class="soft win">${line(job.status === "delivered" ? "Deal won · +" + job.offer.gain + " credits" : "You saved the production hours", job.buyer + " · " + job.product, icon(job.status === "delivered" ? "Trophy" : "Handshake"))}
 ${state.shared ? b("Challenge a friend", "people", "UserRoundPlus", "bare") : ""}</section>`;
}
let activeOffer;
function bargain() {
  const job = c.challenge;
  if (!job || job.status !== "open") return;
  activeOffer = { day: job.day, revision: job.revision };
  const terms = job.offer;
  sheet(
    job.buyer,
    "Personal order · " + (job.round === 2 ? "Final offer" : "Offer " + (job.round + 1) + " of 3"),
    `<div class="bargain">
   <div class="buyerSpeech"><span>${icon("Handshake")}</span><p>“${h(job.line)}”</p></div>
   <div class="dealTicket"><div class="eyebrow">${h(nameOf(c.home))} · ${terms.units} × ${h(job.product)}</div>
   <div class="metrics"><div><small>Profit</small><b>+${terms.gain}</b></div><div><small>Work left</small><b>${terms.hours}h</b></div><div><small>Reputation</small><b>+${terms.rep}</b></div></div>
   <small>${terms.cost} upfront, reimbursed on delivery · ${capacity(c) - c.used}h available</small></div>
   ${b("Shake hands · Earn " + terms.gain, "deal:lock", "Check", "primary wide", !job.canLock)}
   ${job.lockReason ? `<small>${h(job.lockReason)}</small>` : ""}
   ${job.choices.length ? `<p class="counterLabel">Or spend one hour to counter</p>` : `<small>That’s their final offer. Deliver now or save the hours for your team.</small>`}
   ${job.choices
     .map(
       (v) => `<button type="button" class="counter" data-a="deal:${v.id}" ${v.available ? "" : "disabled"}>
    <span>${icon(v.id === "margin" ? "Coins" : "Users")}</span><span><strong>${h(v.label)}</strong><small>${v.available ? `${v.offer.units} units · ${v.additionalHours}h incl. talks · +${v.offer.rep} reputation` : h(v.reason)}</small></span>
    <b>+${v.offer.gain}</b></button>`,
     )
     .join("")}
   ${b("Walk away for today", "deal:walk", "", "bare wide")}</div>`,
    "bargain",
  );
}
function celebrate(oldRank, before, beforeRep) {
  const job = c.challenge,
    places = oldRank - myRank();
  sheet(
    "You closed the deal!",
    "Order delivered · " + nameOf(c.home),
    `<div class="stack"><div class="victory">
   ${icon("Trophy")}<strong>+${job.offer.gain} credits</strong><p>${h(job.buyer)} bought ${job.offer.units} × ${h(job.product)}.</p></div>
   ${line("Cash", fmt(before) + " → " + fmt(c.cash), mark("+" + (c.rep - beforeRep) + " reputation"))}
   ${line("League position", "#" + oldRank + " → #" + myRank() + " of " + w.firms.length, mark(places > 0 ? "Up " + places : "Holding steady", "gold"))}
   <p>${capacity(c) - c.used} hours left today. What should the team do with them?</p>
   ${!c.cup.result ? b(cupLabel(), "cup", "Trophy", "primary wide") : ""}
   ${b("Compare team strategies", "policy", "Users", "btn wide")}
   ${state.shared ? b("Challenge a friend", "people", "UserRoundPlus", "btn wide") : b("See today’s results", "advance", "ArrowRight", "btn wide")}
   ${b("Back to my company", "nav:Today", "", "bare")}</div>`,
    "won",
  );
}

function toast(text, bad = false) {
  clearTimeout(lastNotice);
  const e = el("toast");
  e.textContent = text;
  e.hidden = false;
  e.className = bad ? "bad" : "";
  lastNotice = setTimeout(() => {
    e.hidden = true;
  }, 4800);
}
function sheet(title, eyebrow, html, kind, fn) {
  const e = el("sheet");
  modal = kind;
  submitters.current = fn;
  e.innerHTML = `<div class="modalhead">${heading(title, eyebrow)}<button type="button" class="close" aria-label="Close" data-a="close">${icon("X")}</button></div>
 <div id="inside">${fn ? '<form id="editor" class="stack">' + html + "</form>" : html}</div><div id="problem" role="alert"></div>`;
  if (!e.open) e.showModal();
  e.scrollTop = 0;
}
function closeSheet() {
  el("sheet").close();
  modal = "";
}
async function call(route, payload) {
  if (practiceMode) {
    const { practice } = await import("./practice.mjs");
    return practice(route, payload);
  }
  const res = await fetch(
    "/api/game/" + route,
    payload
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(40000),
        }
      : { cache: "no-store", signal: AbortSignal.timeout(8000) },
  );
  const data = await res.json();
  // Only open practice for a fresh visitor. A league action must never
  // silently fall back to a local save when a shared write is uncertain.
  if (!state && route === "state" && res.status === 503 && data.practiceAvailable === true) {
    practiceMode = true;
    const { practice } = await import("./practice.mjs");
    return practice("state");
  }
  if (!res.ok)
    throw Object.assign(Error(data.error || "The host could not confirm this."), {
      known: true,
      status: res.status,
    });
  return data;
}
function apply(data, force = false) {
  if (state && data.revision < state.revision) return;
  const prev = state;
  offset = data.now - Date.now();
  const reset = prev && prev.season !== data.season;
  if (reset || (prev?.me && !data.me)) {
    draft = defaultDraft();
    page = "Today";
    selection = 0;
    notes = [];
    scene = "atlas";
    closeSheet();
    toast(reset ? "New season. The last champions are in Standings." : "Your seat moved to another browser.");
  }
  const joined = data.me && data.me !== prev?.me;
  const changed =
    !prev || prev.me !== data.me || data.revision !== prev.revision || data.ai !== prev.ai || !!joined;
  state = data;
  w = data.world;
  c = w.company;
  if (joined) {
    selection = c.home;
    page = "Today";
    scene = "atlas";
  }
  if (!changed && !force) return;
  if (!prev || reset || joined || force) {
    render();
    return;
  }
  if (modal || document.activeElement?.matches("input,select,textarea") || wait) {
    unread = true;
    renderTop();
    return;
  }
  render();
}
async function poll() {
  if (loading || busy || document.hidden) return;
  loading = true;
  try {
    const data = await call("state");
    const was = failed;
    failed = false;
    apply(data, was);
    if (was) toast("Reconnected to the shared world.");
  } catch {
    failed = true;
    if (!state)
      el("panel").innerHTML =
        lead(
          "Market Day",
          "The league is offline",
          "Your saved deals are separate from practice. Try again or run a fast season against AI firms on this device.",
        ) +
        b("Reconnect", "sync", "RefreshCw") +
        '<a class="primary wide" href="/game?practice=1">Play a practice season</a>';
    else el("connection").textContent = "Reconnecting…";
  } finally {
    loading = false;
  }
}
async function send(action, next) {
  if (busy) return;
  const oldRank = c ? myRank() : 0,
    before = c?.cash,
    beforeRep = c?.rep;
  const body =
    unsure && JSON.stringify(action) === JSON.stringify(unsure.action)
      ? unsure
      : { action, requestId: drawID(), season: state.season, day: w.day, turn: state.turn };
  busy = true;
  document.body.classList.add("busy");
  try {
    const data = await call("action", body);
    unsure = null;
    closeSheet();
    apply(data, true);
    if (c && (action.type === "cup" || next === "cup")) {
      openCup();
      if (action.type === "cup" && c.cup.result?.won) confetti();
      return;
    }
    if (action.type === "challenge" && action.decision !== "walk") {
      if (action.decision === "lock") {
        celebrate(oldRank, before, beforeRep);
        confetti();
      } else bargain();
      return;
    }
    if (action.type !== "found") toast(data.message);
    if (action.type === "express") confetti();
    if (action.type === "advance" && c) go("Today");
    if (action.type === "found") {
      if (phone()) el("panel").scrollIntoView({ block: "start" });
      else window.scrollTo({ top: 0 });
      bargain();
    }
  } catch (err) {
    if (err.known) unsure = null;
    else unsure = body;
    const msg = err.known ? err.message : "No receipt yet. Check the world or retry this same action.";
    if (modal) el("problem").textContent = msg;
    else toast(msg, true);
    if (err.status === 409) {
      unread = true;
      setTimeout(poll, 50);
    }
  } finally {
    busy = false;
    document.body.classList.remove("busy");
  }
}
function confetti() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (let i = 0; i < 23; i++) {
    const d = document.createElement("i");
    d.className = "confetti";
    d.style.background = ["#ffcb64", "#087665", "#ef754b", "#76d2cc"][i % 4];
    d.style.left = Math.random() * 100 + "%";
    d.style.animationDelay = Math.random() * 0.45 + "s";
    document.body.append(d);
    setTimeout(() => d.remove(), 2300);
  }
}
function clock() {
  if (!state || !state.shared) return;
  const left = Math.max(0, Math.ceil((state.nextAt - Date.now() - offset) / 1000)),
    str =
      left > 3599
        ? Math.floor(left / 3600) + "h " + (Math.floor(left / 60) % 60) + "m"
        : Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0");
  for (const e of document.querySelectorAll("[data-clock]")) e.textContent = str;
  if (left === 0 && !failed) poll();
}
function renderTop() {
  const players = w.firms.filter((f) => f.human).length;
  el("top").innerHTML =
    `<div class="navwrap"><button type="button" class="brand" data-a="home"><span class="flag">${icon("Sailboat")}</span>Market Day</button>
 ${c ? '<nav aria-label="Company">' + paths.map(([p, k]) => `<button type="button" data-a="nav:${p}" ${page === p ? 'aria-current="page"' : ""}>${icon(k)}${p}${p === "Agreements" && w.deals.some((d) => d.to === c.id) ? '<i class="dot"></i>' : ""}</button>`).join("") + "</nav>" : '<div class="league"><i></i> Common Seas <span> / </span> ' + (state.shared ? "Shared world" : "Practice") + "</div>"}
 <div class="tools">${c ? `<button class="balance" data-a="nav:Company" title="View company">${money(c.cash)}</button>` : b("Standings", "archive", "Trophy", "bare white")}
 <button type="button" aria-label="How to play" class="round" data-a="help">${icon("CircleHelp")}</button></div></div>`;
  el("mast").innerHTML =
    `<div class="title"><div class="eyebrow"><span class="season">Season ${String(state.season).padStart(2, "0")}</span>${frame().year} · ${frame().theme}</div><h1>${frame().name}</h1></div>
 <div class="mast-info"><button data-a="people" class="players" id="connection">${icon("UsersRound")}${players} player${players === 1 ? "" : "s"} · ${w.firms.length - players} AI</button>
 <button data-a="rules" class="clock"><span>Day ${w.day}<em> / 60</em></span><small>${state.daySeconds === 86400 ? "Next close" : "Fast preview"} · <b data-clock></b></small><i><u style="width:${Math.max(2, (w.day / 60) * 100)}%"></u></i></button></div>`;
  el("foot").innerHTML =
    `<span>${icon("Radio")} ${state.shared ? "Shared league · Saved online" : state.storage === "memory" ? "Practice · This tab only" : "Practice · Saved on this device"}</span><div>${b("Season rules", "rules", "BookOpen", "bare")}${b(state.shared ? "Invite a player" : "About practice", "people", "UserRoundPlus", "bare")}<a href="/" class="returnLink">Corgtex</a></div>`;
  if (!state.shared) {
    el("mast").querySelector(".clock small").textContent = "Practice · Your pace";
    el("mast").querySelector(".season").textContent = "Practice";
  }
  if (c && page === "Today" && c.cup.turn && !c.cup.result) {
    el("mast").insertAdjacentHTML("beforeend", b("Resume Port Cup · Play " + (c.cup.turn + 1) + " of 3", "cup", "Trophy", "cup-quick"));
  }
  if (!c && !state.shared && !state.storageNotice) {
    el("mast").insertAdjacentHTML("beforeend", `<button class="cup-quick" type="button" data-a="quickCup">
      <span>${icon("Trophy")}</span><span><b>Play the Port Cup</b><small>Start as Swift Sail · Courier service</small></span>${icon("ArrowRight")}</button>`);
  }
  clock();
}
function renderMap() {
  const l = c?.lines[0],
    home = c?.home ?? draft.home;
  const key = JSON.stringify([
    scene,
    selection,
    home,
    l?.source,
    l?.market,
    c?.sites,
    el("map").clientWidth < 610,
    w.day,
    c?.level,
    c?.badges.length,
  ]);
  if (lastMap === key) return;
  lastMap = key;
  const site = scene === "city";
  el("map").innerHTML =
    `<div class="mapbar"><span>${icon(site ? "Building2" : "Globe2")}${site ? h(nameOf(selection)) : "Common Seas"}</span>
 <div>${b("Atlas", "atlas", "Map", site ? "mapBtn" : "mapBtn on")}${b("City", "city", "Building2", site ? "mapBtn on" : "mapBtn")}</div></div>
 <div class="art ${site ? "town" : ""}">${site ? city({ level: 1 + (c?.level || 0), traffic: 1, industry: l && l.input === 0 ? "makers" : "service", active: "hq", landmarks: [] }) : atlas({ home, selected: selection, source: l?.source ?? home, market: l?.market ?? home, offices: c?.sites || [], traffic: w.publicShips, compact: el("map").clientWidth < 610 })}</div>`;
}
function broadcast() {
  const pop = w.rush,
    pressed = w.jobs.find((j) => j.city === selection);
  const report = `<button class="wire" data-a="news"><span class="bullet">${icon("Megaphone")}</span><span><small>${climateNames[w.climate]} · Market wire</small><strong>${groups[pop.audience]} in ${nameOf(pop.city)} are buying more today.</strong></span>${icon("ChevronRight")}</button>`;
  if (!c)
    return (
      report + `<section class="introcopy"><h3>The season so far</h3><p>${h(frame().intro)}</p></section>`
    );
  const job = c.sites.map((i) => w.jobs[i]).find((j) => !j.winner);
  const cards = `<div class="belowGrid"><button class="tile" data-a="express"><span class="bullet gold">${icon("Zap")}</span><span><small>Same-day jobs</small><strong>${c.expressDay === w.day ? "Your order is in" : job ? nameOf(job.city) + " · +" + job.units * job.bonus + " credits" : "See the board"}</strong></span>${icon("ChevronRight")}</button>
 <button class="tile" data-a="nav:Standings"><span class="bullet lilac">${icon("Trophy")}</span><span><small>Company rank</small><strong>#${myRank()} of ${w.firms.length} · ${fmt(c.score)} pts</strong></span>${icon("ChevronRight")}</button></div>`;
  return report + cards;
}
function render() {
  if (!state) return;
  unread = false;
  const prev = el("panel").scrollTop;
  renderTop();
  renderMap();
  el("below").innerHTML = broadcast();
  el("panel").innerHTML = c
    ? {
        Today: today,
        World: worldPanel,
        Company: company,
        Team: team,
        Market: market,
        Agreements: agreements,
        Standings: ranks,
      }[page]()
    : onboarding();
  el("panel").scrollTop = prev;
  if (!c) syncDraft();
}
function go(p) {
  if (!c) {
    if (p === "Standings") archive();
    return;
  }
  closeSheet();
  page = p;
  if (p !== "World") scene = "atlas";
  render();
  el("panel").scrollTop = 0;
  if (phone() && p !== "World") el("panel").scrollIntoView({ block: "start" });
  else if (phone()) el("mast").scrollIntoView({ block: "start" });
}
function onboarding() {
  return `<div class="stack">${lead(state.shared ? "60 days · Multiplayer" : "Practice · Play at your pace", "Win your first deal", rival() ? rival().name + " invited you. Start a company to trade or compete." : state.shared ? "Pick a business. A buyer is waiting, and your team will keep working while you’re away." : "Build against AI rivals. You choose when to end each day.")}
 ${state.shared && w.firms.length >= 100 ? '<p class="offer">This season is full. Play practice or follow the standings.</p>' : ""}
 ${state.storageNotice ? '<p class="offer">' + h(state.storageNotice) + "</p>" : ""}
 <div class="wrap">${b("Surprise me", "surprise", "Sparkles", "chip")}${state.shared ? b("Recover a company", "recover", "", "bare") : '<a class="returnLink" href="/game">Check live league</a>'}</div>
 <form id="found" class="stack">
 ${field("Company name", "name", draft.name, 'required minlength="2" maxlength="28" placeholder="e.g. Wild Current" autocomplete="off"')}
 ${field("What will you sell?", "idea", draft.idea, 'required minlength="2" maxlength="66" placeholder="e.g. Bike repairs for hotels" autocomplete="off"')}
 <div id="suggestion" class="hint"></div>
 <div class="homepick">${icon(places[draft.home])}<div><small>Home city · choose on map</small><strong>${nameOf(draft.home)}</strong><small>${cities[draft.home].perk}</small></div>${b("Change", "pickHome", "", "bare")}</div>
 <fieldset><legend>How should your team work?</legend><div class="seg">${styles.map((s, i) => `<button type="button" data-a="style:${i}" aria-pressed="${draft.style === i}">${s.name}</button>`).join("")}</div><p class="hint">${styles[draft.style].desc}</p></fieldset>
 ${endButton("Meet my first buyer")}
 <small class="legal">${state.shared ? "Company names and offers are public. Use fictional details." : "Practice stays on this browser."} 600 starting credits · No real money</small>
 </form></div>`;
}
function syncDraft() {
  const f = el("found");
  if (!f) return;
  draft.name = f.elements.name.value;
  draft.idea = f.elements.idea.value;
  const l = infer(draft.idea);
  el("suggestion").textContent =
    draft.idea.length > 1
      ? businessTypes[l.model] + " · " + material[l.input] + " · " + groups[l.audience] + " · Editable"
      : "Try any idea, from a bakery to a software exchange.";
}
const message = (i, t, detail) =>
  `<div class="person">${portrait(i)}<div><strong>${h(t)}</strong><small>${h(detail)}</small></div></div>`;
const activity = (count = 4) =>
  c.log
    .slice(0, count)
    .map((e) => message(e.who, e.title, "Day " + e.day + " · " + e.text))
    .join("");
function today() {
  const l = c.lines[0],
    p = c.plans[0],
    last = c.history.at(-1);
  const express = w.jobs
    .filter((j) => !j.winner && c.sites.includes(j.city) && c.expressDay !== w.day)
    .sort((a, b) => b.units * b.bonus - a.units * a.bonus)[0];
  const flag = p.market !== l.market || p.price !== l.price || p.qty !== l.quantity;
  return `<div class="stack">${lead("Today · " + styles[c.style].name + " team", c.name)}
 <div class="metrics">${[
   ["Cash", fmt(c.cash)],
   ["Last close", last ? num(last.net) : "—"],
   ["Sold", fmt(c.sold)],
 ]
   .map(([k, v]) => `<div><small>${k}</small><b>${v}</b></div>`)
   .join("")}</div>
 ${!state.shared ? b("Close day " + w.day + " & see results", "advance", "ArrowRight", "dark wide") : ""}
 ${rival() ? b("Trade with " + rival().name, "firm:" + rival().id, "Handshake", "btn wide") : ""}
 <section class="cup-invite">
   <div class="eyebrow">${icon("Flag")} Port Cup · ${c.cup.flags.length}/5 flags</div>
   <p>${c.cup.result ? (w.day === 60 ? "Final match of the season." : "Another match opens after the daily close.") : "Win two ports in three plays. Earn up to 35 credits."}</p>
   ${b(cupLabel(), "cup", "Trophy", "dark wide")}
 </section>
 ${challengeCard()}
 ${state.shared ? '<div class="wrap">' + b("Invite a rival", "people", "UserRoundPlus", "bare") + b("Save recovery code", "backup", "", "bare") + "</div>" : ""}
 ${c.cash < 85 ? b("Get 200 emergency credits", "rescue", "LifeBuoy", "warn wide") : ""}
 ${express ? `<div class="offer"><div class="eyebrow">${icon("Zap")} Order available</div><h3>${nameOf(express.city)} needs ${express.units} now</h3><p>Produce locally for a guaranteed ${express.units * express.bonus} credits in profit. First firm to accept wins.</p>${b("See the order", "express", "ArrowUpRight", "dark wide")}</div>` : ""}
 <section><div class="row"><h3>At the next close</h3>${b("Edit", "edit:0", "Pencil", "bare")}</div>
 <div class="soft"><strong>${h(l.idea)}</strong>${line(nameOf(l.source) + " → " + nameOf(p.market), p.qty + " × " + p.price + " credits · " + (p.delay ? p.delay + "d transit" : "same day"), mark(flag ? "Adjusted" : "On brief", flag ? "gold" : ""))}
 ${message(2, "Kit · Operations", p.qty === 0 ? "We’re holding. Check our margins, capacity and cash reserve." : flag ? "We adjusted your brief. Ask what changed before the bell." : "Your brief fits within the hours and cash available.")}
 ${b("Talk to the team", "talk:2", "MessageCircle", "bare")}</div></section>
 ${w.deals.length ? b("Negotiations · " + w.deals.length, "nav:Agreements", "Handshake", "btn wide") : ""}
 <section><h3>From your circles</h3>${activity(4)}${b("All activity", "log", "History", "bare")}</section></div>`;
}

function cityRows(i) {
  const high = Math.max(...w.demand[i]);
  return groups
    .map(
      (v, j) =>
        `<div class="meter"><span>${v}</span><i><u style="width:${(w.demand[i][j] * 100) / high}%"></u></i><b>${w.demand[i][j]}</b><em>${w.crowd[i][j]} firms</em></div>`,
    )
    .join("");
}
function worldPanel() {
  const i = selection,
    ct = cities[i],
    local = c.sites.includes(i),
    l = c.lines[0],
    q = quote(w, c, l, i);
  return `<div class="stack">${lead(ct.kind, ct.name, ct.perk + ". " + (local ? "You have a site here." : "You can sell here without opening a site."))}
 <div><h3>Open demand today</h3>${cityRows(i)}</div>
 <section class="soft"><small>From ${nameOf(l.source)} · ${h(l.idea)}</small>${line(num(q.margin) + " per sale", q.delay ? q.delay + " days at sea · " + q.freight + " freight each" : "Same-day delivery", money(q.fair))}
 <p class="hint">The coin shows the typical local price. Your margin assumes a successful sale at ${l.price}.</p>
 ${b(l.market === i ? "Edit this route" : "Sell here", "route:" + i, "Navigation", "primary wide")}</section>
 ${!local ? b("Open a site · " + branches(i), "open:" + i, "Building2", "btn wide", c.cash < branches(i)) : b("Manage production", "nav:Company", "Factory", "btn wide")}
 <section><h3>Local businesses</h3>${firms(
   w.firms.filter((f) => f.sites.includes(i) && f.id !== c.id),
   true,
 )}</section>
 ${b("Follow shipments · " + w.cargo.length, "cargo", "Ship", "bare")}</div>`;
}
function company() {
  return `<div class="stack">${lead(nameOf(c.home) + " · Home port", c.name)}
 <div class="metrics"><div><small>Hours left</small><b>${capacity(c) - c.used}</b></div><div><small>Daily cost</small><b>${wages(c)}</b></div><div><small>Net total</small><b>${num(c.profit + c.today)}</b></div></div>
 <div><h3>Business lines</h3>${c.lines
   .map((l, i) => {
     const p = c.plans[i];
     return `<section class="soft section"><div class="row"><div><small>${businessTypes[l.model]} · ${groups[l.audience]}</small><strong>${h(l.idea)}</strong></div>${b("Edit", "edit:" + i, "Pencil", "bare")}</div>
 <p>${nameOf(l.source)} → ${nameOf(l.market)} · ${l.quantity} at ${l.price} each</p>
 <small>Team plan · ${p.qty} in ${nameOf(p.market)} at ${p.price}. ${p.qty * p.cost} upfront.</small></section>`;
   })
   .join(
     "",
   )}${c.lines.length < 4 ? b("New business line · 65", "edit:" + c.lines.length, "Plus", "btn wide", c.cash < 65) : ""}</div>
 <section><h3>Grow the business</h3>${line("Equipment · " + c.level + "/4", "Four more hours daily", b("Buy · " + levelCost(c), "upgrade", "Plus", "btn", c.level >= 4 || c.cash < levelCost(c)))}
 ${line("Teammates · " + c.hires + "/5", "Five more hours · 12 per day", b("Hire · 110", "hire", "Plus", "btn", c.hires >= 5 || c.cash < 110))}
 ${line("Sites · " + c.sites.length + "/5", c.sites.map(nameOf).join(", "), b("Visit", "nav:World", "Map", "bare"))}</section>
 ${b("Cash history", "books", "ChartSpline", "btn wide")}${b("Follow shipments · " + w.cargo.length, "cargo", "Ship", "btn wide")}</div>`;
}
function team() {
  return `<div class="stack">${lead("Your circles", "Meet the team", "Give them a direction. They manage their own areas at every close.")}
 <div class="soft"><div class="eyebrow">Current mandate</div><h3>${styles[c.style].name} · ${goals[c.goal]}</h3><p>${styles[c.style].desc}</p>
 ${b("Compare leadership styles", "policy", "Settings2", "dark wide")}</div>

 <section>${lab.map((name, i) => `<button class="member" data-a="talk:${i}">${message(i, name + " · " + labels[i], ["Price and customer demand", "Routes, costs and suppliers", "Capacity and reserves"][i])}${icon("ChevronRight")}</button>`).join("")}</section>
 <div class="hint">${h(state.ai)} · Conversations give advice. Your mandate controls what the circles can change.</div>
 ${b("Read the team’s decisions", "log", "NotebookText", "bare")}</div>`;
}
function firms(list, short = false) {
  return (
    list
      .map(
        (f) =>
          `<button type="button" class="firm" data-a="firm:${f.id}"><span class="initial" style="background:${colors[f.home]}">${h(f.name[0].toUpperCase())}</span><span><strong>${h(f.name)} ${mark(f.human ? "Player" : "AI", f.human ? "" : "mute")}</strong><small>${h(f.lines[0].idea)}${short ? "" : " · " + nameOf(f.home)}</small></span>${icon("ChevronRight")}</button>`,
      )
      .join("") || empty("No other companies here yet.")
  );
}
function market() {
  const available = w.firms.filter((f) => f.id !== c.id).sort((a, b) => Number(b.human) - Number(a.human));
  return `<div class="stack">${lead("Wholesale exchange", "Find a partner", "Buy a lot to resell or supply another firm. Negotiate the price before you commit.")}
 ${b("Explore express orders", "express", "Zap", "primary wide")}
 <section><h3>Companies · ${available.length}</h3>${firms(available)}</section></div>`;
}
function agreements() {
  const t = c.contract || w.tender,
    joined = c.contract,
    already = c.lastTender === t.from && !joined;
  return `<div class="stack">${lead("Partners & cities", "Agreements")}
 <section><h3>Negotiations · ${w.deals.length}</h3>${
   w.deals
     .map((d) => {
       const myTurn = d.to === c.id,
         buy = d.buyer === c.id,
         other = getFirm(buy ? d.seller : d.buyer);
       return `<div class="soft section"><small>${myTurn ? "Your move" : "Awaiting reply"} · through day ${d.expires}</small><h3>${buy ? "Buy from" : "Sell to"} ${h(other.name)}</h3>
  <p>${d.units} × ${h(d.product)} at ${d.price} each for ${nameOf(d.market)}. ${buy ? "Resell at " + d.retail + "." : "You cover production and delivery."}</p>
  <div class="wrap">${myTurn ? b("Accept · " + d.units * d.price, "accept:" + d.id + ":" + d.price, "Check", "primary") + b("Counter", "counter:" + d.id, "ArrowRightLeft") : ""}${b(myTurn ? "Decline" : "Withdraw", "cancel:" + d.id, "", "bare")}</div></div>`;
     })
     .join("") || empty("No offers waiting. Pick a company in Market to start a deal.")
 }
 ${b("Meet trading partners", "nav:Market", "Store", "bare")}</section>
 <div class="offer"><div class="eyebrow">City tender · days ${t.from}–${t.until}</div><h3>${groups[t.audience]} in ${nameOf(t.city)}</h3>
 <p>Complete ${t.units} regular sales in this market. Earn ${t.award} credits and 60 points. Express jobs do not count.</p>
 ${joined ? mark(t.progress + " of " + t.units + " fulfilled") : already ? mark("Won this round") : b(w.day === t.until ? "Next tender tomorrow" : "Enter tender", "bid", "Flag", "dark wide", w.day === t.until)}</div>
 <section><h3>Alliances</h3><p>Compete as a group. The top five companies count. Your individual score stays yours.</p>
 ${w.alliances.map((g) => line(g.name, g.members + " firms · " + fmt(g.score) + " points", b(c.guild === g.id ? "Leave" : "Join", "guild:" + (c.guild === g.id ? -1 : g.id), "", c.guild === g.id ? "bare" : "btn"))).join("")}</section></div>`;
}
function table(rows) {
  return rows
    .map(
      (f, i) =>
        `<div class="rank ${c && f.home != null && f.id === c.id ? "me" : ""}"><span class="number">${i < 3 ? icon(i === 0 ? "Crown" : "Medal") : i + 1}</span><div><strong>${h(f.name)} ${f.home != null && f.id === c?.id ? mark("You") : mark(f.human ? "Player" : "AI", "mute")}</strong><small>${f.home == null ? "Season finisher" : nameOf(f.home) + " · " + f.sold + " sold"}</small></div><strong>${fmt(f.score)}</strong></div>`,
    )
    .join("");
}
function ranks() {
  return `<div class="stack">${lead("Day " + w.day + " of 60", "Standings")}
 <div class="soft"><small>Your company</small><h3>#${myRank()} · ${fmt(c.score)} points</h3><div class="wrap">${c.badges.map((v) => mark(v, "gold")).join("") || "<small>Complete a sale to earn your first badge.</small>"}</div>
 ${b("Scoring & seasons", "rules", "CircleHelp", "bare")}</div><section><h3>Alliances</h3>${w.alliances.map((g) => line(g.name, g.members + " members", fmt(g.score))).join("")}</section>
 <section><h3>Company league</h3>${table(w.firms)}</section>${b("Previous seasons", "archive", "History", "bare")}</div>`;
}
function lineModal(i, market) {
  const l = c.lines[i] || { ...infer(""), idea: "", source: c.home, market: c.home };
  sheet(
    i === c.lines.length ? "Start another line" : "Edit the brief",
    "Company · Production",
    field("What you sell", "idea", l.idea, 'required minlength="2" maxlength="66"') +
      `<div class="pair">${select("Business model", "model", businessTypes, l.model)}${select("Sell to", "audience", groups, l.audience)}
 ${select("Main input", "input", material, l.input)}${field("Hours per unit", "hours", l.hours, 'type="number" min="1" max="6" required')}
 <label>Produce in<select name="source">${c.sites.map((k) => `<option value="${k}" ${k === l.source ? "selected" : ""}>${nameOf(k)}</option>`).join("")}</select></label>
 ${select(
   "Sell in",
   "market",
   cities.map((v) => v.name),
   market ?? l.market,
 )}
 ${field("Daily quantity", "quantity", l.quantity, 'type="number" min="0" max="42" required')}${field("Price per sale", "price", l.price, 'type="number" min="1" max="600" required')}</div>
 <div id="calc" class="soft"></div>${endButton(c.lines[i] ? "Save the brief" : "Open for 65 credits")}`,
    "line",
    (data) => send({ type: "line", index: i, line: data }),
  );
  calc();
}
function calc() {
  const l = read(el("editor")),
    q = quote(w, c, l);
  const info =
    l.model === 2
      ? "Brokers earn 25% of the sale price. "
      : l.model === 1
        ? "Up to 70% of last close’s customers have first claim on today’s capacity. "
        : "";
  const warn =
    l.price > q.ceiling
      ? "Above the legal ceiling."
      : l.price > q.fair * 1.48
        ? "Too expensive for buyers today."
        : l.hours * l.quantity > capacity(c) - c.used
          ? "The team may run out of hours."
          : "Unsold work expires.";
  el("calc").innerHTML =
    `<strong>${num(q.margin)} credits per sale</strong><p>${q.cost} cost · ${q.net} net revenue · ${q.delay || "No"} days in transit</p><small>${info}Typical price ${q.fair}. ${warn} Set quantity to zero to pause.</small>`;
}
function policy() {
  sheet(
    "How much freedom?",
    "Team · Operating agreement",
    "<p>Compare what each team would do with your first line at the next close. The market can still change.</p>" +
      '<div class="pair">' +
      select("Priority", "goal", goals, c.goal) +
      field("Cash reserve", "reserve", c.reserve, 'min="0" max="5000" type="number" required') +
      "</div>" +
      styles
        .map(
          (s, i) =>
            `<label class="choice"><input type="radio" name="style" value="${i}" ${i === c.style ? "checked" : ""}><span><strong>${s.name}</strong><small>${s.desc}</small><span class="comparison" id="compare-${i}"></span></span></label>`,
        )
        .join("") +
      "<small>Rent and wages are still due. Only you can hire, sign a deal or open a site.</small>" +
      endButton("Set the mandate"),
    "policy",
    (v) => send({ type: "policy", ...v }),
  );
  const update = () => {
    const { goal, reserve } = read(el("editor"));
    for (const style of styles.keys()) {
      const p = decision(w, { ...c, style, goal, reserve: n(reserve, 0, 5000) }, c.lines[0]);
      const reason =
        w.day + p.delay > 60
          ? "Too late for delivery"
          : p.price > p.ceiling || p.price > p.fair * 1.48
            ? "Price too high for buyers"
            : p.qty === 0
              ? "No production planned"
              : p.delay
                ? p.delay + "d transit"
                : "Local or instant";
      el("compare-" + style).innerHTML =
        `<b>${nameOf(p.market)} · ${p.qty} × ${p.price} credits</b><small>${reason} · ${p.cost * p.qty} upfront</small>`;
    }
  };
  el("editor").oninput = update;
  update();
}
function chatMarkup() {
  const history = notes.filter((v) => v.i === talker);
  return `<div class="chat" aria-live="polite">${message(talker, lab[talker], ["Ask me about new customers, demand or prices.", "Which routes and costs should we look at?", "I can explain the team’s plan and our cash cushion."][talker])}
 ${history.map((v) => `<p class="mine">${h(v.q)}</p>${v.a ? message(talker, v.a, v.src) : "<small>Thinking…</small>"}`).join("")}</div>`;
}
function chat(i) {
  talker = i;
  sheet(
    lab[i],
    labels[i] + " circle",
    `<div id="chatlog">${chatMarkup()}</div>
  <div class="wrap">${b("What changed?", "ask:0", "", "chip") + b("What do you need?", "ask:1", "", "chip") + b("Where should we sell?", "ask:2", "", "chip")}</div>
  <label>Message<textarea rows="2" maxlength="500" name="question" required placeholder="Ask about a decision or give context…"></textarea></label>
  ${endButton("Ask " + lab[i])}<small>${h(state.ai)} · Only use fictional details. Advice cannot sign orders. Change a mandate to give the team authority.</small>${b("Change mandate", "policy", "Settings2", "bare")}`,
    "talk",
    (v) => ask(v.question),
  );
  scrollChat();
}
function scrollChat() {
  const e = $(".chat");
  if (e) e.scrollTop = e.scrollHeight;
}
async function ask(q) {
  if (wait || !q.trim()) return;
  const entry = { i: talker, q };
  notes.push(entry);
  notes = notes.slice(-28);
  wait = true;
  const renderChat = () => {
    if (modal === "talk" && talker === entry.i) {
      el("chatlog").innerHTML = chatMarkup();
      scrollChat();
      $('#editor button[type="submit"]').disabled = wait;
    }
  };
  el("editor").elements.question.value = "";
  renderChat();
  try {
    const r = await call("advice", { role: entry.i, question: q, season: state.season });
    entry.a = r.text;
    entry.src = r.source;
  } catch (e) {
    entry.a = "I couldn’t reach the adviser. Try again or check the decision log.";
    entry.src = "Connection interrupted";
  } finally {
    wait = false;
    renderChat();
    if (modal === "talk") $('#editor button[type="submit"]').disabled = false;
  }
}
function express() {
  sheet(
    "Express orders",
    "First to accept · One per day",
    `<p>Serve a local buyer right now. You pay production costs up front and get them back plus the guaranteed profit. Team hours come out of your daily budget.</p>
 ${w.jobs
   .map((j) => {
     const local = c.sites.includes(j.city),
       l = c.lines[0],
       cost = quote(w, c, { ...l, source: j.city }, j.city).cost * j.units;
     return line(
       nameOf(j.city),
       j.winner
         ? "Won by " + j.winner
         : !local
           ? "Open a site to serve this city"
           : j.units + " × " + l.idea + " · " + j.units * l.hours + " hours · " + cost + " upfront",
       j.winner
         ? mark("Filled", "mute")
         : local
           ? b(
               "Earn " + j.units * j.bonus,
               "job:" + j.city,
               "Zap",
               "primary",
               c.expressDay === w.day || c.cash < cost || j.units * l.hours > capacity(c) - c.used,
             )
           : b("Visit", "visit:" + j.city, "", "bare"),
     );
   })
   .join(
     "",
   )}<p class="hint">${c.expressDay === w.day ? "Your team has already completed today’s express job." : "New orders open daily. Your first line supplies the local job."}</p>`,
    "express",
  );
}
function profile(id) {
  const f = getFirm(id);
  if (!f) return toast("This firm has left the market.", true);
  sheet(
    f.name,
    (f.human ? "Player" : "AI company") + " · " + nameOf(f.home),
    `<p>${f.sold} sold · ${f.hours} free hours · ${f.guild == null ? "Independent" : guilds[f.guild]}</p>
 <h3>Buy for resale</h3>${f.lines.map((l, i) => line(l.idea, groups[l.audience] + " · " + l.hours + "h each", b("Buy", "buy:" + id + ":" + i, "Package"))).join("")}
 <h3>Supply this business</h3>${c.lines.map((l, i) => line(l.idea, groups[l.audience] + " · " + l.hours + "h each", b("Sell", "sell:" + id + ":" + i, "ArrowUpRight"))).join("")}`,
    "profile",
  );
}
function trade(side, other, index) {
  const f = getFirm(other),
    buy = side === "buy",
    l = (buy ? f : c).lines[index],
    suggested = Math.max(1, Math.round(anchor(l) * (l.model === 2 ? 0.17 : 0.68)));
  sheet(
    (buy ? "Buy from " : "Sell to ") + f.name,
    "Bilateral offer",
    `<h3>${h(l.idea)}</h3><div class="pair">${field("Quantity", "units", 1, 'required type="number" min="1" max="12"')}${field("Wholesale price", "price", suggested, 'required type="number" min="1" max="220"')}</div>
 ${
   buy
     ? select(
         "Resell in",
         "market",
         cities.map((city) => city.name),
         c.home,
       ) + field("Resale price", "retail", anchor(l), 'required type="number" min="1" max="600"')
     : ""
 }
 <div id="calc" class="soft"></div><small>${f.human ? "The other player can accept, decline or counter." : "An AI partner may accept immediately or send a counteroffer."} The supplier pays production and freight. The buyer carries resale risk.</small>
 ${endButton("Send offer")}`,
    "trade",
    (v) => send({ type: "propose", side, other, index, ...v }),
  );
  const update = () => {
    const v = read(el("editor")),
      market = buy ? v.market : f.home;
    const q = quote(w, c, { ...l, price: buy ? v.retail : l.price }, market);
    el("calc").innerHTML =
      line(
        (buy ? "Pay " : "Receive ") + v.price * v.units + " credits",
        buy ? "Potential margin if every unit sells" : "After production and freight",
        mark(num(v.units * (buy ? q.net - v.price : v.price - q.cost))),
      ) + `<small>${q.delay} days in transit · A resale is never guaranteed.</small>`;
  };
  el("editor").oninput = update;
  update();
}
function archive() {
  sheet(
    "Hall of fame",
    "Common Seas · Champions",
    `<div class="stack">${state.history.map((entry) => `<section><h3>Season ${entry.season} · ${epochs[(entry.season - 1) % 3].name}</h3>${entry.alliance ? line(entry.alliance.name, "Winning alliance · " + fmt(entry.alliance.score) + " points", icon("Trophy")) : ""}${table(entry.podium)}</section>`).join("") || empty("This is the first season. The top five finishers will be remembered here.")}<section><h3>Current standings</h3>${table(w.firms)}</section></div>`,
    "archive",
  );
}
function rules() {
  sheet(
    frame().name,
    "Season " + state.season + " · " + frame().year,
    `<div class="stack"><p>${frame().intro}</p>
 <div class="soft">${line("Day " + w.day + " / 60", state.shared ? "One shared day every 24 hours" : "You decide when to end each practice day.")}
 ${line(frame().theme, "Sales levy " + frame().tax + "% · ceiling " + Math.round(frame().cap * 100) + "% of base prices")}
 <p>${frame().pressure}</p></div>
 <h3>How to win</h3><p>Compete for individual or alliance honours. Each sale earns up to two points for work, plus two for regular sales where all demand is met. Reputation and tender wins add points. At the close, net profit adds up to one per unit sold, excluding wholesale markups. Losses count against you. Emergency credit costs 90 points. The top five members contribute to each alliance.</p>
 <h3>Port Cup</h3><p>Back one teammate per play. Beat the rival’s total at two of three ports to win. Ties go to the rival. Each port pays 5 credits, a win adds 8 and a sweep adds another 12. A sprint trades work hours for two extra points at the first listed port. Win all five flags across matches to halve that cost. Unfinished matches expire at the daily close.</p>
 <h3>What carries over?</h3><p>The top five companies and the winning alliance enter the hall of fame. When the bell rings on day 60, money, routes, trade offers and companies reset for everyone. Open a fresh company under the next set of rules.</p>
 ${epochs.map((e, i) => line(e.year + " · " + e.name, e.theme, i === w.regime ? mark("Live") : i === (w.regime + 1) % 3 ? mark("Next", "gold") : "")).join("")}
 ${b("Hall of fame", "archive", "Trophy", "btn wide")}</div>`,
    "rules",
  );
}
function read(form) {
  const data = Object.fromEntries(new FormData(form));
  for (const key of Object.keys(data))
    if (!["name", "idea", "question", "code"].includes(key)) data[key] = Number(data[key]);
  return data;
}
function confirmCost(title, explanation, label, action) {
  sheet(title, "Company decision", "<p>" + h(explanation) + "</p>" + endButton(label), "confirm", () =>
    send(action),
  );
}
function visit(i) {
  closeSheet();
  selection = i;
  scene = "atlas";
  if (c) go("World");
  else {
    draft.home = i;
    render();
    if (phone()) el("panel").scrollIntoView();
  }
}
function handle(a, button) {
  const [key, word, other] = a.split(":"),
    i = Number(word);
  switch (key) {
    case "sync":
      return poll();
    case "home":
      return c ? go("Today") : archive();
    case "close":
      return closeSheet();
    case "nav":
      return go(word);
    case "rules":
      return rules();
    case "archive":
      return archive();
    case "express":
      return express();
    case "job":
      return send({ type: "express", day: Number(el("sheet").dataset.jobDay), city: i, index: 0 });
    case "news":
      return sheet(
        "Market wire",
        climateNames[w.climate] + " · Day " + w.day,
        `<div class="soft"><h3>${h(w.story)}</h3><p>${material[w.shortage]} prices are elevated. ${groups[w.rush.audience]} in ${nameOf(w.rush.city)} are buying more today.</p></div>${w.news.map((e) => line(e.title, "Day " + e.day + " · " + e.text)).join("")}`,
        "news",
      );
    case "people":
      return people();
    case "advance":
      return send({ type: "advance" });
    case "surprise":
      return surprise();
    case "quickCup":
      if (!c && !state.shared) return send({ type: "found", name: "Swift Sail", line: infer("Courier service"), home: draft.home, style: draft.style }, "cup");
      return;
    case "cup":
      return openCup();
    case "pitch":
      return send({
        type: "cup", pick: i, turn: Number(other), day: Number(button.dataset.day),
        sprint: Number(el("sprint").checked),
      });
    case "nextCup":
      if (w.day !== Number(button.dataset.day)) return openCup();
      return send({ type: "advance" }, "cup");
    case "bargain":
      return bargain();
    case "deal":
      return send({ type: "challenge", decision: word, ...activeOffer });
    case "backup":
      return backup();
    case "copy": {
      const input = el("invitation");
      input.select();
      if (!navigator.clipboard) {
        el("problem").textContent = "Select the text and copy it.";
        return;
      }
      return navigator.clipboard
        .writeText(input.value)
        .then(() => {
          el("problem").textContent = "Copied.";
        })
        .catch(() => {
          el("problem").textContent = "Select the text and copy it.";
        });
    }
    case "recover":
      return sheet(
        "Recover a company",
        "Move to this browser",
        "<p>Use the private code you saved in your original browser. Moving your company signs the other browser out.</p>" +
          field(
            "Recovery code",
            "code",
            "",
            'required maxlength="36" autocomplete="off" spellcheck="false"',
          ) +
          endButton("Move my company"),
        "recover",
        recover,
      );
    case "help":
      return sheet(
        "Find your own way",
        "Field guide",
        `<div class="stack">
 <p>Your company operates every day. You decide what it is for and how much your circles can decide without you.</p>
 ${line("Make a first sale", "Meet your buyer on Today. Accept straight away, or spend an hour to negotiate for margin or reach.")}${state.shared && c ? b("Save recovery code", "backup", "", "btn wide") : ""}${b("How to play with friends", "people", "UserRoundPlus", "btn wide")}
 ${line("Read the map", "The flag marks home. Dots mark other sites. An orange lane connects supply and customers. Select an island to see local demand.")}
 ${line("Work the market", "Buy a lot, resell it at your price or supply another player. A delivery taking two days sells into that future market.")}
 ${line("Shape the team", "Set a reserve, price, destination and decision style. Ask why the team is changing them. Decisions are simulated by the economy. Adviser messages are optional.")}
 ${line("Choose your scale", "Invest in sites to make things elsewhere, hire for more time or stay local. Short contracts, milestones and rivals change the race.")}
 ${b("See season rules", "rules", "BookOpen", "btn wide")}</div>`,
        "help",
      );
    case "pickHome":
      return sheet(
        "Choose your base",
        "Home city",
        cities
          .map((v, k) =>
            line(
              v.name,
              v.perk + " · daily rent " + v.rent,
              b(draft.home === k ? "Selected" : "Choose", "visit:" + k, "", "btn"),
            ),
          )
          .join(""),
        "home",
      );
    case "style":
      draft.style = i;
      render();
      return;
    case "visit":
      return visit(i);
    case "atlas":
    case "city":
      scene = key;
      renderMap();
      return;
    case "policy":
      return policy();
    case "talk":
      return chat(i);
    case "ask":
      return ask(
        [
          "What changed, and how is that different from my brief?",
          "What do you need from me and why?",
          "Where should we sell next, given costs and competition?",
        ][i],
      );
    case "edit":
      return lineModal(i);
    case "route":
      return lineModal(0, i);
    case "firm":
      return profile(word);
    case "buy":
    case "sell":
      return trade(key, word, +other);
    case "guild":
      return send({ type: "guild", guild: i === -1 ? null : i });
    case "bid":
      return send({ type: "bid" });
    case "open":
      return confirmCost(
        "Open in " + nameOf(i) + "?",
        cities[i].perk +
          ". Rent increases by " +
          cities[i].rent +
          " per day. Your team can produce here and gets a local advantage with buyers.",
        "Open site · " + branches(i),
        { type: "site", city: i },
      );
    case "upgrade":
      return confirmCost(
        "Upgrade equipment?",
        "Add four work hours each day without increasing wages.",
        "Invest · " + levelCost(c),
        { type: "upgrade" },
      );
    case "hire":
      return confirmCost(
        "Hire another teammate?",
        "Gain five hours every day. Payroll increases by 12 credits.",
        "Hire · 110",
        { type: "hire" },
      );
    case "rescue":
      return confirmCost(
        "Get working capital?",
        "This adds 200 credits and costs 90 standing points.",
        "Accept the advance",
        { type: "rescue" },
      );
    case "log":
      return sheet("Decision log", "Team · Last 26 updates", activity(26), "log");
    case "cargo":
      return sheet(
        "Shipments",
        "Company · In transit",
        w.cargo
          .map((v) =>
            line(
              v.qty + " × " + v.line.idea,
              nameOf(v.from) + " → " + nameOf(v.market),
              mark("Day " + v.arrive),
            ),
          )
          .join("") || empty("No shipments in transit. Local sales and digital work settle the same day."),
        "cargo",
      );
    case "books":
      return sheet(
        "Cash history",
        "Company · After expenses",
        line("Current cash", "Including today’s changes", money(c.cash)) +
          line("Daily overhead", "Rent and team costs", money(wages(c))) +
          c.history
            .slice()
            .reverse()
            .map((e) =>
              line(
                "Day " + e.day,
                "Cash at close · " + fmt(e.cash),
                mark(num(e.net), e.net < 0 ? "red" : ""),
              ),
            )
            .join(""),
        "books",
      );
    case "accept":
    case "cancel":
      return send({ type: "respond", decision: key, id: i, ...(key === "accept" ? { price: +other } : {}) });
    case "counter": {
      const d = w.deals.find((x) => x.id === i);
      if (!d) return toast("This negotiation has closed.", true);
      return sheet(
        "Counteroffer",
        d.product,
        field("Your price per unit", "price", d.price, 'type="number" min="1" max="220" required') +
          endButton("Send counteroffer"),
        "counter",
        (data) => send({ type: "respond", decision: "counter", id: i, ...data }),
      );
    }
  }
}
function onMap(node) {
  if (node.dataset.city !== undefined) {
    visit(+node.dataset.city);
    return;
  }
  const route = {
    hq: "Company",
    works: "Company",
    commons: "Team",
    exchange: "Market",
    guild: "Agreements",
    port: "World",
  }[node.dataset.place];
  if (c && route) {
    go(route);
    if (route === "World") handle("cargo");
  } else if (!c) {
    scene = "atlas";
    render();
    el("panel").scrollIntoView();
    $("#found input").focus();
  }
}
document.addEventListener("click", (e) => {
  const button = e.target.closest("[data-a]"),
    node = e.target.closest("[data-city],[data-place]");
  if (button) {
    if (button.dataset.a === "express") el("sheet").dataset.jobDay = w.day;
    handle(button.dataset.a, button);
  } else if (node) onMap(node);
});
document.addEventListener("keydown", (e) => {
  const node = e.target.closest("[data-city],[data-place]");
  if (node && ["Enter", " "].includes(e.key)) {
    e.preventDefault();
    onMap(node);
  }
});
document.addEventListener("input", (e) => {
  if (e.target.form?.id === "found") syncDraft();
  if (e.target.form?.id === "editor" && modal === "line") {
    const f = el("editor");
    if (e.target.name === "model") f.elements.price.value = anchor(read(f));
    if (
      e.target.name === "idea" &&
      f.elements.idea.value.length > 2 &&
      !c.lines.some((v) => v.idea === f.elements.idea.value) &&
      $("#heading").textContent === "Start another line"
    ) {
      const values = infer(f.elements.idea.value);
      for (const k of ["price", "input", "market", "model", "audience", "hours", "quantity"])
        if (k in values) f.elements[k].value = values[k];
    }
    calc();
  }
});
document.addEventListener("submit", (e) => {
  e.preventDefault();
  if (e.target.id === "found") {
    syncDraft();
    return send({
      type: "found",
      name: draft.name,
      home: draft.home,
      style: draft.style,
      goal: draft.goal,
      line: infer(draft.idea),
    });
  }
  if (e.target.id === "editor") submitters.current?.(read(e.target));
});
el("sheet").addEventListener("close", () => {
  if (el("sheet").open) return;
  modal = "";
  if (unread) render();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) poll();
});
window.addEventListener("online", poll);
matchMedia("(max-width: 760px)").addEventListener("change", () => {
  if (w) renderMap();
});
new ResizeObserver(() => {
  if (w) renderMap();
}).observe(el("map"));
setInterval(clock, 1000);
setInterval(
  () => {
    if (!practiceMode) poll();
  },
  6000 + Math.floor(Math.random() * 1000),
);
poll();
