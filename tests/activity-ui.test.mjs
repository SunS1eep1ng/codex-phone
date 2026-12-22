import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const script = await readFile(
  new URL("../src/activity.js", import.meta.url),
  "utf8",
);

// Exercise the exact WebView asset against a deterministic foreground clock.
// Only the app shell and its visible activity trigger exist in this fixture.
function foreground({ muted = false, compact = true } = {}) {
  const timers = new Map(),
    calls = [],
    alerts = [];
  const window = new EventTarget();
  const location = { hash: "#/device/desk/thread/current" };
  const navigator = { language: "en", onLine: true };
  let pendingPage, badge;
  function element() {
    return Object.assign(new EventTarget(), {
      children: [],
      setAttribute() {},
      append(...items) {
        this.children.push(...items);
      },
      remove() {
        this.removed = true;
      },
    });
  }
  const button = element();
  button.classList = {
    toggle(key, state) {
      badge = state;
    },
  };
  const document = Object.assign(new EventTarget(), {
    documentElement: { lang: "en" },
    hidden: false,
    body: {
      append(value) {
        alerts.push(value);
      },
    },
    getElementById: () => ({}),
    querySelector: (selector) =>
      selector.startsWith("meta")
        ? compact
        : selector === ".cp-act-trigger"
          ? button
          : null,
    querySelectorAll: (selector) =>
      selector === ".cp-act-trigger" ? [button] : [],
    createElement: element,
    createElementNS: element,
  });
  runInNewContext(script, {
    window,
    document,
    location,
    navigator,
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    localStorage: { getItem: () => (muted ? "off" : null) },
    performance,
    URLSearchParams,
    AbortController,
    setTimeout(callback, delay) {
      timers.set(callback, delay);
      return callback;
    },
    clearTimeout: (callback) => timers.delete(callback),
    async fetch(path, options) {
      calls.push({ path, options });
      return pendingPage;
    },
  });
  const poll = () => [...timers].find(([fn]) => fn.name !== "dismiss");
  return {
    calls,
    alerts,
    window,
    location,
    document,
    navigator,
    get badge() {
      return badge;
    },
    get nextDelay() {
      return poll()?.[1];
    },
    async tick(data, status = 200, extra = {}, ms) {
      const [fn] = ms ? [...timers].find(([, delay]) => delay === ms) : poll();
      timers.delete(fn);
      pendingPage =
        data instanceof Promise
          ? data
          : {
              ok: status === 200,
              status,
              json: async () => ({ data, pending: [], ...extra }),
            };
      fn();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

const active = { id: "work", name: "Design", status: "active" };
const done = { ...active, status: "idle", turnStatus: "completed" };
test("a healthy live connection uses slow reconciliation and failure resumes fallback checks", async () => {
  const ui = foreground();
  ui.window.codexPhoneInbox = { activityUpdated() {} };
  const event = (type) =>
    ui.window.dispatchEvent(
      Object.assign(new Event("codex-phone-live"), {
        detail: { deviceId: "desk", type },
      }),
    );
  event("sync");
  assert.equal(ui.nextDelay, 300);
  await ui.tick([active]);
  assert.equal(ui.nextDelay, 120000);
  event("offline");
  assert.equal(ui.nextDelay, 1000);
  await ui.tick([active]);
  assert.equal(ui.nextDelay, 20000);
});

test("foreground activity alerts on new explicit results, suppresses the baseline, idle states and duplicates", async () => {
  const ui = foreground();
  assert.equal(ui.nextDelay, 8000);
  await ui.tick([active, { ...done, id: "old" }]);
  assert.equal(ui.alerts.length, 0);
  assert.equal(ui.nextDelay, 20000);
  await ui.tick([{ ...active, status: "idle" }]);
  assert.equal(ui.alerts.length, 0);
  assert.equal(ui.nextDelay, 45000);
  await ui.tick([active]);
  await ui.tick([done]);
  assert.equal(ui.alerts.length, 1);
  assert.equal(ui.alerts[0].children[0].children[0].textContent, "Completed");
  await ui.tick([done, { ...active, id: "current" }]);
  await ui.tick([done, { ...done, id: "current" }]);
  assert.equal(ui.alerts.length, 1);
  await ui.tick([done], 200, {
    pending: [
      { conversationId: "work", method: "item/permissions/requestApproval" },
    ],
  });
  assert.equal(ui.badge, true);
  assert.equal(ui.alerts.length, 2);
  assert.equal(ui.alerts[1].children[0].children[0].textContent, "Approval");
  assert(
    ui.calls.every(
      ({ path, options }) =>
        path === "/phone-api/activity?deviceId=desk" &&
        !options.body &&
        options.credentials === "same-origin",
    ),
  );
  await ui.tick([], 401);
  assert.equal(ui.badge, false);
  assert.equal(ui.alerts[1].removed, true);
  assert.equal(ui.nextDelay, undefined);
});

test("closed activity pauses when muted, legacy, hidden, offline or missing a device", async () => {
  assert.equal(foreground({ muted: true }).nextDelay, undefined);
  assert.equal(foreground({ compact: false }).nextDelay, undefined);
  const ui = foreground();
  await ui.tick([active]);
  ui.document.hidden = true;
  ui.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(ui.nextDelay, undefined);
  ui.document.hidden = false;
  ui.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(ui.nextDelay, 20000);
  ui.navigator.onLine = false;
  ui.window.dispatchEvent(new Event("offline"));
  assert.equal(ui.nextDelay, undefined);
  ui.navigator.onLine = true;
  ui.window.dispatchEvent(new Event("online"));
  assert.equal(ui.nextDelay, 20000);
  ui.location.hash = "#/device/";
  ui.window.dispatchEvent(new Event("hashchange"));
  assert.equal(ui.nextDelay, undefined);
});

test("two different native completions between polls notify once each, even if no active sample was visible", async () => {
  const ui = foreground();
  await ui.tick([{ ...done, resultAt: 1 }]);
  await ui.tick([{ ...done, resultAt: 2 }]);
  await ui.tick([{ ...done, resultAt: 2 }]);
  await ui.tick([{ ...done, resultAt: 3 }]);
  assert.equal(ui.alerts.length, 2);
});

test("an old response cannot generate an alert after a device switch", async () => {
  const ui = foreground();
  await ui.tick([active]);
  const inFlight = Promise.withResolvers();
  await ui.tick(inFlight.promise);
  ui.location.hash = "#/device/other/thread/current";
  ui.window.dispatchEvent(new Event("hashchange"));
  assert.equal(ui.calls.at(-1).options.signal.aborted, true);
  inFlight.resolve({ ok: true, json: async () => ({ data: [done] }) });
  await new Promise((resolve) => setImmediate(resolve));
  await ui.tick([done]);
  assert.equal(ui.calls.at(-1).path, "/phone-api/activity?deviceId=other");
  assert.equal(ui.alerts.length, 0);
});

test("activity responds to live hints once per burst and queues a trailing refresh after an in-flight read", async () => {
  const ui = foreground();
  ui.window.codexPhoneInbox = { count: () => 0, activityUpdated() {} };
  const hint = (deviceId = "desk") =>
    ui.window.dispatchEvent(
      Object.assign(new Event("codex-phone-live"), {
        detail: { deviceId, type: "pending" },
      }),
    );
  hint("other");
  assert.equal(ui.nextDelay, 8000);
  hint();
  hint();
  hint();
  assert.equal(ui.nextDelay, 300);
  const deferred = Promise.withResolvers();
  await ui.tick(deferred.promise);
  assert.equal(ui.calls.length, 1);
  hint();
  hint();
  // Keep the in-flight request open. Run the coalescing timer, not its timeout.
  await ui.tick([], 200, {}, 300);
  deferred.resolve({
    ok: true,
    json: async () => ({ data: [active], pending: [] }),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.nextDelay, 300);
  await ui.tick([active], 200, {
    pending: [{ conversationId: "work", method: "item/tool/requestUserInput" }],
  });
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.alerts.length, 0);
  assert.equal(ui.badge, true);
  hint();
  ui.document.hidden = true;
  ui.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(ui.nextDelay, undefined);
});
