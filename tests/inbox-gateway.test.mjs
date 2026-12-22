import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import WebSocket from "ws";
import { PhoneAuth } from "../src/auth.mjs";
import { createGateway, listen } from "../src/gateway.mjs";
import {
  pendingMethod,
  respondMethod,
  questionMethod,
  createInbox,
} from "../src/inbox.mjs";
const config = {
  deviceId: "pc",
  deviceName: "Example",
  relay: { endpoint: "https://test.example" },
};
const question = {
  id: 9,
  conversationId: "thread-B",
  method: questionMethod,
  receivedAtIso: "2026-01-02T00:00:00.000Z",
  params: {
    async: true,
    questions: [
      {
        id: '["request_user_input_async","q",0]',
        question: "Which?",
        options: [{ label: "A" }, { label: "B" }],
      },
      { id: "note", question: "Details?" },
    ],
  },
};
const answer = {
  answers: {
    [question.params.questions[0].id]: { answers: ["B"] },
    note: { answers: ["Details"] },
  },
};
const inbox = "/phone-api/inbox?deviceId=pc";
const live = "/phone-api/live?deviceId=pc";
async function setup(t) {
  const auth = new PhoneAuth(config, {
    phones: [],
    sessions: [],
    pairing: null,
  });
  const pair = async () =>
    auth.pair({ deviceId: "pc", code: (await auth.pairCode()).code });
  const phone = await pair();
  const headers = ({ token } = phone) => ({
    cookie: "bridge_phone_session=" + token + "; codex_phone_page=tab",
    origin: config.relay.endpoint,
  });
  const events = new EventEmitter();
  events.epoch = "one";
  const writes = [];
  const state = { rows: [], writes, events, auth, phone, pair, headers };
  const notify = (method, params) =>
    events.emit("event", { kind: "notification", payload: { method, params } });
  const gateway = createGateway({
    config,
    auth,
    nativeEvents: events,
    async nativeRPC(method, params, options) {
      if (method === pendingMethod) return state.rows;
      assert.equal(method, respondMethod);
      assert.equal(options.authorized(), true);
      assert.equal(options.epoch, events.epoch);
      writes.push(params);
      if (state.dispatch) return state.dispatch();
      state.rows = state.rows.filter((row) => row.id !== params.id);
      notify("server/request/resolved", {
        id: params.id,
        conversationId: params.threadId,
        method: params.expectedMethod,
      });
      return {};
    },
    upstream: {
      attachWebSocket() {},
      app(_req, res) {
        res.end("mock");
      },
    },
    recovery: async () => ({ ok: true, epoch: "one" }),
  });
  t.after(() => gateway.close());
  const base = "http://127.0.0.1:" + (await listen(gateway.server, 0));
  const get = (path = inbox, opts = {}) =>
    fetch(base + path, { headers: headers(), ...opts });
  const post = (token, result, who = phone, extra = {}) =>
    get("/phone-api/inbox/respond", {
      method: "POST",
      headers: { ...headers(who), "content-type": "application/json" },
      body: JSON.stringify({ deviceId: "pc", token, result, ...extra }),
    });
  const snapshot = async () => (await (await get()).json()).data;
  const socket = (path = live, h = headers()) =>
    new WebSocket(base.replace("http:", "ws:") + path, { headers: h });
  return Object.assign(state, { notify, socket, get, post, snapshot });
}
const frame = async (socket) =>
  JSON.parse(
    (await once(socket, "message", { signal: AbortSignal.timeout(3000) }))[0],
  );
test("a cross-thread question wakes the phone, stays scoped and resolves without a second turn", async (t) => {
  const s = await setup(t);
  const ws = s.socket();
  assert.equal((await frame(ws)).type, "sync");
  const notice = frame(ws);
  s.rows = [question];
  s.notify("server/request", question);
  const message = await notice;
  assert.equal(message.type, "pending");
  assert.equal(message.threadId, "thread-B");
  assert(!JSON.stringify(message).includes("Which?"));
  const [row] = await s.snapshot();
  assert.deepEqual(row.params, question.params);
  assert.equal((await s.snapshot())[0].token, row.token);
  const other = await s.pair();
  assert.equal((await s.post(row.token, answer, other)).status, 409);
  for (const bad of [
    { decision: "accept" },
    { answers: {} },
    { answers: { ...answer.answers, extra: 1 } },
    { answers: { ...answer.answers, note: { answers: [" "] } } },
    {
      answers: {
        ...answer.answers,
        [question.params.questions[0].id]: { answers: ["C"] },
      },
    },
  ])
    assert.equal((await s.post(row.token, bad)).status, 422);
  const done = frame(ws);
  assert.equal((await s.post(row.token, answer)).status, 200);
  assert.equal((await done).type, "resolved");
  assert.deepEqual(s.writes, [
    {
      id: 9,
      threadId: "thread-B",
      expectedMethod: questionMethod,
      expectedReceivedAtIso: question.receivedAtIso,
      result: answer,
    },
  ]);
  assert.deepEqual(await s.snapshot(), []);
  assert.equal((await s.post(row.token, answer)).status, 409);
  ws.close();
});
test("live connections share session and origin checks, not the chat reload epoch", async (t) => {
  const s = await setup(t);
  for (const [path, h] of [
    [live, {}],
    [live, { ...s.headers(), origin: "https://wrong.example" }],
    [live + "&deviceId=pc"],
    ["/phone-api/live"],
    ["/phone-api/live?deviceId=other"],
  ]) {
    const ws = s.socket(path, h);
    const [, res] = await once(ws, "unexpected-response");
    assert.equal(res.statusCode, 401);
    res.resume();
    ws.on("error", () => {});
    ws.terminate();
  }
  assert.equal((await s.get(inbox, { headers: {} })).status, 401);
  assert.equal((await s.get(inbox + "&deviceId=pc")).status, 409);
  const epoch = async () =>
    (await (await s.get("/phone-api/recovery?pageId=tab")).json()).epoch;
  const start = await epoch();
  const first = s.socket();
  await frame(first);
  const closed = once(first, "close");
  first.close();
  await closed;
  assert.equal(await epoch(), start);
  const second = s.socket();
  await frame(second);
  const revoked = once(second, "close");
  await s.auth.revoke(s.phone.phoneId);
  await revoked;
  assert.equal((await s.get()).status, 401);
  assert.equal((await s.post("x", answer)).status, 401);
});
test("snapshot replaced, desktop answered, or epoch changed: stale reply cannot dispatch", async (t) => {
  const s = await setup(t);
  s.rows = [question];
  const [{ token }] = await s.snapshot();
  s.rows = [
    {
      ...question,
      params: { questions: [{ id: "a", question: "Something else" }] },
    },
  ];
  assert.equal((await s.post(token, answer)).status, 409);
  s.rows = [];
  assert.equal((await s.post(token, answer)).status, 409);
  s.rows = [question];
  s.events.epoch = "two";
  assert.equal((await s.post(token, answer)).status, 409);
  assert.equal(s.writes.length, 0);
});
test("simultaneous phone answers execute once and transport uncertainty is not a success", async (t) => {
  const s = await setup(t);
  s.rows = [question];
  const [{ token }] = await s.snapshot();
  const gate = Promise.withResolvers(),
    started = Promise.withResolvers();
  s.dispatch = async () => {
    started.resolve();
    await gate.promise;
    throw Error("private desktop command");
  };
  const first = s.post(token, answer);
  await started.promise;
  assert.equal((await s.post(token, answer)).status, 409);
  gate.resolve();
  const response = await first;
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "response_unconfirmed" });
  assert.equal(s.writes.length, 1);
});
test("approval decisions cannot enlarge a requested grant", async (t) => {
  const s = await setup(t);
  for (const kind of ["permissions", "commandExecution", "fileChange"]) {
    const permissions = { network: { enabled: true } };
    s.rows = [
      {
        ...question,
        method: "item/" + kind + "/requestApproval",
        params: { permissions, availableDecisions: ["accept", "decline"] },
      },
    ];
    const [{ token }] = await s.snapshot();
    for (const bad of [
      { scope: "session", permissions },
      { scope: "turn", permissions: { ...permissions, extra: true } },
      { decision: "acceptForSession" },
      { decision: "accept", extra: true },
    ]) {
      assert.equal((await s.post(token, bad)).status, 422);
    }
    const valid =
      kind === "permissions"
        ? { scope: "turn", permissions }
        : { decision: "decline" };
    assert.equal((await s.post(token, valid)).status, 200);
  }
  assert.equal(s.writes.length, 3);
});
test("authorization rechecked after the desktop responds, before exposure or dispatch", async () => {
  let valid = true;
  const run = createInbox({
    deviceId: "pc",
    nativeRPC: async () => {
      valid = false;
      return [question];
    },
  });
  assert.equal((await run("phone", () => valid)).status, 401);
});
