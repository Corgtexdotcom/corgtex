import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync, gunzipSync } from "node:zlib";
import { league, Rejection } from "./league.mjs";
import { blobStore, memoryStore } from "./persistence.mjs";

const now = 1_800_000_000_000;
const clock = () => now;
let sequence = 0;
const command = (view, action, requestId = `test-request-${++sequence}`) => ({
  season: view.season,
  day: view.world.day,
  turn: view.turn,
  requestId,
  action,
});
const founding = (name) => ({
  type: "found",
  name,
  home: 0,
  line: { idea: "Local repairs", hours: 1, quantity: 0 },
});
const rejected = (status) => (error) => error instanceof Rejection && error.status === status;
async function join(play, session, name) {
  const view = await play(session, "state", undefined, clock);
  return play(session, "action", command(view, founding(name)), clock);
}

// Two independent host stores talk to one fake Blob REST endpoint. Writes use
// the real gzip payload and HTTP preconditions, and the barrier forces a race.
function blobService() {
  let bytes,
    version = 0,
    barrier,
    nextGet,
    nextPut,
    loseReply = false;
  const stats = { gets: 0, puts: 0, conflicts: 0 };
  const etag = () => `"save-${version}"`;
  const request = async (_url, options) => {
    assert.equal(options.headers.Authorization, "Bearer local-test-token");
    if (options.method === "GET") {
      stats.gets++;
      if (nextGet) {
        const result = nextGet;
        nextGet = undefined;
        return result();
      }
      return bytes
        ? new Response(bytes, { headers: { etag: etag() } })
        : new Response(null, { status: 404, headers: { "x-ms-error-code": "BlobNotFound" } });
    }
    assert.equal(options.method, "PUT");
    stats.puts++;
    if (barrier) {
      const pending = barrier;
      if (--pending.remaining === 0) {
        barrier = undefined;
        pending.release();
      }
      await pending.promise;
    }
    if (nextPut) {
      const result = nextPut;
      nextPut = undefined;
      return result();
    }
    const allowed = bytes ? options.headers["If-Match"] === etag() : options.headers["If-None-Match"] === "*";
    if (!allowed) {
      stats.conflicts++;
      return new Response(null, { status: 412 });
    }
    bytes = Buffer.from(options.body);
    version++;
    if (loseReply) {
      loseReply = false;
      throw Error("Connection lost after commit");
    }
    return new Response(null, { status: 201, headers: { etag: etag() } });
  };
  return {
    stats,
    loseNextReply() {
      loseReply = true;
    },
    host: () => league(blobStore("https://example.invalid/league", async () => "local-test-token", request)),
    record: () => JSON.parse(gunzipSync(bytes).toString()),
    race() {
      let release;
      const promise = new Promise((resolve) => {
        release = resolve;
      });
      barrier = { remaining: 2, release, promise };
    },
    failGet(result) {
      nextGet = result;
    },
    failPut(result) {
      nextPut = result;
    },
  };
}

test("two hosts retry conditional writes without losing either player update", async () => {
  const service = blobService(),
    first = service.host(),
    second = service.host();
  const a = await join(first, "first-player", "Copper Fox");
  const b = await join(second, "second-player", "Silver Owl");
  service.race();
  await Promise.all([
    first("first-player", "action", command(a, { type: "guild", guild: 1 }), clock),
    second("second-player", "action", command(b, { type: "guild", guild: 2 }), clock),
  ]);
  assert.equal(service.stats.conflicts, 1);
  const saved = service.record();
  assert.equal(saved.world.firms.find((firm) => firm.id === a.me).guild, 1);
  assert.equal(saved.world.firms.find((firm) => firm.id === b.me).guild, 2);
  const aFresh = await service.host()("first-player", "state", undefined, clock);
  const bFresh = await service.host()("second-player", "state", undefined, clock);
  assert.equal(aFresh.revision, bFresh.revision);
  assert.deepEqual(aFresh.world.firms, bFresh.world.firms);
});

test("a shared order has exactly one winner when two hosts submit together", async () => {
  const service = blobService(),
    first = service.host(),
    second = service.host();
  const a = await join(first, "first-player", "Copper Fox");
  const b = await join(second, "second-player", "Silver Owl");
  service.race();
  const results = await Promise.allSettled([
    first("first-player", "action", command(a, { type: "express", city: 0, day: 1 }), clock),
    second("second-player", "action", command(b, { type: "express", city: 0, day: 1 }), clock),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const failure = results.find((r) => r.status === "rejected").reason;
  assert.equal(failure.status, 400);
  assert.match(failure.message, /no longer available/);
  const saved = service.record(),
    humans = saved.world.firms.filter((firm) => firm.human);
  assert.equal(humans.filter((firm) => firm.expressDay === 1).length, 1);
  assert.equal(
    humans.reduce((sum, firm) => sum + firm.sold, 0),
    saved.world.jobs[0].units,
  );
  assert.equal(humans.find((firm) => firm.expressDay === 1).name, saved.world.jobs[0].winner);
  assert.equal(humans.find((firm) => !firm.expressDay).cash, 600);
  assert.equal(service.stats.conflicts, 1);
});

test("concurrent agreement retries transfer cash and cargo once and preserve both parties", async () => {
  const service = blobService(),
    first = service.host(),
    second = service.host();
  const seller = await join(first, "seller", "Copper Fox");
  let buyer = await join(second, "buyer", "Silver Owl");
  await first(
    "seller",
    "action",
    command(seller, {
      type: "propose",
      other: buyer.me,
      side: "sell",
      index: 0,
      price: 40,
      units: 2,
    }),
    clock,
  );
  buyer = await service.host()("buyer", "state", undefined, clock);
  const offer = buyer.world.deals[0];
  const receipt = command(buyer, { type: "respond", id: offer.id, price: offer.price, decision: "accept" });
  service.race();
  const [a, b] = await Promise.all([
    first("buyer", "action", receipt, clock),
    second("buyer", "action", receipt, clock),
  ]);
  assert.equal(a.turn, b.turn);
  assert.equal(a.message, b.message);
  const saved = service.record(),
    sellerSaved = saved.world.firms.find((firm) => firm.id === seller.me);
  const buyerSaved = saved.world.firms.find((firm) => firm.id === buyer.me);
  assert.equal(buyerSaved.cash, 520);
  assert.equal(buyerSaved.deals, 1);
  assert.equal(sellerSaved.deals, 1);
  assert.equal(sellerSaved.used, 2);
  assert.equal(saved.world.cargo.length, 1);
  assert.equal(saved.world.cargo[0].id, buyer.me);
  assert.equal(saved.world.cargo[0].qty, 2);
  assert.equal(saved.world.deals.length, 0);
  assert.equal(service.stats.conflicts, 1);
});

test("rejected actions roll back partial engine changes and stale receipts cannot overwrite a save", async () => {
  const store = memoryStore(),
    play = league(store);
  const initial = await join(play, "owner", "Copper Fox");
  const before = await store.read();
  await assert.rejects(
    play("owner", "action", command(initial, { type: "policy", style: 2, goal: 99, reserve: 10 }), clock),
    rejected(400),
  );
  assert.deepEqual(await store.read(), before);
  const action = command(initial, { type: "hire" });
  const updated = await play("owner", "action", action, clock);
  assert.equal(updated.world.company.cash, 490);
  assert.equal((await play("owner", "action", action, clock)).world.company.cash, 490);
  const committed = await store.read();
  await assert.rejects(
    play("owner", "action", { ...action, action: { type: "upgrade" } }, clock),
    rejected(409),
  );
  await assert.rejects(play("owner", "action", command(initial, { type: "hire" }), clock), rejected(409));
  await assert.rejects(
    play("owner", "action", { ...command(updated, { type: "hire" }), day: 0 }, clock),
    rejected(409),
  );
  await assert.rejects(
    play("owner", "action", { ...command(updated, { type: "hire" }), season: 2 }, clock),
    rejected(409),
  );
  assert.deepEqual(await store.read(), committed);
});

test("recovery moves ownership, rotates codes and rejects replay without exposing private state", async () => {
  const play = league(memoryStore()),
    owner = await join(play, "old-session", "Copper Fox");
  const oldCode = await play("old-session", "backup", { season: 1 }, clock);
  const current = await play("old-session", "backup", { season: 1 }, clock);
  assert.notEqual(oldCode.code, current.code);
  await assert.rejects(
    play("new-session", "recover", { season: 1, code: oldCode.code }, clock),
    rejected(400),
  );
  const moved = await play("new-session", "recover", { season: 1, code: current.code }, clock);
  assert.equal(moved.me, owner.me);
  assert.equal(moved.world.company.cash, 600);
  await assert.rejects(
    play("third-session", "recover", { season: 1, code: current.code }, clock),
    rejected(400),
  );
  await assert.rejects(
    play("new-session", "recover", { season: 1, code: current.code }, clock),
    rejected(409),
  );
  const abandoned = await play("old-session", "state", undefined, clock);
  assert.equal(abandoned.me, null);
  assert.equal(abandoned.world.company, null);
  assert.deepEqual(abandoned.world.deals, []);
  assert.deepEqual(abandoned.world.cargo, []);
  assert.ok(abandoned.world.firms.every((firm) => firm.cash === undefined && firm.challenge === undefined));
  await assert.rejects(play("old-session", "action", command(owner, { type: "hire" }), clock), rejected(409));
  await assert.rejects(play("old-session", "backup", { season: 1 }, clock), rejected(403));
  await assert.rejects(
    play("old-session", "advice", { season: 1, role: 0, question: "What now?" }, clock),
    rejected(403),
  );
  assert.equal(
    (await play("new-session", "action", command(moved, { type: "hire" }), clock)).world.company.hires,
    1,
  );
});

test("a stranger cannot respond to another company agreement or read its private balances", async () => {
  const play = league(memoryStore());
  const seller = await join(play, "seller", "Copper Fox");
  const buyer = await join(play, "buyer", "Silver Owl");
  const stranger = await join(play, "stranger", "Amber Bear");
  await play(
    "seller",
    "action",
    command(seller, { type: "propose", other: buyer.me, side: "sell", price: 40, units: 2 }),
    clock,
  );
  const offered = await play("buyer", "state", undefined, clock),
    offer = offered.world.deals[0];
  await assert.rejects(
    play(
      "stranger",
      "action",
      command(stranger, { type: "respond", id: offer.id, decision: "accept", price: offer.price }),
      clock,
    ),
    rejected(400),
  );
  await assert.rejects(
    play(
      "buyer",
      "action",
      command(offered, { type: "respond", id: offer.id, decision: "accept", price: offer.price + 1 }),
      clock,
    ),
    rejected(409),
  );
  const outside = await play("stranger", "state", undefined, clock);
  assert.equal(outside.world.deals.length, 0);
  assert.equal((await play("buyer", "state", undefined, clock)).world.company.cash, 600);
});

test("storage read outages, wrong 404s and corrupt data never create an empty replacement league", async () => {
  const service = blobService();
  await join(service.host(), "owner", "Copper Fox");
  const saved = service.record(),
    puts = service.stats.puts;
  const failures = [
    () => new Response(null, { status: 403 }),
    () => new Response(null, { status: 503 }),
    () => new Response(null, { status: 404, headers: { "x-ms-error-code": "ContainerNotFound" } }),
    () => new Response("broken gzip", { headers: { etag: '"invalid"' } }),
    () => new Response(gzipSync(JSON.stringify({ format: 99 })), { headers: { etag: '"invalid"' } }),
    () => {
      throw Error("Network unavailable");
    },
  ];
  for (const failure of failures) {
    service.failGet(failure);
    await assert.rejects(service.host()("owner", "state", undefined, clock));
    assert.equal(service.stats.puts, puts);
    assert.deepEqual(service.record(), saved);
  }
  assert.equal((await service.host()("owner", "state", undefined, clock)).me, "p1");
});

test("failed write does not acknowledge or cache a purchase; retry commits once", async () => {
  const service = blobService(),
    play = service.host();
  const owner = await join(play, "owner", "Copper Fox"),
    before = service.record();
  const receipt = command(owner, { type: "hire" });
  service.failPut(() => new Response(null, { status: 503 }));
  await assert.rejects(play("owner", "action", receipt, clock), /save not confirmed/);
  assert.deepEqual(service.record(), before);
  assert.equal((await play("owner", "state", undefined, clock)).world.company.hires, 0);
  assert.equal((await play("owner", "action", receipt, clock)).world.company.hires, 1);
  assert.equal((await service.host()("owner", "action", receipt, clock)).world.company.cash, 490);
});

test("a committed write with a lost response is recovered without charging twice", async () => {
  const service = blobService(),
    play = service.host();
  const owner = await join(play, "owner", "Copper Fox");
  const receipt = command(owner, { type: "hire" });
  service.loseNextReply();
  await assert.rejects(play("owner", "action", receipt, clock), /Connection lost after commit/);
  const committed = service.record(),
    puts = service.stats.puts;
  const retry = await play("owner", "action", receipt, clock);
  assert.equal(retry.world.company.hires, 1);
  assert.equal(retry.world.company.cash, 490);
  assert.equal(service.stats.puts, puts);
  assert.deepEqual(service.record(), committed);
});

test("a recovery code claimed concurrently has one owner across both hosts", async () => {
  const service = blobService(),
    first = service.host(),
    second = service.host();
  const owner = await join(first, "owner", "Copper Fox");
  const { code } = await first("owner", "backup", { season: 1 }, clock);
  service.race();
  const results = await Promise.allSettled([
    first("new-a", "recover", { season: 1, code }, clock),
    second("new-b", "recover", { season: 1, code }, clock),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.status, 400);
  const seats = Object.values(service.record().seats);
  assert.equal(seats.length, 1);
  assert.equal(seats[0].id, owner.me);
  assert.equal(seats[0].recovery, undefined);
  assert.equal(service.stats.conflicts, 1);
});

test("daily rollover rejects old-day actions and a new season expires seats and recovery", async () => {
  const play = league(memoryStore()),
    owner = await join(play, "owner", "Copper Fox");
  const backup = await play("owner", "backup", { season: 1 }, clock);
  const nextDay = () => now + 86_400_000;
  await assert.rejects(play("owner", "action", command(owner, { type: "hire" }), nextDay), rejected(409));
  const tomorrow = await play("owner", "state", undefined, nextDay);
  assert.equal(tomorrow.world.day, 2);
  assert.equal(tomorrow.me, owner.me);
  const nextSeason = () => now + 60 * 86_400_000;
  const reset = await play("owner", "state", undefined, nextSeason);
  assert.equal(reset.season, 2);
  assert.equal(reset.world.day, 1);
  assert.equal(reset.me, null);
  assert.equal(reset.history[0].season, 1);
  await assert.rejects(
    play("new-session", "recover", { season: 2, code: backup.code }, nextSeason),
    rejected(400),
  );
});

test("HTTP boundary enforces host, origin, session and body permissions and keeps local saves", async () => {
  const oldLocal = process.env.COMMON_SEAS_LOCAL,
    oldContainer = process.env.CONTAINER_APP_NAME;
  process.env.COMMON_SEAS_LOCAL = "1";
  delete process.env.CONTAINER_APP_NAME;
  let handleGame;
  try {
    ({ handleGame } = await import(`./runtime.mjs?local-probe=${Date.now()}`));
  } finally {
    if (oldLocal === undefined) delete process.env.COMMON_SEAS_LOCAL;
    else process.env.COMMON_SEAS_LOCAL = oldLocal;
    if (oldContainer === undefined) delete process.env.CONTAINER_APP_NAME;
    else process.env.CONTAINER_APP_NAME = oldContainer;
  }
  const request = (operation, options = {}) =>
    new Request(`http://localhost:3000/api/game/${operation}`, {
      method: operation === "state" ? "GET" : "POST",
      ...options,
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/json",
        ...options.headers,
      },
    });
  const initial = await handleGame(request("state"), "state");
  assert.equal(initial.status, 200);
  assert.match(initial.headers.get("cache-control"), /no-store/);
  const cookie = initial.headers.get("set-cookie").split(";")[0];
  assert.match(cookie, /^seas-local=[A-Za-z0-9_-]{43}$/);
  assert.match(initial.headers.get("set-cookie"), /HttpOnly; SameSite=Lax/);
  const view = await initial.json(),
    body = JSON.stringify(command(view, founding("Copper Fox")));
  assert.equal((await handleGame(request("action", { body }), "action")).status, 401);
  assert.equal(
    (
      await handleGame(
        request("action", { body, headers: { cookie, origin: "https://other.invalid" } }),
        "action",
      )
    ).status,
    403,
  );
  assert.equal(
    (await handleGame(request("state", { headers: { host: "other.invalid" } }), "state")).status,
    403,
  );
  assert.equal(
    (await handleGame(request("state", { headers: { "sec-fetch-site": "cross-site" } }), "state")).status,
    403,
  );
  assert.equal((await handleGame(request("action", { method: "GET" }), "action")).status, 405);
  assert.equal(
    (
      await handleGame(
        request("action", { body, headers: { cookie, "content-type": "text/plain" } }),
        "action",
      )
    ).status,
    415,
  );
  assert.equal(
    (await handleGame(request("action", { body: "{", headers: { cookie } }), "action")).status,
    400,
  );
  assert.equal(
    (await handleGame(request("action", { body: " ".repeat(4097), headers: { cookie } }), "action")).status,
    413,
  );
  const response = await handleGame(request("action", { body, headers: { cookie } }), "action");
  assert.equal(response.status, 200);
  const joined = await response.json();
  assert.equal(
    (await (await handleGame(request("state", { headers: { cookie } }), "state")).json()).me,
    joined.me,
  );
  assert.equal((await (await handleGame(request("state"), "state")).json()).world.company, null);
});

test("unconfigured and non-site runtimes fail closed even when local mode is requested", async () => {
  const oldLocal = process.env.COMMON_SEAS_LOCAL,
    oldContainer = process.env.CONTAINER_APP_NAME;
  try {
    for (const container of [undefined, "another-container"]) {
      if (container === undefined) {
        delete process.env.COMMON_SEAS_LOCAL;
        delete process.env.CONTAINER_APP_NAME;
      } else {
        process.env.COMMON_SEAS_LOCAL = "1";
        process.env.CONTAINER_APP_NAME = container;
      }
      const { handleGame } = await import(`./runtime.mjs?disabled=${container}`);
      const response = await handleGame(
        new Request("https://corgtex.com/api/game/state", {
          headers: { host: "corgtex.com" },
        }),
        "state",
      );
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("set-cookie"), null);
    }
  } finally {
    if (oldLocal === undefined) delete process.env.COMMON_SEAS_LOCAL;
    else process.env.COMMON_SEAS_LOCAL = oldLocal;
    if (oldContainer === undefined) delete process.env.CONTAINER_APP_NAME;
    else process.env.CONTAINER_APP_NAME = oldContainer;
  }
});
