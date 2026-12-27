import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createHistoryPages } from "../src/history-pages.mjs";
import { createThreadReadCache } from "../src/thread-read-cache.mjs";
import { createGateway, listen } from "../src/gateway.mjs";
import { PhoneAuth } from "../src/auth.mjs";

function history(id, version, length = 1) {
  return {
    threadTurnStartIndex: 0,
    thread: {
      id,
      turns: Array.from({ length }, (_, i) => ({
        id: "turn" + i,
        items: [{ type: "agentMessage", text: "x".repeat(1024) }],
      })),
    },
    version,
  };
}

test("three consecutive pages of 500 turns use one read, head and unknown cursors refresh", async (t) => {
  let reads = 0;
  const config = {
    deviceId: "pc",
    relay: { endpoint: "https://example.test" },
  };
  const auth = new PhoneAuth(config, {
    phones: [],
    sessions: [],
    pairing: null,
  });
  const grant = await auth.pair({
    deviceId: "pc",
    code: (await auth.pairCode()).code,
  });
  const nativeEvents = new EventEmitter();
  const gateway = createGateway({
    config,
    auth,
    nativeEvents,
    upstream: { attachWebSocket() {} },
    nativeRPC(method, params) {
      assert.equal(method, "thread/read");
      assert.equal(params.codexPhoneFullHistory, true);
      return history(params.threadId, ++reads, 500);
    },
  });
  t.after(() => gateway.close());
  const port = await listen(gateway.server, 0);
  const read = (before = "") =>
    fetch(
      "http://127.0.0.1:" +
        port +
        "/codex-api/thread-turn-page?threadId=a&deviceId=pc&limit=50" +
        (before ? "&beforeTurnId=" + before : ""),
      { headers: { cookie: "bridge_phone_session=" + grant.token } },
    );
  let before;
  for (let i = 0; i < 3; i++) {
    const response = await read(before);
    assert.equal(response.status, 200);
    const { result, hasMoreOlder, startTurnIndex } = await response.json();
    assert.equal(hasMoreOlder, true);
    assert.equal(startTurnIndex, 450 - i * 50);
    assert.equal(result.thread.turns.length, 50);
    before = result.thread.turns[0].id;
    assert.equal(before, "turn" + (450 - i * 50));
    assert.equal(result.threadTurnStartIndex, 0);
  }
  assert.equal(reads, 1);
  assert.equal((await (await read()).json()).result.version, 2);
  const missing = await read("missing");
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).error, "history_cursor_changed");
  assert.equal(reads, 3);
  assert.equal((await (await read("turn450")).json()).result.version, 3);
  nativeEvents.emit("disconnect");
  assert.equal((await (await read("turn450")).json()).result.version, 4);
  await auth.revoke(grant.phoneId);
  assert.equal((await read("turn450")).status, 401);
  assert.equal(reads, 4);
});

test("invalidation follows the phone, native thread and driver lifecycle", async () => {
  let reads = 0;
  const driver = new EventEmitter();
  const pages = createHistoryPages((id) => history(id, ++reads), driver);
  const read = async (id, phone = "one") =>
    (await pages.read(id, "turn0", phone)).version;
  assert.equal(await read("a"), 1);
  assert.equal(await read("a", "two"), 2);
  assert.equal(await read("b"), 3);
  driver.emit("event", {
    kind: "notification",
    payload: { method: "turn/started", params: { threadId: "a" } },
  });
  assert.equal(await read("b"), 3);
  assert.equal(await read("a"), 4);
  assert.equal(await read("a", "two"), 5);
  pages.revoke("one");
  assert.equal(await read("a", "two"), 5);
  assert.equal(await read("a"), 6);
  driver.emit("event", {
    kind: "conversationState",
    payload: { threadId: "a" },
  });
  assert.equal(await read("a"), 7);
  driver.emit("disconnect");
  assert.equal(await read("a"), 8);
  driver.emit("ready");
  assert.equal(await read("a"), 9);
  pages.close();
  assert.deepEqual(driver.eventNames(), []);
  await assert.rejects(read("a"), /gateway_closed/);
});

test("item deltas keep the snapshot and cursor membership is O(1)", async () => {
  const driver = new EventEmitter();
  let reads = 0;
  const pages = createHistoryPages((id) => history(id, ++reads, 4), driver);
  const result = await pages.read("a", null, "phone");
  result.thread.turns.some = () => {
    throw Error("cursor scan should not run");
  };
  driver.emit("event", {
    kind: "notification",
    payload: {
      method: "item/agentMessage/delta",
      params: { threadId: "a", delta: "ignored" },
    },
  });
  assert.equal((await pages.read("a", "turn2", "phone")).version, 1);
  assert.equal(reads, 1);
  pages.close();
});

test("late native reads cannot replace fresh pages or repopulate an invalidated slot", async (t) => {
  const driver = new EventEmitter();
  let pending,
    reads = 0;
  const pages = createHistoryPages(
    (id) => pending?.promise ?? history(id, ++reads),
    driver,
  );
  t.after(() => pages.close());
  const read = (before = "turn0") => pages.read("a", before, "phone");
  for (const invalidate of [
    () => driver.emit("disconnect"),
    () => pages.revoke("phone"),
    () =>
      driver.emit("event", {
        kind: "turnCompleted",
        payload: { conversationId: "a" },
      }),
    () => read(null),
  ]) {
    const delayed = (pending = Promise.withResolvers());
    const old = read(null);
    pending = null;
    const expected = reads + 1;
    await invalidate();
    delayed.resolve(history("a", -1));
    await old;
    assert.equal((await read()).version, expected);
    assert.equal(reads, expected);
  }
});

test("wrong threads, failed reads, oversized data, expired and evicted pages are never reused", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  let reads = 0;
  const pages = createHistoryPages((id) => {
    reads++;
    if (reads === 1) return history("other", reads);
    if (reads === 2) throw Error("offline");
    if (reads === 3)
      return { ...history(id, reads), inline: "x".repeat(5 * 1024 * 1024) };
    return history(id, reads);
  });
  t.after(() => pages.close());
  const read = (id = "a") => pages.read(id, "turn0", "phone");
  await assert.rejects(read(), /native_history_unavailable/);
  await assert.rejects(read(), /offline/);
  await read();
  assert.equal((await read()).version, 4);
  t.mock.timers.tick(21000);
  assert.equal((await read()).version, 5);
  for (const id of ["b", "c", "d", "e"]) await read(id);
  assert.equal((await read()).version, 10);
});

test("shared read cache bounds entries and does not repopulate after invalidation", async () => {
  let calls = 0;
  const pending = Promise.withResolvers();
  const cache = createThreadReadCache(
    async (threadId) => {
      calls++;
      if (threadId === "slow")
        return calls === 1 ? pending.promise : { thread: { id: threadId, fresh: true } };
      return { thread: { id: threadId } };
    },
    { maxEntries: 2, ttlMs: 60000 },
  );
  const slow = cache.read("slow");
  cache.invalidate("slow");
  const fresh = cache.read("slow");
  await Promise.resolve();
  assert.equal(calls, 2);
  pending.resolve({ thread: { id: "slow", stale: true } });
  assert.equal((await slow).thread.stale, true);
  assert.equal((await fresh).thread.fresh, true);
  assert.equal(cache.size, 1);
  await cache.read("a");
  await cache.read("b");
  await cache.read("c");
  assert.equal(cache.size, 2);
  assert.equal(calls, 5);
});
