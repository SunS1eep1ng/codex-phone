import { WebSocket, WebSocketServer } from "ws";

const requestMethods = new Set([
  "item/tool/requestUserInput",
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
]);
const phases = new Map([
  ["agentMessage", "reply"],
  ["plan", "plan"],
  ["reasoning", "working"],
  ["fileChange", "edit"],
  ["commandExecution", "command"],
  ["mcpToolCall", "tool"],
  ["dynamicToolCall", "tool"],
  ["collabAgentToolCall", "agents"],
  ["subAgentActivity", "agents"],
  ["enteredReviewMode", "review"],
  ["contextCompaction", "compact"],
  ["webSearch", "web"],
  ["imageView", "image"],
  ["imageGeneration", "generate"],
  ["image_generation", "generate"],
]);
const validId = (value) =>
  typeof value === "string" && /^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(value);

function phaseFor(method, params, previous) {
  if (method === "turn/started") return "working";
  if (method === "item/started") {
    const item = params.item;
    if (item?.type === "commandExecution") {
      switch (item.commandActions?.[0]?.type) {
        case "read":
          return "read";
        case "listFiles":
          return "files";
        case "search":
          return "search";
      }
    }
    return phases.get(item?.type);
  }
  if (method === "item/completed") return "working";
  const name =
    /^item\/(\w+)\/(?:delta|summaryTextDelta|outputDelta|patchUpdated)$/.exec(
      method,
    )?.[1];
  if (
    name === "commandExecution" &&
    previous?.item === params.itemId &&
    ["read", "files", "search"].includes(previous?.stage)
  )
    return previous.stage;
  return phases.get(name);
}

// The existing upstream socket still owns message text and deltas. This
// read-only channel carries wakeups and a bounded set of operation labels.
export function createLiveChannel({ nativeEvents, deviceId }) {
  const server = new WebSocketServer({ noServer: true, maxPayload: 256 });
  const progress = new Map();
  const alive = new WeakSet();
  const maxAge = 45000;
  let closed = false,
    offline = false,
    activityTimer;
  function send(socket, frame) {
    if (socket.readyState !== WebSocket.OPEN) return;
    // An overloaded client must resync instead of accumulating stale hints.
    if (socket.bufferedAmount > 65536) return socket.terminate();
    socket.send(JSON.stringify({ deviceId, ...frame }));
  }
  function broadcast(frame) {
    for (const socket of server.clients) send(socket, frame);
  }
  function activity() {
    if (activityTimer || !server.clients.size) return;
    activityTimer = setTimeout(() => {
      activityTimer = null;
      broadcast({ type: "activity" });
    }, 350).unref();
  }
  const hint = (threadId, stage, ttl = maxAge) => ({
    type: "progress",
    threadId,
    stage,
    ttl,
  });
  function forget(threadId) {
    clearTimeout(progress.get(threadId)?.timer);
    progress.delete(threadId);
  }
  function project(threadId, turn, item, stage) {
    const previous = progress.get(threadId);
    const now = Date.now();
    if (
      previous?.stage === stage &&
      previous.turn === turn &&
      previous.item === item &&
      now - previous.sent < 12000
    ) {
      previous.at = now;
      return;
    }
    forget(threadId);
    if (progress.size >= 48) forget(progress.keys().next().value);
    const retired =
      previous?.turn && previous.turn !== turn
        ? previous.turn
        : previous?.retired;
    const entry = {
      turn,
      item,
      stage,
      at: now,
      sent: previous?.sent ?? 0,
      retired,
    };
    progress.set(threadId, entry);
    const publish = () => {
      entry.sent = Date.now();
      broadcast(hint(threadId, stage));
    };
    // Coalesce churn between items. Never defer removal or a new turn.
    const delay = 160 - (now - entry.sent);
    if (stage && delay > 0 && previous?.stage && turn === previous.turn)
      entry.timer = setTimeout(publish, delay).unref();
    else publish();
  }
  function observe(event) {
    const notification = event?.kind === "notification";
    const method = notification ? event.payload?.method : event?.kind;
    const params = notification ? event.payload?.params : event?.payload;
    if (offline || !params || typeof method !== "string") return;
    const threadId =
      params.threadId ?? params.conversationId ?? params.params?.threadId;
    if (method === "server/request" || method === "server/request/resolved") {
      const pending = method === "server/request";
      if (!Number.isSafeInteger(params.id) || params.id < 0) return;
      const known = requestMethods.has(params.method);
      if (pending && (!known || !validId(threadId))) return;
      broadcast({
        type: pending ? "pending" : "resolved",
        id: params.id,
        ...(validId(threadId) && { threadId }),
        ...(known && { method: params.method }),
      });
      if (
        pending &&
        params.params?.async !== true &&
        progress.get(threadId)?.stage
      )
        project(threadId, progress.get(threadId).turn, null, null);
      return;
    }
    if (!validId(threadId)) return;
    const previous = progress.get(threadId);
    const turn = params.turnId ?? params.turn?.id;
    if (turn && (!validId(turn) || previous?.retired === turn)) return;
    if (method === "turn/started") {
      if (turn && previous?.turn === turn) return;
    } else if (turn && previous?.turn && previous.turn !== turn) return;
    if (
      method === "turn/started" ||
      method === "turn/completed" ||
      method === "turnCompleted" ||
      method === "thread/status/changed"
    )
      activity();
    // Legacy callbacks sometimes lack a turn id. They can wake the inbox,
    // but must not terminate a newer, identified turn on the same thread.
    if (method === "turnCompleted" && !turn && previous?.turn) return;
    const status = params.status?.type ?? params.status;
    if (
      method === "turn/completed" ||
      method === "turnCompleted" ||
      (method === "thread/status/changed" &&
        ["idle", "systemError", "notLoaded"].includes(status))
    ) {
      project(threadId, turn ?? previous?.turn, null, null);
      progress.get(threadId).ended = true;
      return;
    }
    if (previous?.ended && method !== "turn/started") return;
    // Desktop also uses composite ids for nested activities. They are local
    // correlation keys only, never URL components or fields in a phone frame.
    const key = params.itemId ?? params.item?.id;
    const item = typeof key === "string" && key.length <= 512 ? key : null;
    if (
      method === "item/completed" &&
      (!previous?.stage || (previous.item && previous.item !== item))
    )
      return;
    const stage = phaseFor(method, params, previous);
    if (stage)
      project(
        threadId,
        turn ?? previous?.turn,
        method === "item/completed" ? null : item,
        stage,
      );
  }
  function reset(disconnected) {
    offline = disconnected;
    clearTimeout(activityTimer);
    activityTimer = null;
    for (const thread of progress.keys()) forget(thread);
    broadcast({ type: offline ? "offline" : "sync" });
  }
  const ready = () => reset(false);
  const disconnect = () => reset(true);
  nativeEvents?.on?.("event", observe);
  nativeEvents?.on?.("ready", ready);
  nativeEvents?.on?.("disconnect", disconnect);
  const heartbeat = setInterval(() => {
    for (const [threadId, entry] of progress)
      if (Date.now() - entry.at > maxAge) forget(threadId);
    for (const socket of server.clients) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      if (!alive.delete(socket)) {
        socket.terminate();
        continue;
      }
      socket.ping();
      send(socket, { type: "heartbeat" });
    }
  }, 15000).unref();
  return {
    upgrade(req, socket, head) {
      if (closed) return socket.destroy();
      server.handleUpgrade(req, socket, head, (ws) => {
        ws.on("error", () => ws.terminate());
        ws.on("message", () => ws.close(1008, "Receive only"));
        alive.add(ws);
        ws.on("pong", () => alive.add(ws));
        send(ws, { type: offline ? "offline" : "sync" });
        if (!offline)
          for (const [threadId, entry] of progress)
            if (entry.stage && Date.now() - entry.at < maxAge)
              send(
                ws,
                hint(threadId, entry.stage, maxAge - (Date.now() - entry.at)),
              );
      });
    },
    close() {
      if (closed) return;
      closed = true;
      nativeEvents?.off?.("event", observe);
      nativeEvents?.off?.("ready", ready);
      nativeEvents?.off?.("disconnect", disconnect);
      clearInterval(heartbeat);
      for (const socket of server.clients) socket.terminate();
      reset(true);
      server.close();
    },
  };
}
