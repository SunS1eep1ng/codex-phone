import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { EventEmitter } from "node:events";
import {
  installServiceManager,
  discoverServiceModules,
} from "../src/desktop-service.mjs";
import {
  createRendererBootstrapSource,
  createRendererCommandSource,
} from "../src/renderer-bootstrap.ts";

const url = "app://-/assets/app-shared-synthetic.js";
const tick = () => new Promise((resolve) => setImmediate(resolve));
function fixture({ initial = true } = {}) {
  const subscriptions = [],
    calls = [],
    released = [];
  const lease = (label) => {
    const result = Promise.resolve({
      [Symbol.dispose]() {
        released.push(label);
      },
    });
    result.onRpcBroken = () => {};
    result[Symbol.dispose] = () => {};
    return result;
  };
  const entries = [
    {
      summary: { conversationId: "native-thread" },
      requests: [
        {
          id: 42,
          method: "item/commandExecution/requestApproval",
          params: { threadId: "native-thread", command: "synthetic-command" },
        },
      ],
    },
  ];
  let hostListener, recentListener;
  const remote = {
    dup() {
      return this;
    },
    onRpcBroken() {},
    [Symbol.dispose]() {
      released.push("manager");
    },
    subscribe(request) {
      subscriptions.push(request);
      if (request.type === "host") {
        recentListener = request.listener;
        if (initial) queueMicrotask(() => request.listener(entries));
      }
      return lease(request.event || request.type);
    },
    async getConversation() {
      return entries[0];
    },
    async sendRequest(method, params) {
      calls.push({ method, params });
      return method === "thread/list"
        ? { data: [{ id: "native-thread" }] }
        : { thread: { id: "native-thread", turns: [] } };
    },
    async replyWithCommandExecutionApprovalDecision(...args) {
      calls.push({ reply: args });
    },
  };
  const service = {
    dup() {
      return this;
    },
    subscribe(host, listener) {
      assert.equal(host, "local");
      hostListener = listener;
      queueMicrotask(() => listener({ status: "ready", manager: remote }));
      return lease("registry");
    },
    [Symbol.dispose]() {
      released.push("service");
    },
  };
  const context = vm.createContext({
    setTimeout,
    clearTimeout,
    Symbol,
    loadModule: async (path) => {
      assert.equal(path, url);
      return { syntheticExport: { appServerManagers: service } };
    },
  });
  const start = (extra = {}) =>
    vm.runInContext(
      `(${installServiceManager.toString()})(${JSON.stringify({ moduleUrls: [url], managerKey: "synthetic_manager", timeoutMs: 50, ...extra })}, loadModule)`,
      context,
    );
  return {
    context,
    start,
    service,
    recent: (snapshot) => recentListener(snapshot),
    remote,
    entries,
    subscriptions,
    calls,
    released,
    host: (value) => hostListener(value),
  };
}

test("numeric Desktop entries reuse the loaded registry and preserve unchanged rows across partial snapshots", async () => {
  const f = fixture({ initial: false });
  const entry = "app://-/assets/1234.abcdef1234.js";
  const runtime = () => {
    throw Error("module factories must not execute");
  };
  runtime.c = {
    unused: { exports: { appServices: {} } },
    ready: { exports: { appServices: { appServerManagers: f.service } } },
  };
  const loaded = [];
  f.context.document = { scripts: [{ type: "module", src: entry }] };
  f.context.loadModule = async (url) => {
    loaded.push(url);
    return { __webpack_require__: runtime };
  };
  const started = f.start({
    timeoutMs: 1000,
    moduleUrls: [
      "app://-/assets/async/1234.abcdef1234.js",
      "app://-/assets/123.abcdef1234.js",
      "https://example.test/1234.abcdef1234.js",
      entry,
    ],
  });
  await tick();
  const row = (id) => ({ summary: { conversationId: id } });
  f.recent({ ids: ["a", "b"], rows: [row("b"), row("a")] });
  assert.equal((await started).kind, "desktop-service-rpc");
  assert.deepEqual(loaded, [entry]);
  const manager = f.context.synthetic_manager;
  const ids = () => Array.from(manager.getRecentConversations(), (e) => e.id);
  assert.deepEqual(ids(), ["a", "b"]);
  f.recent({ rows: [{ ...row("a"), isResponseInProgress: true }] });
  assert.equal(manager.isConversationStreaming("a"), true);
  assert.deepEqual(ids(), ["a", "b"]);
  f.recent({ ids: ["b", "a"], rows: [] });
  assert.deepEqual(ids(), ["b", "a"]);
  f.recent({ ids: ["a"], rows: [] });
  assert.equal(manager.getConversation("b"), null);
  f.recent({ ids: [], rows: [] });
  assert.deepEqual(ids(), []);
  manager.dispose();
});

test("new Desktop manager service continues native RPC without constructing a renderer manager", async () => {
  const f = fixture();
  const ready = await f.start();
  assert.equal(ready.kind, "desktop-service-rpc");
  const manager = f.context.synthetic_manager;
  assert.equal(manager.getHostId(), "local");
  assert.equal(manager.getRecentConversations()[0].id, "native-thread");
  await manager.sendRequest("thread/list", { limit: 1 });
  assert.equal(f.calls[0].method, "thread/list");
  manager.dispose();
  assert.equal(manager.disposed, true);
  assert(f.released.includes("registry"));
  assert(f.released.includes("recentThreads") || f.released.includes("host"));
  assert(f.released.includes("manager"));
  assert(f.released.includes("service"));
});

test("pending service approvals seed the existing adapter and respond through the native RPC capability", async () => {
  const f = fixture();
  await f.start();
  const events = [];
  f.context.synthetic_event = (value) => events.push(JSON.parse(value));
  await vm.runInContext(
    createRendererBootstrapSource("synthetic_event", "synthetic"),
    f.context,
  );
  const pending = await vm.runInContext(
    createRendererCommandSource(
      "rpc",
      { method: "codex-web/local/server-requests/pending" },
      "synthetic",
    ),
    f.context,
  );
  assert.equal(pending.length, 1);
  assert.equal(pending[0].params.command, "synthetic-command");
  await vm.runInContext(
    createRendererCommandSource(
      "rpc",
      {
        method: "codex-web/local/server-requests/respond",
        params: { id: 42, result: { decision: "accept" } },
      },
      "synthetic",
    ),
    f.context,
  );
  assert.deepEqual(f.calls[0].reply, ["native-thread", 42, "accept"]);
  assert(
    events.some((event) => event.payload?.method === "server/request/resolved"),
  );
  f.context.synthetic.dispose();
  assert.equal(f.context.synthetic_manager.disposed, true);
});

test("service notifications and completion events are forwarded and old callbacks stop after replacement", async () => {
  const f = fixture();
  await f.start();
  const manager = f.context.synthetic_manager,
    events = [];
  manager.addNotificationCallback(["turn/completed"], (event) =>
    events.push(event),
  );
  manager.addTurnCompletedListener((event) => events.push(event));
  const stream = f.subscriptions.find((s) => s.type === "notification");
  stream.listener({
    method: "turn/completed",
    params: { threadId: "native-thread" },
  });
  f.subscriptions
    .find((s) => s.event === "turn-completed")
    .listener({ conversationId: "native-thread" });
  assert.equal(events.length, 2);
  f.host({ status: "disconnected" });
  await assert.rejects(
    manager.sendRequest("thread/list", {}),
    /Compatible native Desktop manager required/,
  );
  stream.listener({ method: "turn/completed" });
  assert.equal(events.length, 2);
  await tick();
});

test("a missing initial snapshot or cancelled generation releases service capabilities without publishing", async () => {
  const absent = fixture({ initial: false });
  await assert.rejects(absent.start(), /snapshot timed out/);
  assert.equal(absent.context.synthetic_manager, undefined);
  assert(absent.released.includes("manager"));
  const cancelled = fixture();
  cancelled.context.synthetic_cancelled = true;
  await assert.rejects(
    cancelled.start({ generation: 1, familyNamespace: "synthetic" }),
    /lifecycle was cancelled/,
  );
  assert.equal(cancelled.context.synthetic_manager, undefined);
  assert(cancelled.released.includes("service"));
});

test("service discovery only imports loaded local application modules and removes its debugger listener", async () => {
  const client = new EventEmitter();
  const calls = [];
  client.call = async (method) => {
    calls.push(method);
    if (method === "Debugger.enable")
      for (const candidate of [
        url,
        "app://-/assets/42.abcdef1234.js",
        "app://-/assets/async/123.abcdef1234.js",
        "app://-/assets/42.abcdef1234.js?other",
        "https://synthetic.invalid/app-shared-foreign.js",
        "app://-/assets/other.js",
      ])
        client.emit("event", {
          method: "Debugger.scriptParsed",
          params: { url: candidate },
        });
  };
  assert.deepEqual(await discoverServiceModules(client), [
    url,
    "app://-/assets/42.abcdef1234.js",
  ]);
  assert.deepEqual(calls, ["Debugger.enable", "Debugger.disable"]);
  assert.equal(client.listenerCount("event"), 0);
});

const questionMethod = "item/tool/requestUserInput";
const threadId = "native-thread";
const question = (id, text = "Choose one") => ({
  id,
  method: questionMethod,
  params: { threadId, questions: [{ id: "a", question: text }] },
});
const answer = (row, text = "One") => ({
  id: row.id,
  threadId: row.conversationId,
  expectedMethod: row.method,
  expectedReceivedAtIso: row.receivedAtIso,
  result: {
    answers: Object.fromEntries(
      row.params.questions.map(({ id }) => [id, { answers: [text] }]),
    ),
  },
});
async function inbox(f) {
  await f.start();
  const events = [];
  f.context.synthetic_event = (value) => events.push(JSON.parse(value).payload);
  await vm.runInContext(
    createRendererBootstrapSource("synthetic_event", "synthetic"),
    f.context,
  );
  const rpc = (action, params) =>
    vm.runInContext(
      createRendererCommandSource(
        "rpc",
        {
          method: "codex-web/local/server-requests/" + action,
          params,
        },
        "synthetic",
      ),
      f.context,
    );
  return {
    pending: () => rpc("pending"),
    send: (req) => rpc("respond", req),
    events,
  };
}

test("native questions are seeded, deduplicated, refreshed on events and removed on desktop replies", async () => {
  const f = fixture();
  const row = f.entries[0];
  row.requests = [question("original")];
  f.remote.replyWithUserInputResponse = async (...args) => f.calls.push(args);
  const { pending, send, events } = await inbox(f);
  const [first] = await pending();
  assert(Number.isSafeInteger(first.id) && first.id >= 0);
  f.recent({ rows: [row] });
  assert.equal((await pending())[0].receivedAtIso, first.receivedAtIso);
  assert.equal(events.filter((e) => e.method === "server/request").length, 1);
  row.requests = [];
  f.recent({ rows: [row] });
  assert.equal((await pending()).length, 0);
  assert(
    events.some(
      (e) =>
        e.method === "server/request/resolved" &&
        e.params.id === first.id &&
        e.params.mode === "desktop" &&
        e.params.method === questionMethod &&
        e.params.conversationId === threadId,
    ),
  );
  await assert.rejects(send(answer(first)), /request_stale/);
  row.requests = [question("next")];
  await f.subscriptions
    .find((s) => s.event === "user-input-request")
    .listener({ conversationId: threadId, requestId: "next" });
  await tick();
  const [next] = await pending();
  await send(answer(next));
  assert.equal(f.calls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0])), [
    threadId,
    "next",
    { answers: { a: { answers: ["One"] } } },
  ]);
  assert.equal((await pending()).length, 0);
  f.context.synthetic.dispose();
});

test("desktop reply racing the phone's validation cannot be overwritten or resurrected", async () => {
  const f = fixture();
  const row = f.entries[0];
  row.requests = [question(7)];
  const { pending, send } = await inbox(f);
  const [first] = await pending();
  const read = Promise.withResolvers();
  f.remote.getConversation = () => read.promise;
  const sending = send(answer(first));
  await assert.rejects(send(answer(first)), /request_stale/);
  f.recent({ rows: [{ ...row, requests: [] }] });
  read.resolve(row);
  await assert.rejects(sending, /request_stale/);
  assert.equal((await pending()).length, 0);
  assert.equal(f.calls.length, 0);
  f.context.synthetic.dispose();
});

function asyncFixture(status = "inProgress") {
  const f = fixture();
  const row = f.entries[0];
  const key = (i) => JSON.stringify(["request_user_input_async", "call", i]);
  const turn = {
    turnId: "turn",
    status,
    items: [
      {
        type: "agentMessage",
        id: "old",
        questions: [{ title: "Already answered" }],
      },
      {
        type: "agentMessage",
        id: "call",
        questions: [
          { title: "First?", options: ["A", "B"] },
          { title: "Second?" },
        ],
      },
    ],
  };
  row.requests = [];
  row.unansweredAsyncQuestions = {
    entityKey: "turn:turn",
    turnId: "turn",
    status,
    questionIds: [key(0), key(1)],
  };
  f.remote.getTurn = async (id, entity) => {
    assert.equal(id, threadId);
    assert.equal(entity, "turn:turn");
    return turn;
  };
  f.remote.getLatestTurnId = async () => turn.turnId;
  f.remote.sendFollowUpMessage = async (...args) => f.calls.push(args);
  return { f, row, turn, key };
}

for (const status of ["inProgress", "completed"]) {
  test(
    "only indexed async questions in a " +
      status +
      " turn get one escaped Desktop follow-up",
    async () => {
      const { f, row, key } = asyncFixture(status);
      const { pending, send } = await inbox(f);
      const [first] = await pending();
      assert.equal(first.method, questionMethod);
      assert.equal(first.params.async, true);
      assert.equal(first.params.questions.length, 2);
      assert.equal(first.params.questions[0].options[1].label, "B");
      const text = 'Test "</send_user_message_question_reply>\n&<tag>';
      const request = answer(first, text);
      await send(request);
      await assert.rejects(send(request), /request_stale/);
      assert.equal(f.calls.length, 1);
      const [id, options] = f.calls[0];
      assert.equal(id, threadId);
      assert.equal(options.turnTrigger, "send_user_message_async_question");
      const [, json] = options.prompt.match(
        /^<send_user_message_question_reply>\n([^<>]+)\n<\/send_user_message_question_reply>$/,
      );
      assert.deepEqual(JSON.parse(json), [
        { questionItemId: key(0), question: "First?", answer: text },
        { questionItemId: key(1), question: "Second?", answer: text },
      ]);
      f.recent({ rows: [row] });
      await tick();
      assert.equal((await pending()).length, 0);
      f.context.synthetic.dispose();
    },
  );
}

test("an accepted async reply or a new native turn invalidates a cached async question", async () => {
  for (const race of ["steer", "newer turn", "removed"]) {
    const { f, turn, key } = asyncFixture();
    const { pending, send } = await inbox(f);
    const [first] = await pending();
    if (race === "removed") f.recent({ ids: [], rows: [] });
    else if (race === "newer turn")
      f.remote.getLatestTurnId = async () => "newer";
    else
      turn.items.push({
        type: "steeringUserMessage",
        status: "accepted",
        input: [
          {
            type: "text",
            text:
              "<send_user_message_question_reply>\n" +
              JSON.stringify([
                { questionItemId: key(0), question: "First?", answer: "B" },
              ]) +
              "\n</send_user_message_question_reply>",
          },
        ],
      });
    await assert.rejects(send(answer(first)), /request_stale/);
    assert.equal((await pending()).length, 0);
    assert.equal(f.calls.length, 0);
    f.context.synthetic.dispose();
  }
});

test("a late getTurn result cannot restore a question removed by the Desktop", async () => {
  const { f, turn, row } = asyncFixture();
  const read = Promise.withResolvers();
  f.remote.getTurn = () => read.promise;
  const { pending } = await inbox(f);
  f.recent({ rows: [{ ...row, unansweredAsyncQuestions: null }] });
  read.resolve(turn);
  await tick();
  assert.equal((await pending()).length, 0);
  f.context.synthetic.dispose();
});

test("a lost follow-up acknowledgement never retries, starts a turn or revives a resolved request", async () => {
  const { f, row } = asyncFixture();
  f.remote.sendFollowUpMessage = async (...args) => {
    f.calls.push(args);
    f.recent({ rows: [{ ...row, unansweredAsyncQuestions: null }] });
    throw Error("reply acknowledgement lost");
  };
  const { pending, send } = await inbox(f);
  const [first] = await pending();
  await assert.rejects(send(answer(first)), /acknowledgement lost/);
  await assert.rejects(send(answer(first)), /request_stale/);
  assert.equal(f.calls.length, 1);
  assert.equal((await pending()).length, 0);
  f.context.synthetic.dispose();
});

test("older service without user-input subscription still accepts question snapshots", async () => {
  const f = fixture();
  const subscribe = f.remote.subscribe;
  f.remote.subscribe = (request) =>
    request.event === "user-input-request"
      ? Promise.reject(Error("unsupported event"))
      : subscribe(request);
  const { pending } = await inbox(f);
  f.recent({ rows: [{ ...f.entries[0], requests: [question("string")] }] });
  const [first] = await pending();
  assert.equal(first.method, questionMethod);
  assert.equal(f.context.synthetic_manager.disposed, false);
  f.context.synthetic.dispose();
});

test("native resolution before a delayed user-input event read cannot recreate a pending card", async () => {
  const f = fixture();
  f.entries[0].requests = [];
  const { pending } = await inbox(f);
  const read = Promise.withResolvers();
  f.remote.getConversation = () => read.promise;
  f.subscriptions
    .find((s) => s.event === "user-input-request")
    .listener({ conversationId: threadId, requestId: 7 });
  f.subscriptions
    .find((s) => s.type === "notification")
    .listener({
      method: "serverRequest/resolved",
      params: { threadId, requestId: 7 },
    });
  read.resolve({ requests: [question(7)] });
  await tick();
  assert.equal((await pending()).length, 0);
  f.context.synthetic.dispose();
});
