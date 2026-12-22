import test from "node:test";
import assert from "node:assert/strict";
import { act, advance, found, newWorld, snapshot } from "../../public/common-seas/engine.mjs";
import { infer } from "../../public/common-seas/catalog.mjs";
import { league } from "./league.mjs";
import { memoryStore } from "./persistence.mjs";

const startup = { type: "found", name: "Swift Sail", home: 0, line: infer("Courier service") };
const move = (turn, pick, sprint = 0, day = 1) => ({ type: "cup", turn, pick, sprint, day });
function game() {
  const w = newWorld();
  const id = found(w, startup);
  const c = w.firms.find((f) => f.id === id);
  return {
    w,
    c,
    view: () => snapshot(w, id).company.cup,
    play: (...args) => act(w, id, move(...args)),
  };
}

test("old saves can play without migrations or disturbing other companies and market randomness", () => {
  const { w, c, play, view } = game();
  const before = structuredClone(w);
  const first = view();
  assert.equal(new Set(first.ports).size, 3);
  assert.ok(first.ports.includes(w.rush.city));
  assert.deepEqual(before, w);
  play(0, 1);
  assert.deepEqual(view().you, first.pitches[1].points);
  assert.deepEqual(view().them, first.attack);
  assert.equal(w.seed, before.seed);
  assert.equal(
    snapshot(w).firms.some((f) => f.cup),
    false,
  );
  assert.equal(c.cash, 600);
  play(1, 1);
  play(2, 2);
  assert.equal(view().result.won, false);
  assert.equal(view().result.payout, 5);
  assert.equal(c.sold, 0);
  const { opponent } = view();
  advance(w);
  assert.equal(view().turn, 0);
  assert.deepEqual(view().opponent, opponent);
  assert.equal(view().flags.length, 1);
});

test("a sprint can turn a tie into a win and spends actual hours exactly once", () => {
  const run = (sprint) => {
    const { play, view, c } = game();
    play(0, 2);
    play(1, 0);
    play(2, 1, sprint);
    return { cup: view(), c };
  };
  const normal = run(0);
  assert.equal(normal.cup.result.won, false);
  assert.equal(normal.c.used, 0);
  assert.ok(normal.cup.you.some((score, i) => score === normal.cup.them[i]));
  const boosted = run(1);
  assert.equal(boosted.cup.result.won, true);
  assert.equal(boosted.c.used, 2);
  assert.equal(boosted.c.cash, 618);
  assert.equal(boosted.c.today, 18);
});

test("a sweep awards three flags and the top prize without pretending to sell goods", () => {
  const { play, view, c } = game();
  play(0, 0);
  play(1, 0);
  play(2, 2, 1);
  assert.equal(view().result.payout, 35);
  assert.equal(view().flags.length, 3);
  assert.equal(c.cash, 635);
  assert.equal(c.sold, 0);
});

test("wrong day, stale turn, unlisted moves and unavailable sprints cannot spend time or grant prizes", () => {
  const { w, c, play } = game();
  const unchanged = (fn) => {
    const before = structuredClone(w);
    assert.throws(fn);
    assert.deepEqual(w, before);
  };
  unchanged(() => play(0, -1));
  unchanged(() => play(0, 2, "1"));
  unchanged(() => play(0, 2, 1, 2));
  c.used = 11;
  unchanged(() => play(0, 2, 1));
  c.used = 0;
  play(0, 0, 1);
  unchanged(() => play(0, 0));
  unchanged(() => play(1, 1, 1));
  play(1, 0);
  play(2, 0);
  unchanged(() => play(2, 1));
  unchanged(() => play(3, 1));
});

test("five different flags unlock a cheaper sprint, a badge and a tougher challenger", () => {
  const { w, c, play, view } = game();
  const first = view();
  c.cup = { flags: [0, 1, 2, 3, 4].filter((i) => i !== first.ports[1]) };
  play(0, 0);
  play(1, 0);
  play(2, 0);
  assert.equal(view().result.unlocked, true);
  assert.equal(new Set(view().flags).size, 5);
  assert.ok(c.badges.includes("Five flags"));
  advance(w);
  assert.notEqual(view().opponent.name, first.opponent.name);
  play(0, 0, 1, 2);
  assert.equal(c.used, 1);
  advance(w);
  assert.equal(view().turn, 0);
  assert.equal(view().played, 1);
  assert.equal(view().flags.length, 5);
});

test("online receipt replay after a lost response never pays out twice", async () => {
  const play = league(memoryStore());
  const read = () => play("owner", "state");
  let receipt;
  for (const [i, action] of [startup, move(0, 0), move(1, 0), move(2, 0)].entries()) {
    const { season, turn, world } = await read();
    receipt = { season, turn, action, day: world.day, requestId: "port-cup-move-" + i };
    await play("owner", "action", receipt);
  }
  const expected = await read();
  const replay = await play("owner", "action", receipt);
  assert.equal(replay.world.company.cash, 618);
  assert.equal(replay.world.company.cup.wins, 1);
  assert.equal(replay.revision, expected.revision);
  assert.deepEqual(replay.world, expected.world);
  assert.equal((await play("guest", "state")).world.company, null);
});
