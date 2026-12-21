import test from "node:test";
import assert from "node:assert/strict";

let moduleId = 0;
class DeviceStorage {
  values = new Map();
  failWrites = false;
  getItem(key) {
    return this.values.get(key) ?? null;
  }
  setItem(key, value) {
    if (this.failWrites) throw new Error("Quota exceeded");
    this.values.set(key, value);
  }
}
async function client(storage = new DeviceStorage()) {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  const { practice } = await import(`../../public/common-seas/practice.mjs?test=${++moduleId}`);
  let state = await practice("state");
  let commandId = 0;
  const send = async (action, overrides = {}) => {
    const payload = {
      season: state.season,
      day: state.world.day,
      turn: state.turn,
      requestId: `practice-${moduleId}-${++commandId}`,
      action,
      ...overrides,
    };
    state = await practice("action", payload);
    return { state, payload };
  };
  return { practice, send, storage, state: () => state };
}
const founding = {
  type: "found",
  name: "Practice Workshop",
  home: 0,
  line: { idea: "Custom repairs", hours: 2, quantity: 3 },
};
const reply = (ctx, decision) => {
  const order = ctx.state().world.company.challenge;
  return ctx.send({ type: "challenge", day: order.day, revision: order.revision, decision });
};

test("practice is playable without network and persists across module reloads", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("Practice must never use the network");
  };
  try {
    const ctx = await client();
    assert.equal(ctx.state().shared, false);
    assert.equal(ctx.state().nextAt, null);
    assert.equal(ctx.state().daySeconds, 0);
    await ctx.send(founding);
    await reply(ctx, "reach");
    await reply(ctx, "lock");
    assert.equal(ctx.state().world.company.challenge.status, "delivered");
    const restored = await client(ctx.storage);
    assert.deepEqual(restored.state().world, ctx.state().world);
    assert.equal(restored.state().turn, 3);
    assert.equal(restored.state().storage, "device");
    assert.equal(restored.state().history.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("time and state polling never advance practice, one explicit action closes one day", async () => {
  const ctx = await client();
  await ctx.send(founding);
  await reply(ctx, "lock");
  const originalNow = Date.now;
  Date.now = () => originalNow() + 365 * 86400000;
  try {
    const polled = await ctx.practice("state");
    assert.equal(polled.world.day, 1);
    assert.equal(polled.world.company.challenge.status, "delivered");
  } finally {
    Date.now = originalNow;
  }
  const { state, payload } = await ctx.send({ type: "advance" });
  assert.equal(state.world.day, 2);
  assert.equal(state.world.company.history.length, 1);
  assert.equal(state.world.company.challenge.status, "open");
  const replay = await ctx.practice("action", payload);
  assert.equal(replay.world.day, 2);
  assert.equal(replay.revision, state.revision);
});

test("retries, stale turns, and malformed commands cannot multiply rewards or change saves", async () => {
  const ctx = await client();
  await ctx.send(founding);
  const { state, payload } = await reply(ctx, "lock");
  const originalSave = [...ctx.storage.values.values()][0];
  assert.equal((await ctx.practice("action", payload)).world.company.cash, state.world.company.cash);
  await assert.rejects(ctx.practice("action", { ...payload, action: { type: "advance" } }), { status: 409 });
  await assert.rejects(ctx.practice("action", { ...payload, requestId: "different-command" }), {
    status: 409,
  });
  for (const action of [null, [], { type: "policy", reserve: {} }, { type: "line", line: null }]) {
    await assert.rejects(ctx.practice("action", { ...payload, requestId: "invalid-command", action }), {
      status: 400,
    });
  }
  assert.equal([...ctx.storage.values.values()][0], originalSave);
  await ctx.send({ type: "advance" });
  assert.equal(ctx.state().world.day, 2, "a rejection does not poison the command queue");
});

test("separate tabs reload the saved turn before applying stale changes", async () => {
  const first = await client();
  await first.send(founding);
  const second = await client(first.storage);
  await first.send({ type: "advance" });
  await assert.rejects(second.send({ type: "advance" }), { status: 409 });
  assert.equal((await second.practice("state")).world.day, 2);
});

test("team advice is local and backup/recovery routes are unavailable", async () => {
  const ctx = await client();
  await assert.rejects(ctx.practice("advice", { season: 1, role: 0, question: "What do we need?" }), {
    status: 403,
  });
  await ctx.send(founding);
  const answer = await ctx.practice("advice", { season: 1, role: 0, question: "What capacity do we need?" });
  assert.equal(answer.source, "Team simulation");
  assert.match(answer.text, /hours/);
  for (const route of ["backup", "recover", "market", "/api/state"]) {
    await assert.rejects(ctx.practice(route, { season: 1 }), /no live-market access or recovery/);
  }
  assert.ok(!JSON.stringify(ctx.state()).includes("recovery"));
});

test("corrupt and oversized saved worlds recover without overwriting until a player acts", async () => {
  for (const raw of [
    "{broken",
    "{}",
    JSON.stringify({ format: 1, world: { day: 1 } }),
    "x".repeat(2_000_001),
  ]) {
    const storage = new DeviceStorage();
    storage.setItem("common-seas.practice.v1", raw);
    storage.setItem("unrelated-app", "preserve me");
    const ctx = await client(storage);
    assert.equal(ctx.state().world.day, 1);
    assert.match(ctx.state().storageNotice, /could not be opened/);
    assert.equal(storage.getItem("common-seas.practice.v1"), raw);
    await ctx.send(founding);
    assert.equal(ctx.state().storageNotice, null);
    assert.equal(storage.getItem("unrelated-app"), "preserve me");
    assert.equal(JSON.parse(storage.getItem("common-seas.practice.v1")).me, ctx.state().me);
  }
});

test("blocked storage stays playable in memory and reports the persistence limit", async () => {
  const ctx = await client(null);
  assert.equal(ctx.state().storage, "memory");
  assert.match(ctx.state().storageNotice, /cannot save/);
  await ctx.send(founding);
  await reply(ctx, "lock");
  await ctx.send({ type: "advance" });
  assert.equal(ctx.state().world.day, 2);
  assert.equal((await ctx.practice("state")).world.day, 2);
});

test("a quota failure keeps the newest in-memory world instead of loading an old save", async () => {
  const ctx = await client();
  await ctx.send(founding);
  ctx.storage.failWrites = true;
  await ctx.send({ type: "advance" });
  assert.equal(ctx.state().storage, "memory");
  await ctx.send({ type: "advance" });
  assert.equal((await ctx.practice("state")).world.day, 3);
  assert.equal(JSON.parse(ctx.storage.getItem("common-seas.practice.v1")).world.day, 1);
});

test("caller edits to returned snapshots cannot alter saved or memory worlds", async () => {
  const ctx = await client(null);
  await ctx.send(founding);
  const before = await ctx.practice("state");
  const cash = before.world.company.cash;
  before.world.company.cash = 999999;
  before.world.firms[0].lines[0].hours = -100;
  const after = await ctx.practice("state");
  assert.equal(after.world.company.cash, cash);
  assert.ok(after.world.firms.every((firm) => firm.lines.every((line) => line.hours > 0)));
});

test("closing a full season archives the result and opens a fresh replayable season", async () => {
  const ctx = await client();
  await ctx.send(founding);
  let finalPayload;
  for (let day = 1; day <= 60; day++) {
    ({ payload: finalPayload } = await ctx.send({ type: "advance" }));
  }
  assert.equal(ctx.state().season, 2);
  assert.equal(ctx.state().world.day, 1);
  assert.equal(ctx.state().me, null);
  assert.equal(ctx.state().turn, 0);
  assert.equal(ctx.state().history[0].season, 1);
  assert.equal(ctx.state().history[0].podium.length, 5);
  const replay = await ctx.practice("action", finalPayload);
  assert.equal(replay.season, 2);
  assert.equal(replay.revision, ctx.state().revision);
  await ctx.send(founding);
  await reply(ctx, "lock");
  assert.equal(ctx.state().world.company.challenge.status, "delivered");
});
