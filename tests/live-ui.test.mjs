import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const script = await readFile(
  new URL("../src/live.js", import.meta.url),
  "utf8",
);

function page(enabled = true) {
  const timers = new Map(),
    sockets = [],
    signals = [];
  let now = 1000,
    mutate;
  const window = new EventTarget();
  const location = {
    href: "https://phone.test/#/device/pc/thread/chat",
    hash: "#/device/pc/thread/chat",
  };
  const navigator = { onLine: true };
  window.codexPhoneActivity = {
    route() {
      const [, , device, , thread] = location.hash.split("/");
      return { device, thread };
    },
    t: (zh, en) => en,
    validId: (id) => typeof id === "string" && /^[a-z]+$/.test(id),
  };
  window.addEventListener("codex-phone-live", (event) =>
    signals.push(event.detail),
  );
  const row = {
    setAttribute() {},
    remove() {
      this.isConnected = false;
    },
  };
  const composer = {
    prepend(node) {
      node.isConnected = true;
    },
  };
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    getElementById: () => ({}),
    querySelector: (selector) =>
      selector.startsWith("meta") ? enabled : composer,
    createElement: () => row,
  });
  const sandbox = {
    window,
    document,
    navigator,
    location,
    URL,
    CustomEvent,
    Date: { now: () => now },
    setTimeout(f, delay) {
      const id = {};
      timers.set(id, { f, at: now + delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    MutationObserver: class {
      constructor(callback) {
        mutate = callback;
      }
      observe() {}
    },
    WebSocket: class {
      constructor(url) {
        this.url = url;
        sockets.push(this);
      }
      close() {
        this.closed = true;
        this.onclose?.();
      }
      frame(data) {
        this.onmessage({ data: JSON.stringify({ deviceId: "pc", ...data }) });
      }
    },
  };
  runInNewContext(script, sandbox);
  runInNewContext(script, sandbox);
  return {
    sockets,
    signals,
    row,
    window,
    document,
    location,
    navigator,
    mutate,
    tick(ms) {
      const until = now + ms;
      while (true) {
        const first = [...timers].sort(([, a], [, b]) => a.at - b.at)[0];
        if (!first || first[1].at > until) break;
        now = first[1].at;
        timers.delete(first[0]);
        first[1].f();
      }
      now = until;
    },
  };
}

test("live WebView updates only the open thread, follows composer remount and never persists progress", () => {
  assert.equal(page(false).sockets.length, 0);
  const { sockets, signals, row, location, mutate, tick } = page();
  assert.equal(sockets.length, 1);
  const [socket] = sockets;
  assert.equal(socket.url, "wss://phone.test/phone-api/live?deviceId=pc");
  socket.frame({ type: "sync" });
  socket.frame({ type: "pending", threadId: "other", id: 5 });
  socket.frame({ type: "progress", threadId: "other", stage: "edit" });
  assert.ok(!row.isConnected);
  socket.frame({
    type: "progress",
    threadId: "chat",
    stage: "command",
    ttl: 800,
  });
  assert.equal(row.textContent, "Running a command");
  row.remove();
  mutate();
  assert.ok(row.isConnected);
  tick(800);
  assert.ok(!row.isConnected);
  location.hash = "#/device/pc/thread/other";
  mutate();
  assert.equal(row.textContent, "Editing files");
  socket.frame({ type: "progress", threadId: "other", stage: "agents" });
  assert.equal(row.textContent, "Coordinating agents");
  socket.frame({ type: "resolved", threadId: "other", id: 5 });
  socket.frame({ type: "activity" });
  socket.frame({ type: "heartbeat" });
  socket.frame({ type: "progress", threadId: "other", stage: null });
  assert.ok(!row.isConnected);
  assert.deepEqual(
    signals.map((f) => f.type),
    ["sync", "pending", "resolved", "activity"],
  );
});

test("live WebView reconnects after silent failures, ignores late frames, and suspends in the background", () => {
  const { sockets, signals, location, window, document, navigator, tick } =
    page();
  tick(12000);
  assert.ok(sockets[0].closed);
  tick(750);
  sockets[1].frame({ type: "sync" });
  sockets[0].frame({ type: "pending" });
  tick(40000);
  assert.ok(sockets[1].closed);
  tick(750);
  location.hash = "#/device/laptop/thread/chat";
  window.dispatchEvent(new Event("hashchange"));
  assert.ok(sockets[2].closed);
  assert.equal(
    sockets[3].url,
    "wss://phone.test/phone-api/live?deviceId=laptop",
  );
  sockets[2].frame({ type: "pending" });
  sockets[3].frame({ type: "pending" });
  sockets[3].frame({ type: "sync", deviceId: "laptop" });
  assert.deepEqual(
    signals.map((f) => f.type),
    ["offline", "sync", "offline", "sync"],
  );
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  tick(90000);
  assert.ok(sockets[3].closed);
  assert.equal(sockets.length, 4);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  navigator.onLine = false;
  window.dispatchEvent(new Event("offline"));
  tick(90000);
  assert.ok(sockets[4].closed);
  assert.equal(sockets.length, 5);
  navigator.onLine = true;
  window.dispatchEvent(new Event("online"));
  assert.equal(sockets.length, 6);
});
