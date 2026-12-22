import { portIsland } from "./atlas.mjs";
import { cities, lab } from "./catalog.mjs";
import { icons } from "./icons.mjs";
import { portrait } from "./portraits.mjs";

const portName = (cup, i) => cities[cup.ports[i]].short;
const calls = (cup, points) =>
  [0, 1, 2]
    .filter((i) => points[i])
    .sort((a, b) => points[b] - points[a])
    .map((i) => `+${points[i]} ${portName(cup, i)}`)
    .join(" · ");

function pennant(cup, city) {
  if (!cup.flags.includes(city)) return "";
  return `<span class="cup-pennant" role="img" aria-label="Flag collected">${icons.Flag}</span>`;
}

function island(cup, city, i) {
  const ours = cup.you[i],
    theirs = cup.them[i];
  const lead = ours > theirs ? "ours" : ours < theirs || cup.result ? "theirs" : "even";
  const status = lead === "ours" ? "Yours" : lead === "theirs" ? "Rival" : "Tied";
  return `<div class="cup-port ${lead}">
    <div class="cup-water" aria-hidden="true">${portIsland(city)}
      ${cup.last?.points[i] ? `<span class="cup-pop">+${cup.last.points[i]}</span>` : ""}
      ${cup.last?.attack[i] ? `<span class="cup-pop rival">+${cup.last.attack[i]}</span>` : ""}
    </div>
    <b>${pennant(cup, city)}${cities[city].short}</b>
    <div class="cup-score" aria-label="You ${ours}, rival ${theirs}" role="img">
      <strong>${ours}</strong><span>–</span><strong>${theirs}</strong>
    </div>
    <span class="cup-status">${lead === "even" ? "" : icons.Flag} ${status}</span>
  </div>`;
}

function pitches(cup) {
  const sprint = cup.sprinted
    ? "Sprint used"
    : !cup.canSprint
      ? "No hours for a sprint"
      : `Sprint · ${cup.sprintHours}h`;
  const leading = cup.you.filter((v, i) => v > cup.them[i]).length;
  const taunt =
    cup.turn === 0
      ? cup.opponent.line
      : leading >= 2
        ? "Don’t celebrate yet!"
        : cup.turn === 2
          ? "Last chance to catch me!"
          : "Can you cover both docks?";
  return `<div class="cup-intent">${icons.Sailboat}<div><b>${cup.opponent.name} · “${taunt}”</b>
    <span>Next move · ${calls(cup, cup.attack)}</span></div></div>
    <div class="cup-picks"><b>Back a teammate</b>
    <label class="cup-boost"><input id="sprint" type="checkbox" ${cup.canSprint ? "" : "disabled"}>${sprint}</label></div>
    <div class="cup-plays">${cup.pitches
      .map((pitch, i) => {
        const powered = [...pitch.points];
        powered[pitch.port] += 2;
        return `<button type="button" class="cup-play" data-a="pitch:${i}:${cup.turn}" data-day="${cup.day}">
        ${portrait(i)}<span><small>${lab[i]} · ${pitch.title}</small>
        <strong class="cup-base">${calls(cup, pitch.points)}</strong>
        <strong class="cup-powered">${calls(cup, powered)}</strong></span>${icons.ArrowRight}</button>`;
      })
      .join("")}</div>
    <small class="cup-cost">${cup.canSprint ? "Sprint once per match for +2 at the first port listed. Spend team hours you could use for sales." : "Your team can still pitch for free."}</small>`;
}

function finish(cup, shared, buyer) {
  const { won, payout, claimed, added, unlocked } = cup.result;
  const next = cup.day < 60 && !shared;
  const tie = cup.you.findIndex((n, i) => n === cup.them[i]);
  const tip =
    tie >= 0
      ? `${portName(cup, tie)} went to ${cup.opponent.name} on a tie.`
      : "Try splitting a shipment to cover two ports.";
  const note = unlocked
    ? "All five flags! Sprints now cost just one hour."
    : !won
      ? tip
      : added.length
        ? "New flags · " + added.map((city) => cities[city].name).join(" & ")
        : "Your team held the waterfront.";
  return `<div class="cup-prize">${won ? icons.Trophy : icons.Sailboat}
      <div><strong>${claimed.length}–${3 - claimed.length} · +${payout} credits</strong><p>${note}</p></div></div>
      <div class="cup-tally">${cup.wins} won · ${cup.played - cup.wins} lost · Streak ${cup.streak}</div>
      ${buyer ? `<button class="primary wide" data-a="bargain">Meet today’s buyer ${icons.Handshake}</button>` : ""}
      ${next ? `<button class="${buyer ? "btn" : "primary"} wide" data-a="nextCup" data-day="${cup.day}">${won ? "Next rival" : "Rematch"} · Close day ${cup.day} ${icons.ArrowRight}</button>` : ""}
      ${next && buyer ? "<small>Closing the day passes on the buyer’s offer.</small>" : ""}
      ${shared && cup.day < 60 ? "<small>The next match opens after the daily close.</small>" : ""}
      <button class="bare wide" data-a="nav:Today">Back to my company</button>`;
}

export function cupBoard(cup, shared, buyer) {
  return `<div class="cup">
    <p class="cup-rule">${cup.result ? "Final score against " + cup.opponent.name : "Lead in 2 ports after 3 plays. Your rival takes ties."}</p>
    <div class="cup-arena"><div class="cup-key"><span>${icons.Flag} You</span>
      <span>${cup.opponent.name} · AI ${icons.Flag}</span></div>
      <div class="cup-ports">${cup.ports.map((city, i) => island(cup, city, i)).join("")}</div>
    </div>
    ${cup.result ? finish(cup, shared, buyer) : pitches(cup)}
    <details class="cup-collection">
      <summary><span class="cup-flags"><b>${cup.flags.length}/5 flags</b>
        <span aria-hidden="true">${cities.map((_, i) => `<span class="${cup.flags.includes(i) ? "raised" : ""}">${icons.Flag}</span>`).join("")}</span>
        <small>${cup.flags.length === 5 ? "1h sprints" : "Unlock 1h sprints"} ${icons.ChevronDown}</small></span></summary>
      <p>Win a port to fly its flag. Collect all five to cut sprint time in half this season.</p>
      ${
        cup.flags.length < 5
          ? `<p>Still missing · ${cities
              .filter((_, i) => !cup.flags.includes(i))
              .map((city) => city.name)
              .join(", ")}.</p>`
          : ""
      }
      <p>Earn 5 credits per port, 8 extra for a win and another 12 for a clean sweep.</p>
    </details>
  </div>`;
}
