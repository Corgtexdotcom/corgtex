import { capacity } from "./catalog.mjs";

// This is a private contest with a simulated challenger. It never moves
// another company's money or consumes the market's shared random stream.
const rivals = [
  { name: "Pip Gull", line: "An empty dock? Dibs!" },
  { name: "Bea Brass", line: "One point ahead? Watch your back." },
  { name: "Sal Storm", line: "Two ships. Two ports. Your move." },
];
const blank = () => [0, 0, 0];
const leads = (match) => match.you.map((score, i) => score > match.them[i]);

function freshMatch(w, c, wins) {
  const first = w.rush.city;
  const others = [0, 1, 2, 3, 4].filter((city) => city !== first);
  const second = others.splice((w.day + c.home + w.season) % 4, 1)[0];
  const third = others[(w.rush.audience + w.day) % 3];
  return {
    day: w.day,
    ports: [first, second, third],
    rival: wins % rivals.length,
    turn: 0,
    you: blank(),
    them: blank(),
    sprinted: false,
  };
}

function moves(match) {
  const { turn, ports, you, them, rival } = match;
  // Rivals commit before you choose. Only public board scores guide their response.
  const pivot = (ports[turn] + match.day + turn) % 3;
  const order = [pivot, (pivot + 1) % 3, (pivot + 2) % 3];
  const pressure = (i) => {
    const gap = you[i] - them[i];
    if (rival === 0) return them[i] + you[i];
    if (rival === 1) return gap > 0 && gap <= 4 ? gap : 10 + Math.abs(gap);
    return Math.abs(gap);
  };
  const [target, support] = [...order].sort((a, b) => pressure(a) - pressure(b));
  const attack = blank();
  attack[target] = rival === 2 ? 3 : 4;
  attack[support] = rival === 2 ? 2 : rival === 1 ? 1 : 0;

  const [a, b, d] = order;
  const pitches = [
    { title: "Win the crowd", port: a, points: blank() },
    { title: "Share a route", port: b, points: blank() },
    { title: "Rush delivery", port: d, points: blank() },
  ];
  pitches[0].points[a] = 5;
  pitches[1].points[b] = 3;
  pitches[1].points[d] = 2;
  pitches[2].points[d] = 4;
  pitches[2].points[a] = 1;
  return { attack, pitches };
}

export function cupView(w, c) {
  const { flags = [], wins = 0, streak = 0, played = 0, match } = c.cup ?? {};
  const board = match?.day === w.day ? match : freshMatch(w, c, wins);
  const sprintHours = flags.length === 5 ? 1 : 2;
  return {
    ...board,
    opponent: rivals[board.rival],
    flags,
    wins,
    streak,
    played,
    sprintHours,
    canSprint: !board.result && !board.sprinted && capacity(c) - c.used >= sprintHours,
    ...(board.result ? {} : moves(board)),
  };
}

export function playCup(w, c, action) {
  const view = cupView(w, c);
  if (view.result || action.day !== w.day || action.turn !== view.turn)
    throw new Error("That play has ended. Open the current match.");
  if (![0, 1, 2].includes(action.pick) || ![0, 1].includes(action.sprint))
    throw new Error("Back one of your team’s pitches.");
  if (action.sprint && !view.canSprint) throw new Error("You don’t have a sprint available.");

  const { flags, wins, streak, played, attack, pitches } = view;
  const pitch = pitches[action.pick];
  if (action.sprint) {
    c.used += view.sprintHours;
    pitch.points[pitch.port] += 2;
  }
  const match = {
    day: w.day,
    ports: view.ports,
    rival: view.rival,
    turn: view.turn + 1,
    sprinted: view.sprinted || !!action.sprint,
    you: view.you.map((v, i) => v + pitch.points[i]),
    them: view.them.map((v, i) => v + attack[i]),
    last: { pick: action.pick, points: pitch.points, attack },
  };
  const cup = { flags, wins, streak, played, match };
  c.cup = cup;
  if (match.turn < 3) return;

  const ahead = leads(match);
  const claimed = match.ports.filter((_, i) => ahead[i]);
  const won = claimed.length >= 2;
  const added = claimed.filter((city) => !flags.includes(city));
  cup.flags = [...flags, ...added];
  const unlocked = flags.length < 5 && cup.flags.length === 5;
  cup.played++;
  if (won) cup.wins++;
  cup.streak = won ? streak + 1 : 0;
  const payout = claimed.length * 5 + (won ? 8 : 0) + (claimed.length === 3 ? 12 : 0);
  match.result = { won, claimed, added, payout, unlocked };
  c.cash += payout;
  c.today += payout;
  if (unlocked) c.badges.push("Five flags");
  return match.result;
}
