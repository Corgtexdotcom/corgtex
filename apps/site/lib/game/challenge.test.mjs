import test from "node:test";
import assert from "node:assert/strict";
import { newWorld, found, snapshot, act, advance } from "../../public/common-seas/engine.mjs";
import { capacity } from "../../public/common-seas/catalog.mjs";

function setup(hours = 2, season = 1) {
  const w = newWorld(season);
  const id = found(w, {
    name: "Test Workshop",
    home: 0,
    line: { idea: "Custom repair", hours, quantity: 0 },
  });
  return { w, id, c: w.firms.find((c) => c.id === id) };
}
const offer = ({ w, id }) => snapshot(w, id).company.challenge;
function reply(ctx, decision, overrides = {}) {
  const current = offer(ctx);
  return act(ctx.w, ctx.id, {
    type: "challenge",
    day: current.day,
    revision: current.revision,
    decision,
    ...overrides,
  });
}

test("every venture gets an opening personal order even after all shared orders sell", () => {
  for (let hours = 1; hours <= 6; hours++) {
    const ctx = setup(hours);
    ctx.w.jobs.forEach((job) => {
      job.winner = "Other player";
    });
    const before = offer(ctx);
    assert.equal(before.canLock, true);
    assert.ok(before.offer.hours <= capacity(ctx.c));
    const cash = ctx.c.cash;
    reply(ctx, "lock");
    assert.equal(ctx.c.cash, cash + before.offer.gain);
    assert.equal(ctx.c.today, before.offer.gain);
    assert.equal(ctx.c.used, before.offer.hours);
    assert.equal(ctx.c.sold, before.offer.units);
    assert.equal(offer(ctx).status, "delivered");
    assert.ok(ctx.c.badges.includes("First sale"));
    assert.match(offer(ctx).result, /Order landed!/);
  }
});

test("counter previews exactly match spent hours, terms, and final delivery", () => {
  const ctx = setup(1);
  let preview = offer(ctx).choices.find((choice) => choice.id === "reach");
  reply(ctx, "reach");
  assert.equal(ctx.c.used, 1);
  assert.deepEqual(offer(ctx).offer, preview.offer);
  assert.equal(offer(ctx).totalHours, preview.totalHours);
  preview = offer(ctx).choices.find((choice) => choice.id === "margin");
  reply(ctx, "margin");
  assert.equal(ctx.c.used, 2);
  assert.deepEqual(offer(ctx).offer, preview.offer);
  assert.equal(offer(ctx).choices.length, 0);
  assert.match(offer(ctx).line, /final offer/);
  assert.throws(() => reply(ctx, "reach"), /final offer/);
  reply(ctx, "lock");
  assert.equal(ctx.c.used, preview.totalHours);
  assert.ok(ctx.c.cash <= 650);
});

test("buyer preferences change the valuable counter without random draws", () => {
  const ctx = setup();
  const seed = ctx.w.seed;
  const preferences = new Set();
  for (let day = 1; day <= 3; day++) {
    ctx.w.day = day;
    const current = offer(ctx);
    assert.deepEqual(current, offer(ctx));
    const [margin, reach] = current.choices;
    preferences.add(Math.sign(margin.offer.gain - reach.offer.gain));
    assert.ok(current.priority.length > 5);
    assert.ok(current.line.length > 20);
  }
  assert.deepEqual([...preferences].sort(), [-1, 0, 1]);
  assert.equal(ctx.w.seed, seed);
});

test("walk keeps spent hours and cannot be farmed; next daily close opens a new buyer", () => {
  const ctx = setup();
  reply(ctx, "margin");
  reply(ctx, "walk");
  assert.equal(ctx.c.used, 1);
  assert.equal(ctx.c.cash, 600);
  assert.equal(ctx.c.sold, 0);
  assert.throws(() => reply(ctx, "lock"), /already finished/);
  assert.throws(() => reply(ctx, "margin"), /already finished/);
  advance(ctx.w);
  assert.equal(offer(ctx).status, "open");
  assert.equal(offer(ctx).round, 0);
  assert.equal(ctx.c.used, 0);
  reply(ctx, "lock");
  assert.equal(offer(ctx).status, "delivered");
});

test("duplicate, stale, malformed, and unauthorised responses cannot mutate the world", () => {
  const ctx = setup();
  const initial = offer(ctx);
  const invalid = [
    null,
    [],
    "lock",
    { type: "challenge", day: 1, revision: initial.revision, decision: "jackpot" },
    { type: "challenge", day: "1", revision: initial.revision, decision: "lock" },
    { type: "challenge", day: 1, revision: {}, decision: "lock" },
    { type: "challenge", day: 1, decision: "lock" },
  ];
  for (const input of invalid) {
    const before = structuredClone(ctx.w);
    assert.throws(() => act(ctx.w, ctx.id, input));
    assert.deepEqual(ctx.w, before);
  }
  assert.throws(
    () => act(ctx.w, "b1", { type: "challenge", day: 1, revision: initial.revision, decision: "lock" }),
    /Join/,
  );
  reply(ctx, "margin");
  const beforeStale = structuredClone(ctx.w);
  assert.throws(() => reply(ctx, "lock", { revision: initial.revision }), /offer changed/);
  assert.deepEqual(ctx.w, beforeStale);
  reply(ctx, "lock", { gain: 999999, rep: 999999, units: 999999, cost: -999999 });
  assert.ok(ctx.c.cash <= 650);
  assert.ok(ctx.c.rep <= 55);
  const beforeReplay = structuredClone(ctx.w);
  assert.throws(() => reply(ctx, "lock"), /already finished/);
  assert.deepEqual(ctx.w, beforeReplay);
  advance(ctx.w);
  const beforeOldDay = structuredClone(ctx.w);
  assert.throws(() => reply(ctx, "lock", { day: 1 }), /closing bell/);
  assert.deepEqual(ctx.w, beforeOldDay);
});

test("capacity and working capital gate counters and delivery without partial mutations", () => {
  const ctx = setup(6);
  const reach = offer(ctx).choices.find((choice) => choice.id === "reach");
  assert.equal(reach.available, false);
  assert.equal(reach.totalHours, 13);
  let before = structuredClone(ctx.w);
  assert.throws(() => reply(ctx, "reach"), /free hours/);
  assert.deepEqual(ctx.w, before);
  ctx.c.cash = 0;
  assert.equal(offer(ctx).canLock, false);
  before = structuredClone(ctx.w);
  assert.throws(() => reply(ctx, "lock"), /working capital/);
  assert.deepEqual(ctx.w, before);
  assert.throws(() => reply(ctx, "margin"), /working capital/);
  assert.deepEqual(ctx.w, before);
});

test("negotiated production terms stay fixed when the regular business brief changes", () => {
  const ctx = setup(2);
  reply(ctx, "margin");
  const negotiated = offer(ctx);
  act(ctx.w, ctx.id, { type: "line", index: 0, line: { idea: "New software", hours: 1, quantity: 0 } });
  assert.deepEqual(offer(ctx), negotiated);
  reply(ctx, "lock");
  assert.equal(ctx.c.used, negotiated.totalHours);
});

test("personal negotiations and private balances stay out of public standings", () => {
  const ctx = setup();
  reply(ctx, "reach");
  const publicState = snapshot(ctx.w);
  assert.equal(publicState.company, null);
  for (const firm of publicState.firms) {
    assert.equal(firm.challenge, undefined);
    assert.equal(firm.cash, undefined);
    assert.ok(Number.isFinite(firm.score));
  }
  reply(ctx, "lock");
  assert.ok(snapshot(ctx.w).firms.every((firm) => Number.isFinite(firm.score)));
});

test("delivered rewards enter daily profit once, refresh only on close, and end with the season", () => {
  const ctx = setup();
  reply(ctx, "lock");
  const cash = ctx.c.cash;
  for (let attempt = 0; attempt < 5; attempt++) assert.throws(() => reply(ctx, "lock"));
  assert.equal(ctx.c.cash, cash);
  advance(ctx.w);
  assert.equal(ctx.c.profit, ctx.c.history[0].net);
  assert.equal(offer(ctx).status, "open");
  ctx.w.day = 60;
  reply(ctx, "lock");
  advance(ctx.w);
  assert.equal(offer(ctx), null);
  assert.throws(() => act(ctx.w, ctx.id, { type: "challenge", decision: "lock" }), /Join/);
});
