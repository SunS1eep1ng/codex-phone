import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { createLiveChannel } from "../src/live.mjs";

async function fixture(t) {
  const events = new EventEmitter();
  const channel = createLiveChannel({ nativeEvents: events, deviceId: "pc" });
  const server = createServer();
  server.on("upgrade", channel.upgrade);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    channel.close();
    server.close();
  });
  const connect = async () => {
    const socket = new WebSocket("ws://127.0.0.1:" + server.address().port);
    const frames = [];
    const received = new EventEmitter();
    socket.on("message", (bytes) => {
      const frame = JSON.parse(bytes);
      assert.equal(frame.deviceId, "pc");
      assert.doesNotMatch(bytes.toString(), /PRIVATE/);
      frames.push(frame);
      received.emit("frame");
    });
    const wait = async (predicate) => {
      while (!frames.some(predicate)) await once(received, "frame");
      return frames.find(predicate);
    };
    await wait(() => true);
    return { socket, frames, wait };
  };
  const emit = (method, params = {}) =>
    events.emit("event", { kind: "notification", payload: { method, params } });
  return { events, connect, emit, channel };
}

test(
  "questions and approvals wake every phone immediately, exposing only request metadata",
  { timeout: 10000 },
  async (t) => {
    const { connect, emit, events, channel } = await fixture(t);
    const first = await connect(),
      second = await connect();
    assert.equal(events.listenerCount("event"), 1);
    const method = "item/tool/requestUserInput";
    const question = {
      id: 0,
      conversationId: "thread",
      method,
      params: { questions: ["PRIVATE"] },
    };
    emit("server/request", { ...question, method: "PRIVATE" });
    emit("server/request", { ...question, id: -1 });
    emit("server/request", question);
    emit("server/request/resolved", {
      id: 0,
      mode: "desktop",
      conversationId: "thread",
      method,
    });
    emit("serverRequest/resolved", { requestId: 0 });
    emit("server/request", {
      id: 1,
      params: { threadId: "next", command: "PRIVATE" },
      method: "item/commandExecution/requestApproval",
    });
    emit("server/request/resolved", { id: 1 });
    for (const phone of [first, second]) {
      await phone.wait((f) => f.id === 1 && f.type === "resolved");
      assert.deepEqual(phone.frames, [
        { type: "sync", deviceId: "pc" },
        { type: "pending", deviceId: "pc", threadId: "thread", method, id: 0 },
        { type: "resolved", deviceId: "pc", threadId: "thread", method, id: 0 },
        {
          type: "pending",
          deviceId: "pc",
          threadId: "next",
          method: "item/commandExecution/requestApproval",
          id: 1,
        },
        { type: "resolved", deviceId: "pc", id: 1 },
      ]);
    }
    const closed = once(second.socket, "close");
    second.socket.send("untrusted client command");
    assert.equal((await closed)[0], 1008);
    channel.close();
    channel.close();
    for (const name of ["ready", "disconnect", "event"])
      assert.equal(events.listenerCount(name), 0);
  },
);

test(
  "live progress keeps native deltas on the existing socket, coalesces work and invalidates on disconnect",
  { timeout: 10000 },
  async (t) => {
    const { connect, emit, events } = await fixture(t);
    const phone = await connect();
    const ids = { threadId: "thread", turnId: "turn" };
    emit("turn/started", { ...ids, turn: { id: "turn", items: ["PRIVATE"] } });
    emit("item/started", {
      ...ids,
      item: {
        type: "commandExecution",
        id: "read",
        command: "PRIVATE",
        commandActions: [{ type: "read", path: "PRIVATE" }],
      },
    });
    for (let i = 0; i < 500; i++)
      emit("item/commandExecution/outputDelta", {
        ...ids,
        itemId: "read",
        delta: "PRIVATE",
      });
    await phone.wait((f) => f.stage === "read");
    const reconnect = await connect();
    const read = await reconnect.wait((f) => f.stage === "read");
    assert.ok(read.ttl > 0 && read.ttl <= 45000);
    assert.deepEqual(
      phone.frames.filter((f) => f.type === "progress").map((f) => f.stage),
      ["working", "read"],
    );
    emit("item/started", {
      ...ids,
      item: { type: "fileChange", id: "write", changes: ["PRIVATE"] },
    });
    emit("item/completed", {
      ...ids,
      item: { id: "read", type: "commandExecution" },
    });
    emit("turn/completed", { threadId: "thread", turn: { id: "old" } });
    await phone.wait((f) => f.stage === "edit");
    emit("item/agentMessage/delta", {
      ...ids,
      itemId: "msg",
      delta: "PRIVATE",
    });
    await phone.wait((f) => f.stage === "reply");
    emit("turn/completed", {
      threadId: "thread",
      turn: { id: "turn", status: "failed", error: "PRIVATE" },
    });
    emit("item/agentMessage/delta", {
      ...ids,
      itemId: "msg",
      delta: "PRIVATE",
    });
    await phone.wait((f) => f.stage === null);
    await phone.wait((f) => f.type === "activity");
    emit("turn/started", { threadId: "thread", turn: { id: "new" } });
    events.emit("disconnect", { reason: "PRIVATE" });
    await phone.wait((f) => f.type === "offline");
    const unavailable = await connect();
    assert.deepEqual(unavailable.frames, [{ deviceId: "pc", type: "offline" }]);
    events.emit("ready");
    await unavailable.wait((f) => f.type === "sync");
    const refreshed = await connect();
    emit("server/request/resolved", { id: 2 });
    await refreshed.wait((f) => f.type === "resolved");
    assert.deepEqual(
      refreshed.frames.map((f) => f.type),
      ["sync", "resolved"],
    );
  },
);

test(
  "a late turn or item cannot replace the active stage on reconnect",
  { timeout: 10000 },
  async (t) => {
    const { connect, emit, events } = await fixture(t);
    const threadId = "thread";
    emit("turn/started", { threadId, turn: { id: "old" } });
    emit("turn/started", { threadId, turn: { id: "new" } });
    emit("item/started", {
      threadId,
      turnId: "new",
      item: {
        id: "search",
        type: "commandExecution",
        commandActions: [{ type: "search" }],
      },
    });
    emit("turn/completed", { threadId, turn: { id: "old" } });
    emit("turn/started", { threadId, turn: { id: "old" } });
    emit("item/fileChange/outputDelta", {
      threadId,
      turnId: "old",
      delta: "PRIVATE",
    });
    events.emit("event", {
      kind: "turnCompleted",
      payload: { conversationId: threadId },
    });
    const client = await connect();
    await client.wait((f) => f.stage === "search");
    emit("turn/completed", { threadId, turn: { id: "new" } });
    emit("item/agentMessage/delta", {
      threadId,
      turnId: "new",
      delta: "PRIVATE",
    });
    emit("turn/started", { threadId, turn: { id: "new" } });
    const next = await connect();
    emit("server/request/resolved", { id: 3 });
    await next.wait((f) => f.type === "resolved");
    assert.deepEqual(
      next.frames.map((f) => f.type),
      ["sync", "resolved"],
    );
  },
);

test("optional native event driver can be missing during startup", () => {
  for (const nativeEvents of [undefined, {}])
    createLiveChannel({ nativeEvents, deviceId: "pc" }).close();
});

test(
  "Desktop agent activity, image generation and review send only a stage label",
  { timeout: 10000 },
  async (t) => {
    const { connect, emit } = await fixture(t);
    const phone = await connect();
    const expected = {
      subAgentActivity: "agents",
      collabAgentToolCall: "agents",
      imageGeneration: "generate",
      image_generation: "generate",
      enteredReviewMode: "review",
      contextCompaction: "compact",
    };
    for (const [type, stage] of Object.entries(expected)) {
      emit("item/started", {
        threadId: type,
        turnId: "turn",
        item: {
          type,
          id: "agent/PRIVATE",
          prompt: "PRIVATE",
          result: "PRIVATE",
        },
      });
      const hint = await phone.wait((f) => f.threadId === type);
      assert.equal(hint.stage, stage);
    }
  },
);
