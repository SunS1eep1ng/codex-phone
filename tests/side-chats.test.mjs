import test from "node:test";
import assert from "node:assert/strict";
import { loadSideChats, parseSideChatQuery } from "../src/side-chats.mjs";
import { createGateway, listen } from "../src/gateway.mjs";
import { PhoneAuth } from "../src/auth.mjs";

const parent = { id: "main", name: "Main", attachedToThreadId: null };
const side = {
  id: "side",
  name: "  Review\nPRIVATE",
  attachedToThreadId: parent.id,
  canAcceptDirectInput: true,
  updatedAt: 1800000000123,
  status: { type: "active" },
  cwd: "PRIVATE",
  turns: [{ items: ["PRIVATE"] }],
};
const rpc =
  (thread, data = [], nextCursor = null) =>
  (method) => {
    if (method === "thread/read") return { thread };
    assert.equal(method, "thread/list");
    return { data, nextCursor };
  };

test("only the owning thread's side chats are listed, even from a sibling page", async () => {
  const calls = [];
  const cursor = "opaque:/+==";
  const result = await loadSideChats(
    (method, params) => {
      calls.push([method, params]);
      return rpc(
        side,
        [
          side,
          { ...side, name: "duplicate" },
          {
            id: "empty",
            attachedToThreadId: "main",
            canAcceptDirectInput: false,
          },
          ...[
            { source: { subAgent: {} } },
            { threadSource: "subagent" },
            { parentThreadId: "main" },
            { archived: true },
            { ephemeral: true },
          ].map((props, i) => ({ ...side, id: "private-" + i, ...props })),
        ],
        "next",
      )(method);
    },
    side.id,
    cursor,
  );
  assert.deepEqual(calls, [
    ["thread/read", { threadId: side.id, includeTurns: false }],
    [
      "thread/list",
      {
        attachedToThreadId: parent.id,
        currentAccountOnly: false,
        archived: false,
        modelProviders: [],
        sortKey: "updated_at",
        limit: 40,
        cursor,
      },
    ],
  ]);
  const current = { id: "side", name: "Review", canAcceptDirectInput: true };
  assert.deepEqual(result, {
    parentId: parent.id,
    current,
    data: [
      { ...current, updatedAt: 1800000000, inProgress: true },
      {
        id: "empty",
        name: "",
        updatedAt: 0,
        inProgress: false,
        canAcceptDirectInput: false,
      },
    ],
    nextCursor: "next",
  });
});

test("a supported empty page is distinct from missing attachment capabilities", async () => {
  assert.deepEqual(await loadSideChats(rpc(parent), parent.id), {
    parentId: parent.id,
    current: { id: "main", name: "Main", canAcceptDirectInput: null },
    data: [],
    nextCursor: null,
  });
  const preview = "🌳".repeat(500);
  const { data } = await loadSideChats(
    rpc(parent, [
      { ...side, name: " ", preview },
      { ...side, id: "second", name: preview, canAcceptDirectInput: "yes" },
    ]),
    parent.id,
  );
  assert.equal(data[0].name, "🌳".repeat(72));
  assert.equal(data[1].name, "🌳".repeat(160));
  assert.equal(data[1].canAcceptDirectInput, null);
  for (const missing of [
    rpc({ id: parent.id }),
    rpc(parent, [{ id: "unknown", forkedFromId: parent.id }]),
    rpc(parent, [{ ...parent, id: "ordinary" }]),
    () => {
      throw Object.assign(Error("PRIVATE"), { code: -32601 });
    },
  ])
    await assert.rejects(loadSideChats(missing, parent.id), {
      message: "side_chats_unsupported",
    });
});

test("mismatched identity, unrelated results, broken pages and repeated cursors fail closed", async () => {
  for (const bad of [
    rpc(side),
    rpc({ ...parent, attachedToThreadId: "main" }),
    rpc({ ...parent, source: "subAgentReview" }),
    rpc(parent, [side, { ...side, attachedToThreadId: "another" }]),
    rpc(parent, [{ ...side, id: parent.id }]),
    rpc(parent, Array(41).fill(side)),
    rpc(parent, null),
    rpc(parent, [], "cursor"),
    rpc(parent, [], "\u0000"),
    () => {
      throw Error("PRIVATE");
    },
  ])
    await assert.rejects(loadSideChats(bad, parent.id, "cursor"), {
      message: "side_chats_unavailable",
    });
});

const deviceId = "test-computer";
const valid = "deviceId=" + deviceId + "&threadId=main";
test("the query is scoped to one computer, one thread and an optional opaque cursor", () => {
  const parse = (q) => parseSideChatQuery(new URLSearchParams(q), deviceId);
  assert.deepEqual(parse(valid + "&cursor=page%3A%2F%2B%3D"), {
    threadId: "main",
    cursor: "page:/+=",
  });
  assert.deepEqual(parse("deviceId=other&threadId=main"), {
    status: 409,
    error: "wrong_computer",
  });
  for (const query of [
    "threadId=main",
    "deviceId=test-computer",
    "deviceId=test-computer&threadId=../",
    "deviceId=test-computer&threadId=" + "x".repeat(129),
    valid + "&threadId=main",
    valid + "&deviceId=test-computer",
    valid + "&limit=1",
    valid + "&cursor=a&cursor=b",
    valid + "&cursor=",
    valid + "&cursor=%00",
    valid + "&cursor=" + "x".repeat(2049),
  ])
    assert.equal(parse(query).status, 400);
});

test("the gateway enforces authorization before and after side chat discovery", async (t) => {
  const config = { deviceId, relay: { endpoint: "https://desktop.test" } };
  let now = Date.now(),
    calls = 0,
    mode = "success";
  const auth = new PhoneAuth(
    config,
    { phones: [], sessions: [] },
    { now: () => now },
  );
  const { token, phoneId } = await auth.pair({
    deviceId,
    ...(await auth.pairCode()),
  });
  const gateway = createGateway({
    config,
    auth,
    upstream: { attachWebSocket() {} },
    async nativeRPC(method) {
      calls++;
      if (method === "thread/list") {
        if (mode === "expire") now += 29 * 86400000;
        if (mode === "revoke") await auth.revoke(phoneId);
        if (mode === "unsupported") return { data: [parent] };
        if (mode === "failure") throw Error("PRIVATE");
      }
      return rpc(parent, [side])(method);
    },
  });
  const port = await listen(gateway.server, 0);
  t.after(() => gateway.close());
  const request = async (query = valid, options = {}) => {
    const response = await fetch(
      "http://127.0.0.1:" + port + "/phone-api/side-chats?" + query,
      {
        headers: { cookie: "bridge_phone_session=" + token },
        ...options,
      },
    );
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await request(valid, { headers: {} })).status, 401);
  assert.equal((await request(valid, { method: "POST" })).status, 405);
  assert.equal((await request("deviceId=other&threadId=main")).status, 409);
  assert.equal((await request("threadId=main")).status, 400);
  assert.equal(calls, 0);
  const success = await request();
  assert.equal(success.status, 200);
  assert.equal(success.body.data[0].id, side.id);
  assert.doesNotMatch(JSON.stringify(success), /PRIVATE/);
  mode = "unsupported";
  assert.deepEqual(await request(), {
    status: 503,
    body: { error: "side_chats_unsupported" },
  });
  mode = "failure";
  assert.deepEqual(await request(), {
    status: 503,
    body: { error: "side_chats_unavailable" },
  });
  mode = "expire";
  assert.deepEqual(await request(), {
    status: 401,
    body: { error: "phone_not_authorized" },
  });
  now -= 29 * 86400000;
  mode = "revoke";
  // Revocation immediately closes every in-flight response for this phone.
  await assert.rejects(request(), TypeError);
  assert.equal((await request()).status, 401);
  assert.equal(calls, 10);
});
