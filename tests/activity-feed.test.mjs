import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  compactActivityPage,
  trackActivityTurns,
} from "../src/activity-feed.mjs";
import { PhoneAuth } from "../src/auth.mjs";
import { createGateway, listen } from "../src/gateway.mjs";

const listMethod = "thread/list";
const pendingMethod = "codex-web/local/server-requests/pending";
const approval = "item/commandExecution/requestApproval";
const deviceId = "test-desktop";

test("activity only reports explicit terminal outcomes, never idle, interruption or a previous turn", () => {
  const data = [
    { id: "idle", status: "idle" },
    { id: "done", turnStatus: "completed" },
    { id: "error", turns: [{ status: "failed", items: ["PRIVATE"] }] },
    {
      id: "stopped",
      turns: [{ status: "completed" }, { status: "interrupted" }],
    },
    { id: "busy", status: { type: "active" }, turnStatus: "completed" },
    { id: "unknown", turnStatus: "PRIVATE" },
  ];
  const page = compactActivityPage({ data }, []);
  assert.deepEqual(
    page.data.map((row) => row.turnStatus),
    [undefined, "completed", "failed", undefined, undefined, undefined],
  );
  assert.doesNotMatch(JSON.stringify(page), /PRIVATE/);
});

test("native turn tracker enriches only known list rows and invalidates superseded, stale and disconnected outcomes", async () => {
  const driver = new EventEmitter();
  let now = 1800000000123;
  const row = { id: "task", updatedAt: Math.floor(now / 1000), turns: [] };
  driver.rpc = async (method, params) =>
    method === listMethod ? { data: [row] } : params;
  const tracker = trackActivityTurns(driver, () => now);
  const report = async () => (await tracker.rpc(listMethod)).data[0].turnStatus;
  const emit = (method, status, id = "a") =>
    driver.emit("event", {
      kind: "notification",
      payload: {
        method,
        params: { threadId: row.id, turn: { status, id, items: ["PRIVATE"] } },
      },
    });
  const complete = (status = "completed", id) =>
    emit("turn/completed", status, id);
  driver.emit("event", {
    kind: "turnCompleted",
    payload: { threadId: row.id },
  });
  assert.equal(await report(), undefined);
  complete();
  assert.equal(await report(), "completed");
  const resultAt = async () =>
    compactActivityPage(await tracker.rpc(listMethod), []).data[0].resultAt;
  const first = await resultAt();
  assert.equal(first, now);
  now++;
  complete();
  assert.equal(await resultAt(), first);
  assert.equal(row.turnStatus, undefined);
  assert.doesNotMatch(JSON.stringify(await tracker.rpc(listMethod)), /PRIVATE/);
  assert.equal(await tracker.rpc("thread/read", row), row);
  emit("turn/started", "inProgress", "b");
  complete();
  assert.equal(await report(), undefined);
  complete("failed", "b");
  assert.equal(await report(), "failed");
  driver.emit("event", {
    kind: "conversationState",
    payload: { threadId: row.id, active: true },
  });
  assert.equal(await report(), undefined);
  complete();
  row.updatedAt = now + 1;
  assert.equal(await report(), undefined);
  row.updatedAt = now;
  assert.equal(await report(), undefined);
  complete();
  row.status = "active";
  assert.equal(await report(), undefined);
  row.status = "idle";
  assert.equal(await report(), undefined);
  complete();
  driver.emit("disconnect");
  assert.equal(await report(), undefined);
  complete();
  complete("interrupted");
  assert.equal(await report(), undefined);
  complete();
  now += 86400001;
  assert.equal(await report(), undefined);
  complete();
  tracker.close();
  assert.equal(await report(), undefined);
  assert.equal(driver.listenerCount("event"), 0);
  assert.equal(driver.listenerCount("disconnect"), 0);
});

async function setup(t, nativeRPC) {
  let now = Date.now();
  const config = { deviceId, relay: { endpoint: "https://isolated.test" } };
  const auth = new PhoneAuth(
    config,
    { phones: [], sessions: [], pairing: null },
    { now: () => now },
  );
  const { code } = await auth.pairCode();
  const { token, phoneId } = await auth.pair({ deviceId, code });
  const calls = [];
  const gateway = createGateway({
    config,
    auth,
    upstream: {
      attachWebSocket() {},
      app() {
        throw Error("unexpected upstream request");
      },
    },
    nativeRPC:
      nativeRPC &&
      ((method, params) => {
        calls.push([method, params]);
        return nativeRPC(method, params);
      }),
  });
  const port = await listen(gateway.server, 0);
  t.after(() => gateway.close());
  return {
    calls,
    expire() {
      now += 29 * 86400000;
    },
    revoke: () => auth.revoke(phoneId),
    async request(query = "", options = {}) {
      const response = await fetch(
        "http://127.0.0.1:" + port + "/phone-api/activity" + query,
        {
          headers: { cookie: "bridge_phone_session=" + token },
          ...options,
        },
      );
      assert.equal(response.headers.get("cache-control"), "no-store");
      return { status: response.status, body: await response.json() };
    },
  };
}

test("activity projects only summaries and approval markers from two concurrent native calls", async (t) => {
  const list = Promise.withResolvers();
  const requests = Promise.withResolvers();
  const cursor = "page:/+a=";
  const env = await setup(t, (method) => {
    // Neither result is available until both requests have been dispatched.
    if (method === listMethod) {
      requests.resolve([
        {
          id: 1,
          conversationId: "main",
          method: approval,
          params: { command: "PRIVATE" },
        },
        {
          params: { thread_id: "older", reason: "PRIVATE" },
          method: "item/tool/requestUserInput",
        },
        { conversationId: "child", method: approval },
        { conversationId: "scratch", method: approval },
        { conversationId: "main", method: "/PRIVATE" },
        { method: approval },
        null,
      ]);
      return list.promise;
    }
    assert.equal(method, pendingMethod);
    list.resolve({
      data: [
        {
          id: "main",
          name: "  Fix reload  ",
          preview: "PRIVATE",
          source: "appServer",
          updatedAt: 1800000123456,
          path: "/PRIVATE",
          cwd: "C:\\Users\\PRIVATE\\project\\",
          gitInfo: { branch: "PRIVATE" },
          status: {
            type: "active",
            details: "PRIVATE",
            activeFlags: [
              "waitingOnApproval",
              { command: "PRIVATE" },
              "PRIVATE",
            ],
          },
          hasUnreadTurn: true,
          turns: [{ text: "PRIVATE" }],
        },
        {
          id: "other",
          preview: "First line\nPRIVATE",
          cwd: "/PRIVATE/two/",
          updatedAt: 1800000000,
          status: "inProgress",
        },
        {
          id: "last",
          preview: "一".repeat(100) + "PRIVATE",
          cwd: "D:\\",
          status: "idle",
        },
        { id: "child", source: { subAgent: { threadSpawn: "PRIVATE" } } },
        { id: "nested", source: { subagent: "review" } },
        { id: "review", source: "subAgentReview" },
        { id: "scratch", ephemeral: true },
        { id: "old", archived: true },
        { id: "/PRIVATE" },
        null,
      ],
      nextCursor: cursor,
      extra: "PRIVATE",
    });
    return requests.promise;
  });
  const result = await env.request("?deviceId=" + deviceId, {
    signal: AbortSignal.timeout(3000),
  });
  assert.deepEqual(env.calls, [
    [
      listMethod,
      {
        archived: false,
        limit: 40,
        sortKey: "updated_at",
        modelProviders: [],
        cursor: null,
      },
    ],
    [pendingMethod, null],
  ]);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  assert.deepEqual(result, {
    status: 200,
    body: {
      data: [
        {
          id: "main",
          name: "Fix reload",
          project: "project",
          updatedAt: 1800000123,
          status: { type: "active", activeFlags: ["waitingOnApproval"] },
          inProgress: true,
          hasUnreadTurn: true,
        },
        {
          id: "other",
          name: "First line",
          project: "two",
          updatedAt: 1800000000,
          status: "inProgress",
          inProgress: true,
          hasUnreadTurn: false,
        },
        {
          id: "last",
          name: "一".repeat(72),
          project: "",
          updatedAt: 0,
          status: "idle",
          inProgress: false,
          hasUnreadTurn: false,
        },
      ],
      nextCursor: cursor,
      pending: [
        { conversationId: "main", method: approval },
        { conversationId: "older", method: "item/tool/requestUserInput" },
      ],
      pendingUnavailable: false,
    },
  });
});

test("pagination passes the exact opaque cursor and fetches only one bounded page", async (t) => {
  const cursor = "page:/+a=";
  const env = await setup(t, () => ({
    data: Array.from({ length: 45 }, (_, i) => ({ id: "thread-" + i })),
    nextCursor: { details: "PRIVATE" },
  }));
  const { status, body } = await env.request(
    "?cursor=" + encodeURIComponent(cursor),
  );
  assert.equal(status, 200);
  assert.equal(body.data.length, 40);
  assert.equal(body.nextCursor, null);
  assert.deepEqual(body.pending, []);
  assert.equal(body.pendingUnavailable, false);
  assert.deepEqual(env.calls, [
    [
      listMethod,
      {
        archived: false,
        limit: 40,
        sortKey: "updated_at",
        modelProviders: [],
        cursor,
      },
    ],
  ]);
});

test("invalid requests, origin, device, expired and revoked authorization never reach Desktop", async (t) => {
  const env = await setup(t, () => {
    throw Error("unexpected RPC");
  });
  assert.equal((await env.request("", { headers: {} })).status, 401);
  assert.equal(
    (await env.request("", { headers: { origin: "https://other.test" } }))
      .status,
    403,
  );
  assert.equal((await env.request("", { method: "POST" })).status, 405);
  assert.deepEqual(await env.request("?deviceId=another"), {
    status: 409,
    body: { error: "wrong_computer" },
  });
  for (const query of [
    "?cursor=",
    "?cursor=A&cursor=B",
    "?cursor=%00",
    "?cursor=" + "x".repeat(2049),
    "?deviceId=test-desktop&deviceId=test-desktop",
    "?limit=300",
    "?includeTurns=true",
  ])
    assert.equal((await env.request(query)).status, 400);
  await env.revoke();
  assert.equal((await env.request()).status, 401);
  assert.deepEqual(env.calls, []);
  const expired = await setup(t, () => []);
  expired.expire();
  assert.equal((await expired.request()).status, 401);
  assert.deepEqual(expired.calls, []);
});

test("activity checks authorization again before starting a native feed read", async (t) => {
  const authorizationChecks = [];
  const nativeCalls = [];
  const auth = {
    listeners: new Set(),
    authorized() {
      authorizationChecks.push(true);
      return authorizationChecks.length === 1 ? { phoneId: "phone" } : null;
    },
  };
  const gateway = createGateway({
    config: { deviceId, relay: { endpoint: "https://isolated.test" } },
    auth,
    upstream: { attachWebSocket() {}, app() {} },
    nativeRPC: async (...args) => {
      nativeCalls.push(args);
      throw Error("native_read_must_not_start");
    },
  });
  const port = await listen(gateway.server, 0);
  t.after(() => gateway.close());
  const response = await fetch(
    `http://127.0.0.1:${port}/phone-api/activity?deviceId=${deviceId}`,
  );
  assert.equal(response.status, 401);
  assert.deepEqual(authorizationChecks, [true, true]);
  assert.deepEqual(nativeCalls, []);
});

test("authorization is rechecked when a native request outlives its phone session", async (t) => {
  const env = await setup(t, (method) => {
    env.expire();
    return method === listMethod ? { data: [{ id: "PRIVATE" }] } : [];
  });
  assert.deepEqual(await env.request(), {
    status: 401,
    body: { error: "phone_not_authorized" },
  });
});

test("pending failures leave the conversation list usable without exposing exceptions", async (t) => {
  const env = await setup(t, (method) => {
    if (method === listMethod) return { data: [{ id: "main" }] };
    throw Error("PRIVATE");
  });
  const { status, body } = await env.request();
  assert.equal(status, 200);
  assert.equal(body.data[0].id, "main");
  assert.equal(body.pendingUnavailable, true);
  assert.deepEqual(body.pending, []);
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE/);
});

test("missing, invalid and disconnected Desktop adapters return a fixed error", async (t) => {
  for (const nativeRPC of [
    undefined,
    () => ({ error: "PRIVATE" }),
    async () => {
      throw Error("PRIVATE");
    },
  ]) {
    const env = await setup(t, nativeRPC);
    assert.deepEqual(await env.request(), {
      status: 503,
      body: { error: "activity_unavailable" },
    });
  }
});
