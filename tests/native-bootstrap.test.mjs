import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { NativeDriver } from "../src/native.mjs";
import {
  CODEX_DESKTOP_ADAPTER_GLOBAL as name,
  createRendererBootstrapSource,
  createRendererCommandSource,
  createRendererDisposeSource,
} from "../src/renderer-bootstrap.ts";
test("native adapter resumes the same thread, reads canonical history and forwards approval replies", async () => {
  const calls = [],
    events = [],
    listeners = {};
  const manager = {
    getHostId: () => "local",
    getConversation: () => ({
      requests: [
        {
          id: 7,
          method: "item/commandExecution/requestApproval",
          params: { threadId: "same" },
        },
      ],
    }),
    addApprovalRequestListener: (fn) => {
      listeners.approve = fn;
      return () => {};
    },
    addNotificationCallback: () => () => {},
    addTurnCompletedListener: () => () => {},
    addStreamRoleStateCallback: () => () => {},
    getCompleteConversationTurns: async () => [{ id: "canonical" }],
    sendRequest: async (method, params) => {
      calls.push({ method, params });
      return method === "thread/read"
        ? { thread: { id: "same", turns: [] } }
        : { turn: { id: "native-turn" } };
    },
  };
  const context = vm.createContext({
    [name + "_manager"]: manager,
    binding: (event) => events.push(JSON.parse(event)),
    electronBridge: { sendMessageFromView: async (value) => calls.push(value) },
  });
  const hello = await vm.runInContext(
    createRendererBootstrapSource("binding"),
    context,
  );
  assert.equal(hello.hostId, "local");
  await vm.runInContext(
    createRendererCommandSource("startTurn", { threadId: "same", input: [] }),
    context,
  );
  assert.equal(calls[0].method, "thread/resume");
  assert.equal(calls[1].method, "turn/start");
  assert.equal(calls[1].params.threadId, "same");
  const history = await vm.runInContext(
    createRendererCommandSource("rpc", {
      method: "thread/read",
      params: { threadId: "same", includeTurns: true },
    }),
    context,
  );
  assert.equal(history.thread.turns[0].id, "canonical");
  listeners.approve({
    conversationId: "same",
    requestId: 7,
    kind: "commandExecution",
  });
  assert.equal(events.at(-1).payload.method, "server/request");
  await vm.runInContext(
    createRendererCommandSource("rpc", {
      method: "codex-web/local/server-requests/respond",
      params: { id: 7, result: { decision: "accept" } },
    }),
    context,
  );
  assert.equal(
    calls.at(-1).type,
    "reply-with-command-execution-approval-decision",
  );
  assert.equal(calls.at(-1).conversationId, "same");
  await vm.runInContext(createRendererDisposeSource(), context);
  assert.equal(context[name], undefined);
});
test("a side chat resumes and sends only to its own thread and refuses a redirected or read-only target", async () => {
  const calls = [];
  const child = {
    id: "side",
    attachedToThreadId: "parent",
    canAcceptDirectInput: true,
  };
  let thread = child;
  const manager = {
    getHostId: () => "local",
    addApprovalRequestListener() {},
    addNotificationCallback() {},
    addTurnCompletedListener() {},
    addStreamRoleStateCallback() {},
    async sendRequest(method, params) {
      calls.push([method, params.threadId]);
      if (method === "turn/start") return { turn: { id: "answer" } };
      if (!thread) throw Error("no rollout found for thread id");
      return { thread };
    },
    async getCompleteConversationTurns(id) {
      calls.push(["history", id]);
      return [{ id: "side-turn" }];
    },
  };
  const context = vm.createContext({ [name + "_manager"]: manager });
  await vm.runInContext(createRendererBootstrapSource("binding"), context);
  const run = (command, params) =>
    vm.runInContext(createRendererCommandSource(command, params), context);
  const start = () => run("startTurn", { threadId: "side", input: [] });
  const rpc = (method) => run("rpc", { method, params: { threadId: "side" } });
  assert.equal((await rpc("thread/read")).thread.turns[0].id, "side-turn");
  assert.equal((await start()).turn.id, "answer");
  assert.deepEqual(calls.splice(0), [
    ["thread/read", "side"],
    ["history", "side"],
    ["thread/resume", "side"],
    ["turn/start", "side"],
  ]);
  thread = { id: "parent" };
  for (const method of ["thread/read", "thread/resume"])
    await assert.rejects(rpc(method), /thread_id_mismatch/);
  await assert.rejects(start(), /thread_id_mismatch/);
  thread = { ...child, canAcceptDirectInput: false };
  await assert.rejects(start(), /thread_input_disabled/);
  assert.deepEqual(calls.splice(0), [
    ["thread/read", "side"],
    ["thread/resume", "side"],
    ["thread/resume", "side"],
    ["thread/resume", "side"],
  ]);
  thread = null;
  assert.equal((await start()).turn.id, "answer");
  assert.deepEqual(calls, [
    ["thread/resume", "side"],
    ["turn/start", "side"],
  ]);
});
test("lost renderer adapter resets the native connection without replaying a turn", async () => {
  const driver = new NativeDriver({ port: 1 });
  let calls = 0,
    closed = 0;
  driver.client = {
    evaluate: async () => {
      calls++;
      throw Error("Execution context destroyed");
    },
    close: () => closed++,
  };
  await assert.rejects(
    driver.rpc("turn/start", { threadId: "same" }),
    /Execution context destroyed/,
  );
  assert.equal(calls, 1);
  assert.equal(closed, 1);
  assert.equal(driver.client, null);
  assert.equal(driver.state, "error");
});
test("renderer lifecycle rejects late old bootstraps and disposes only its own generation", async () => {
  let disposed = 0;
  const manager = {
    getHostId: () => "local",
    getConversation: () => ({ requests: [] }),
    sendRequest: async () => ({}),
    addApprovalRequestListener: () => () => disposed++,
    addNotificationCallback: () => () => disposed++,
    addTurnCompletedListener: () => () => disposed++,
    addStreamRoleStateCallback: () => () => disposed++,
  };
  const context = vm.createContext({
    old_manager: manager,
    new_manager: manager,
    binding: () => {},
  });
  await vm.runInContext(
    createRendererBootstrapSource("binding", "old", {
      familyNamespace: "family",
      generation: 1,
    }),
    context,
  );
  await vm.runInContext(
    createRendererBootstrapSource("binding", "new", {
      familyNamespace: "family",
      generation: 2,
    }),
    context,
  );
  const current = context.new;
  assert(disposed >= 4);
  assert.equal(context.old, undefined);
  context.old_manager = manager;
  await assert.rejects(
    vm.runInContext(
      createRendererBootstrapSource("binding", "old", {
        familyNamespace: "family",
        generation: 1,
      }),
      context,
    ),
    /lifecycle was cancelled/,
  );
  await vm.runInContext(
    createRendererDisposeSource("old", {
      familyNamespace: "family",
      generation: 1,
    }),
    context,
  );
  assert.equal(context.new, current);
  assert.equal(context.family_lifecycle.generation, 2);
  await vm.runInContext(
    createRendererDisposeSource("new", {
      familyNamespace: "family",
      generation: 2,
    }),
    context,
  );
});

test("colliding request ids and stale card identities cannot redirect legacy Desktop answers", async () => {
  const calls = [],
    events = [],
    listeners = {};
  const question = (threadId, question) => ({
    id: 5,
    method: "item/tool/requestUserInput",
    params: { threadId, questions: [{ id: "__proto__", question }] },
  });
  const rows = {
    first: { requests: [question("first", "One?")] },
    second: { requests: [question("second", "Two?")] },
  };
  const manager = {
    getHostId: () => "local",
    getRecentConversations: () => Object.keys(rows).map((id) => ({ id })),
    getConversation: (id) => rows[id],
    addApprovalRequestListener: () => () => {},
    addUserInputRequestListener: (fn) => {
      listeners.input = fn;
    },
    addNotificationCallback: (_methods, fn) => {
      listeners.notify = fn;
    },
    addTurnCompletedListener: () => () => {},
    addStreamRoleStateCallback: () => () => {},
    addConversationStateCallback: (fn) => {
      listeners.state = fn;
    },
    async replyWithUserInputResponse(...args) {
      calls.push(args);
    },
  };
  const context = vm.createContext({
    [name + "_manager"]: manager,
    binding: (event) => events.push(JSON.parse(event).payload),
  });
  await vm.runInContext(createRendererBootstrapSource("binding"), context);
  const rpc = (action, params) =>
    vm.runInContext(
      createRendererCommandSource("rpc", {
        method: "codex-web/local/server-requests/" + action,
        params,
      }),
      context,
    );
  const [first, second] = await rpc("pending");
  assert.equal(first.id, 5);
  assert(
    Number.isSafeInteger(second.id) && second.id >= 0 && second.id !== first.id,
  );
  listeners.notify({
    method: "serverRequest/resolved",
    params: { requestId: 5 },
  });
  assert.equal((await rpc("pending")).length, 2);
  rows.first.requests = [question("first", "Replacement?")];
  listeners.input({ conversationId: "first", requestId: 5 });
  const current = (await rpc("pending")).find(
    (q) => q.conversationId === "first",
  );
  assert.notEqual(current.receivedAtIso, first.receivedAtIso);
  const params = {
    id: current.id,
    threadId: "first",
    expectedMethod: current.method,
    expectedReceivedAtIso: current.receivedAtIso,
    result: { answers: { ["__proto__"]: { answers: ["OK"] } } },
  };
  for (const override of [
    { threadId: "second" },
    { expectedMethod: "item/fileChange/requestApproval" },
    { expectedReceivedAtIso: first.receivedAtIso },
  ])
    await assert.rejects(
      rpc("respond", { ...params, ...override }),
      /request_stale/,
    );
  await assert.rejects(
    rpc("respond", { ...params, result: { answers: {} } }),
    /invalid/,
  );
  assert.equal(calls.length, 0);
  listeners.notify({
    method: "serverRequest/resolved",
    params: {
      requestId: 5,
      threadId: "first",
    },
  });
  assert.equal((await rpc("pending")).length, 1);
  await rpc("respond", {
    ...params,
    id: second.id,
    threadId: "second",
    expectedReceivedAtIso: second.receivedAtIso,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ["second", 5, params.result],
  ]);
  assert.equal((await rpc("pending")).length, 0);
  assert(
    events.some(
      (e) =>
        e.method === "server/request/resolved" &&
        e.params.mode === "web" &&
        e.params.id === second.id,
    ),
  );
  listeners.state("first", {
    requests: [question("first", "A"), question("first", "B")],
  });
  assert.equal((await rpc("pending")).length, 0);
  await vm.runInContext(createRendererDisposeSource(), context);
});
