import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const scripts = await Promise.all(
  ["activity", "inbox"].map((name) =>
    readFile(new URL("../src/" + name + ".js", import.meta.url), "utf8"),
  ),
);
const reminderScript = await readFile(
  new URL("../android/reminder.js", import.meta.url),
  "utf8",
);
const pending = {
  id: 5,
  conversationId: "current",
  method: "item/tool/requestUserInput",
  token: "first",
  params: {
    async: true,
    questions: [
      {
        id: '["request_user_input_async","example",0]',
        header: "Plan",
        question: "Which one?",
        options: [{ label: "One", description: "First" }, { label: "Two" }],
      },
      {
        id: "__proto__",
        question: "What else?",
        isOther: true,
        options: [{ label: "Nothing" }],
      },
    ],
  },
};
const approval = {
  id: 1,
  conversationId: "work",
  method: "item/commandExecution/requestApproval",
  token: "command",
  params: { command: "npm test", cwd: "project", reason: "Check output" },
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Run the actual bundled IIFEs with deterministic timers. This fixture has
// no user storage, desktop, browser profile or connection to a real gateway.
class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.children = [];
    this.attrs = {};
    this.classList = { toggle() {} };
    this.textContent = "";
  }
  setAttribute(key, value) {
    this.attrs[key] = value;
  }
  append(...children) {
    for (const row of children) {
      row.parentElement = this;
      this.children.push(row);
    }
  }
  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }
  remove() {
    this.parentElement.children = this.parentElement.children.filter(
      (x) => x !== this,
    );
    this.parentElement = null;
  }
  get isConnected() {
    return !!this.parentElement;
  }
  set disabled(value) {
    this.isDisabled = value;
    if (this.observeDisabled) queueMicrotask(() => this.observeDisabled?.());
  }
  get disabled() {
    return !!this.isDisabled;
  }
  querySelector(selector) {
    if (selector === ".cp-inbox-top button:disabled")
      return this.querySelector(".cp-inbox-top")
        ?.querySelectorAll("button")
        .find((node) => node.disabled);
    return this.querySelectorAll(selector)[0];
  }
  querySelectorAll(selector) {
    return this.children.flatMap((child) => [
      ...(child.tag === selector || child.className === selector.slice(1)
        ? [child]
        : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  click() {
    if (!this.disabled) this.dispatchEvent(new Event("click"));
  }
  input(value) {
    this.value = value;
    this.dispatchEvent(new Event("input"));
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }
  scrollIntoView() {
    this.scrolled = true;
  }
}
const response = (data, status = 200) => ({
  ok: status === 200,
  status,
  json: async () => data,
});
function phone({ legacy = false, muted = false, wide = false } = {}) {
  const window = new EventTarget();
  const location = { hash: "#/device/desk/thread/current" };
  const body = new Element("body");
  const all = (selector) => body.querySelectorAll(selector);
  const get = (selector) => all(selector)[0];
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    body,
    documentElement: { lang: "en" },
    getElementById: () => ({}),
    querySelector: (selector) =>
      selector.includes("codex-phone-interactions") ? !legacy : get(selector),
    querySelectorAll: () => [],
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
  });
  const timers = new Map(),
    posts = [],
    reads = [];
  let rows = [pending],
    read,
    submit = response({ ok: true });
  const context = {
    window,
    document,
    location,
    Event,
    AbortController,
    URLSearchParams,
    queueMicrotask,
    performance,
    navigator: { onLine: true },
    matchMedia: () => ({ matches: !wide, addEventListener() {} }),
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(node, options) {
        if (!options.attributeFilter?.includes("disabled")) return;
        this.node = node;
        node.observeDisabled = this.callback;
      }
      disconnect() {
        if (this.node) this.node.observeDisabled = null;
      }
    },
    localStorage: { getItem: () => (muted ? "off" : null) },
    setTimeout(fn, ms) {
      timers.set(fn, ms);
      return fn;
    },
    clearTimeout(fn) {
      timers.delete(fn);
    },
    async fetch(path, options) {
      assert.equal(options.credentials, "same-origin");
      assert.equal(options.cache, "no-store");
      if (options.method === "POST") {
        assert.equal(path, "/phone-api/inbox/respond");
        posts.push(JSON.parse(options.body));
        return submit;
      }
      reads.push({ path, options });
      return read || response({ deviceId: "desk", data: rows });
    },
  };
  for (const script of scripts) runInNewContext(script, context);
  runInNewContext(reminderScript, context);
  return {
    window,
    location,
    document,
    all,
    get,
    posts,
    reads,
    api: window.codexPhoneInbox,
    async tick(ms = 90) {
      const fn = [...timers].find(([, delay]) => delay === ms)?.[0];
      assert(fn, "no timer at " + ms);
      timers.delete(fn);
      fn();
      await settle();
    },
    hasTimer(ms) {
      return [...timers.values()].includes(ms);
    },
    live(type, deviceId = "desk") {
      window.dispatchEvent(
        Object.assign(new Event("codex-phone-live"), {
          detail: { type, deviceId },
        }),
      );
    },
    set data(next) {
      rows = next;
    },
    set post(next) {
      submit = next;
    },
    set read(next) {
      read = next;
    },
  };
}
test("an Android reminder waits for the PC, opens the exact request and preserves drafts", async () => {
  const p = phone();
  const tap = p.window.codexPhoneReminder;
  const first = { ...pending, token: "a".repeat(64) };
  const second = { ...approval, token: "b".repeat(64) };
  assert.equal(tap("other", first.token), false);
  assert.equal(
    phone({ legacy: true }).window.codexPhoneReminder("desk", ""),
    false,
  );
  assert.equal(p.reads.length, 0);
  const delayed = Promise.withResolvers();
  p.read = delayed.promise;
  assert.equal(tap("desk", first.token), true);
  assert.equal(p.get(".cp-inbox-thread"), undefined);
  p.read = null;
  p.data = [second, first];
  delayed.resolve(response({ deviceId: "desk", data: [second, first] }));
  await settle();
  assert.equal(p.get(".cp-inbox-top").children[1].textContent, "Question");
  p.get(".cp-inbox-answer").input("my draft");
  assert.equal(tap("desk", second.token), true);
  await settle();
  assert.equal(p.get(".cp-inbox-top").children[1].textContent, "Run command");
  assert.equal(tap("desk", first.token), true);
  await settle();
  assert.equal(p.get(".cp-inbox-answer").value, "my draft");
  assert.equal(tap("desk", ""), true);
  await settle();
  assert.equal(p.all(".cp-inbox-row").length, 2);
  assert.equal(p.location.hash, "#/device/desk/thread/current");
  assert.equal(p.posts.length, 0);
});
test("expired, interrupted and overtaken notification taps never open cached approvals", async () => {
  const token = "c".repeat(64);
  for (const scenario of ["resolved", "failed", "closed", "newer", "hidden"]) {
    const p = phone();
    p.data = [{ ...approval, token }];
    await p.tick();
    const read = Promise.withResolvers();
    p.read = read.promise;
    p.window.codexPhoneReminder("desk", token);
    assert.equal(p.get(".cp-inbox-thread"), undefined);
    if (scenario === "closed") p.api.back();
    if (scenario === "newer") p.window.codexPhoneReminder("desk", "");
    if (scenario === "hidden") {
      p.document.hidden = true;
      p.document.dispatchEvent(new Event("visibilitychange"));
    }
    const data =
      scenario === "resolved"
        ? [{ ...approval, token: "d".repeat(64) }]
        : [{ ...approval, token }];
    read.resolve(
      response({ deviceId: "desk", data }, scenario === "failed" ? 503 : 200),
    );
    await settle();
    assert.equal(p.get(".cp-inbox-thread"), undefined, scenario);
    assert.equal(p.posts.length, 0);
  }
});
test("older gateways make no inbox requests; active and wide screens still have an entry point", async () => {
  const legacy = phone({ legacy: true });
  assert.equal(legacy.api, undefined);
  assert.equal(legacy.hasTimer(90), false);
  for (const wide of [false, true]) {
    const p = phone({ wide, muted: true });
    p.data = [approval];
    await p.tick();
    assert.equal(p.reads[0].path, "/phone-api/inbox?deviceId=desk");
    assert.equal(!!p.get(".cp-inbox-banner"), wide);
    p.data = [pending, approval];
    p.live("pending");
    await p.tick();
    const banner = p.get(".cp-inbox-banner");
    assert.match(banner.attrs["aria-label"], /Which one/);
    banner.click();
    assert.equal(p.get(".cp-inbox-top").children[1].textContent, "Question");
    assert.equal(p.api.back(), true);
    assert.equal(p.all(".cp-inbox-row").length, 2);
    assert.equal(p.api.back(), true);
    assert.equal(p.api.back(), false);
  }
});
test("answers require explicit choices, preserve drafts and focus, post exact native keys once", async () => {
  const p = phone();
  await p.tick();
  p.get(".cp-inbox-banner").click();
  await settle();
  p.get(".cp-inbox-primary").click();
  assert.equal(p.posts.length, 0);
  assert.match(p.get(".cp-inbox-notice").textContent, /question 1/);
  p.all(".cp-inbox-choice")[1].click();
  const input = p.get(".cp-inbox-answer");
  input.input("extra");
  assert(p.api.hasDraft());
  p.live("sync");
  p.live("pending");
  await p.tick();
  assert.equal(p.reads.length, 3);
  assert.equal(p.get(".cp-inbox-answer"), input);
  p.api.back();
  p.api.back();
  assert(p.api.hasDraft());
  p.api.openThread("current");
  await settle();
  assert.equal(p.get(".cp-inbox-answer").value, "extra");
  assert.equal(p.all(".cp-inbox-choice")[1].attrs["aria-pressed"], "true");
  const deferred = Promise.withResolvers();
  p.post = deferred.promise;
  const button = p.get(".cp-inbox-primary");
  button.click();
  button.click();
  assert.equal(p.posts.length, 1);
  assert.deepEqual(p.posts[0], {
    deviceId: "desk",
    token: "first",
    result: {
      answers: {
        [pending.params.questions[0].id]: { answers: ["Two"] },
        ["__proto__"]: { answers: ["extra"] },
      },
    },
  });
  p.data = [];
  deferred.resolve(response({ ok: true }));
  await settle();
  await p.tick();
  assert.equal(p.api.count(), 0);
  assert.equal(p.api.hasDraft(), false);
  assert.equal(p.get(".cp-inbox-banner"), undefined);
  assert.match(p.get(".cp-inbox-notice").textContent, /Sent/);
});
test("one-time approvals and turn-only permission decisions never grant a broader scope", async () => {
  const requested = { fileSystem: { read: ["project"] } };
  for (const [method, params, deny, allow] of [
    [
      approval.method,
      approval.params,
      { decision: "decline" },
      { decision: "accept" },
    ],
    [
      "item/fileChange/requestApproval",
      { grantRoot: "project" },
      { decision: "decline" },
      { decision: "accept" },
    ],
    [
      "item/permissions/requestApproval",
      { permissions: requested },
      { permissions: {}, scope: "turn" },
      { permissions: requested, scope: "turn" },
    ],
  ]) {
    for (const [i, result] of [deny, allow].entries()) {
      const p = phone();
      p.data = [{ ...approval, method, params }];
      await p.tick();
      p.get(".cp-inbox-banner").click();
      await settle();
      assert.equal(p.posts.length, 0);
      p.get(".cp-inbox-actions").children[i].click();
      assert.deepEqual(p.posts, [
        { deviceId: "desk", token: "command", result },
      ]);
    }
  }
});
test("another device resolving or replacing a request clears stale drafts without overwriting the new request", async () => {
  const p = phone();
  await p.tick();
  p.api.openThread("current");
  await settle();
  p.get(".cp-inbox-answer").input("draft");
  const delayed = Promise.withResolvers();
  p.read = delayed.promise;
  p.live("sync");
  await p.tick();
  p.live("resolved");
  p.live("pending");
  p.live("pending");
  delayed.resolve(response({ deviceId: "desk", data: [pending] }));
  p.read = null;
  p.data = [{ ...pending, token: "replacement" }];
  await settle();
  await p.tick();
  assert.equal(p.api.hasDraft(), false);
  assert.equal(p.get(".cp-inbox-answer"), undefined);
  assert.match(p.get(".cp-inbox-notice").textContent, /changed/);
  p.get(".cp-inbox-row").click();
  assert(!p.get(".cp-inbox-answer").value);
  p.live("resolved", "other");
  assert(!p.hasTimer(90));
  p.data = [];
  p.live("resolved");
  await p.tick();
  assert.equal(p.api.count(), 0);
  assert.equal(p.posts.length, 0);
});
test("an uncertain write is never retried by resume or reconnect and requires manual review before retry", async () => {
  const p = phone();
  await p.tick();
  p.api.openThread("current");
  await settle();
  p.get(".cp-inbox-choice").click();
  p.get(".cp-inbox-answer").input("keep this");
  p.post = response({}, 503);
  p.get(".cp-inbox-primary").click();
  await settle();
  await p.tick();
  assert.equal(p.get(".cp-inbox-answer").value, "keep this");
  assert(p.get(".cp-inbox-primary").disabled);
  p.document.hidden = true;
  p.document.dispatchEvent(new Event("visibilitychange"));
  p.live("resolved");
  assert(!p.hasTimer(90));
  p.document.hidden = false;
  p.document.dispatchEvent(new Event("visibilitychange"));
  p.live("sync");
  await p.tick();
  assert.equal(p.posts.length, 1);
  p.get(".cp-inbox-check").click();
  assert.equal(p.posts.length, 1);
  p.post = response({}, 409);
  p.get(".cp-inbox-primary").click();
  await settle();
  assert.equal(p.posts.length, 2);
  assert.deepEqual(p.posts[1], { ...p.posts[0], retry: true });
  assert.equal(p.api.count(), 0);
  assert.equal(p.api.hasDraft(), false);
  assert.match(p.get(".cp-inbox-notice").textContent, /Review/);
});
test("auth loss and device switches discard private drafts, old snapshots cannot restore them", async () => {
  for (const mode of ["switch", "auth", "mismatch"]) {
    const p = phone();
    await p.tick();
    p.api.openThread("current");
    await settle();
    p.get(".cp-inbox-answer").input("private draft");
    const deferred = Promise.withResolvers();
    p.read = deferred.promise;
    p.live("sync");
    await p.tick();
    if (mode === "switch") {
      p.location.hash = "#/device/other/thread/work";
      p.window.dispatchEvent(new Event("hashchange"));
      assert(p.reads.at(-1).options.signal.aborted);
    }
    deferred.resolve(
      response(
        { deviceId: mode === "mismatch" ? "other" : "desk", data: [pending] },
        mode === "auth" ? 403 : 200,
      ),
    );
    await settle();
    assert.equal(p.api.hasDraft(), false);
    assert.equal(p.api.count(), 0);
    assert.equal(p.get(".cp-inbox-banner"), undefined);
    assert.equal(p.get(".cp-inbox-answer"), undefined);
  }
});

test("language follows the Vue app, stale/invalid forms never submit, and secrets use a masked field", async () => {
  const p = phone();
  p.document.documentElement.lang = "zh-CN";
  p.data = [
    {
      ...pending,
      params: {
        questions: [{ id: "q", question: "输入授权码", isSecret: true }],
      },
    },
  ];
  await p.tick();
  assert.match(p.get(".cp-inbox-banner").attrs["aria-label"], /^等你回答/);
  p.api.openThread("current");
  await settle();
  const input = p.get(".cp-inbox-answer");
  assert.equal(input.type, "password");
  assert.equal(input.autocomplete, "off");
  input.input("test-value");
  p.post = response({}, 422);
  p.get(".cp-inbox-primary").click();
  await settle();
  await p.tick();
  assert.equal(p.get(".cp-inbox-answer").value, "test-value");
  assert.match(p.get(".cp-inbox-notice").textContent, /检查/);
  p.data = [
    {
      ...pending,
      token: "changed",
      params: {
        questions: [
          { id: "q", question: "duplicate" },
          { id: "q", question: "other" },
        ],
      },
    },
  ];
  p.live("pending");
  await p.tick();
  p.get(".cp-inbox-row").click();
  assert.equal(p.get(".cp-inbox-primary"), undefined);
  assert.equal(p.posts.length, 1);
});

test("a guarded jump from the inbox retains unsent chat drafts and never guesses unsupported policy choices", async () => {
  const p = phone();
  p.data = [
    {
      ...approval,
      params: {
        ...approval.params,
        availableDecisions: ["acceptForSession", "decline"],
      },
    },
  ];
  await p.tick();
  p.api.openThread("work");
  await settle();
  assert.equal(p.get(".cp-inbox-primary"), undefined);
  const query = p.document.querySelector;
  p.document.querySelector = (selector) =>
    selector === ".thread-composer"
      ? {
          querySelector: (s) =>
            s === ".thread-composer-input" ? { value: "unfinished" } : null,
        }
      : query(selector);
  p.get(".cp-inbox-thread").click();
  assert.match(p.get(".cp-inbox-notice").textContent, /draft/);
  assert.equal(p.location.hash, "#/device/desk/thread/current");
  p.document.querySelector = query;
  p.get(".cp-inbox-thread").click();
  assert.equal(p.location.hash, "#/device/desk/thread/work");
  assert.equal(p.posts.length, 0);
});
