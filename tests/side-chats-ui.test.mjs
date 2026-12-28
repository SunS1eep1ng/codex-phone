import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

// Exercise the real route and composer guards alongside the side chat sheet.
const scripts = await Promise.all(
  ["activity.js", "side-chats.js"].map((name) =>
    readFile(new URL("../src/" + name, import.meta.url), "utf8"),
  ),
);

function element(className = "") {
  const attrs = new Map();
  return Object.assign(new EventTarget(), {
    className,
    children: [],
    dataset: {},
    classList: { toggle() {}, remove() {} },
    setAttribute(key, value) {
      attrs.set(key, value);
    },
    getAttribute(key) {
      return attrs.get(key);
    },
    append(...items) {
      for (const item of items) {
        if (typeof item !== "string") item.parent = this;
        this.children.push(item);
      }
    },
    replaceChildren() {
      this.children = [];
    },
    after(node) {
      this.parent.append(node);
    },
    remove() {
      this.parent.children = this.parent.children.filter((n) => n !== this);
    },
    contains(node) {
      return this.children.includes(node);
    },
    closest() {
      return this.parent;
    },
    querySelector(selector) {
      for (const item of this.children) {
        if (typeof item === "string") continue;
        if ("." + item.className === selector) return item;
        const found = item.querySelector(selector);
        if (found) return found;
      }
      return null;
    },
    click() {
      this.dispatchEvent(new Event("click"));
    },
    showModal() {},
    close() {},
  });
}

function fixture(thread = "parent") {
  const window = new EventTarget(),
    location = { hash: "#/device/pc/thread/" + thread };
  const body = element(),
    header = element("content-header"),
    composer = element("thread-composer"),
    input = element("thread-composer-input");
  header.append(element("content-title"));
  composer.append(input);
  body.append(header, composer);
  const calls = [];
  const find = (name) => body.querySelector("." + name);
  const document = Object.assign(new EventTarget(), {
    documentElement: { lang: "en" },
    body,
    getElementById: () => body,
    createElement: () => element(),
    createElementNS: () => element(),
    querySelector: (selector) => body.querySelector(selector),
    querySelectorAll: () => [],
  });
  runInNewContext(scripts.join("\n"), {
    window,
    document,
    location,
    navigator: { language: "en", onLine: true },
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    localStorage: { getItem: () => null },
    AbortController,
    URLSearchParams,
    setTimeout() {},
    clearTimeout() {},
    // Resolve even aborted requests so the stale response check runs.
    fetch(path, options) {
      const { promise, resolve } = Promise.withResolvers();
      calls.push({ path, options, resolve });
      return promise;
    },
  });
  return {
    window,
    location,
    input,
    calls,
    find,
    change() {
      window.dispatchEvent(new Event("hashchange"));
    },
    rows() {
      return find("cp-side-list")
        .children.filter((n) => n.dataset.id)
        .map((n) => n.dataset.id);
    },
    async reply(index, ids, nextCursor = null, parentId = "parent") {
      const { path, resolve } = calls[index];
      const id = new URL(path, "https://example.test").searchParams.get(
        "threadId",
      );
      const data = ids.map((id) => ({ id, name: id }));
      resolve({
        ok: true,
        json: async () => ({
          parentId,
          current: { id, name: id },
          data,
          nextCursor,
        }),
      });
      await new Promise((done) => setImmediate(done));
    },
  };
}

test("side chat pages merge by id and navigation preserves the device and parent", async () => {
  const ui = fixture();
  const [{ path, options }] = ui.calls;
  assert.equal(path, "/phone-api/side-chats?deviceId=pc&threadId=parent");
  assert.equal(options.credentials, "same-origin");
  await ui.reply(0, ["one", "parent", "invalid/id"], "next+page");
  ui.find("cp-side-trigger").click();
  assert.deepEqual(ui.rows(), ["one"]);
  ui.find("cp-side-more").click();
  assert.match(ui.calls[1].path, /cursor=next%2Bpage/);
  await ui.reply(1, ["one", "two"]);
  assert.deepEqual(ui.rows(), ["one", "two"]);
  assert.equal(ui.find("cp-side-more").hidden, true);
  ui.find("cp-side-list").children.at(-1).click();
  assert.equal(ui.location.hash, "#/device/pc/thread/two");
  assert.equal(ui.find("cp-side-sheet"), null);
  ui.change();
  await ui.reply(2, ["one", "two"]);
  ui.find("cp-side-return").click();
  assert.equal(ui.location.hash, "#/device/pc/thread/parent");
});

test("late side chat responses cannot replace another device's current list", async () => {
  const ui = fixture();
  ui.location.hash = "#/device/other/thread/parent";
  ui.change();
  assert(ui.calls[0].options.signal.aborted);
  await ui.reply(1, ["new"]);
  ui.find("cp-side-trigger").click();
  await ui.reply(0, ["stale"]);
  assert.deepEqual(ui.rows(), ["new"]);
  ui.find("cp-side-row").click();
  assert.equal(ui.location.hash, "#/device/other/thread/new");
});

test("a direct child route recovers its parent and preserves unsent text on both navigation paths", async () => {
  const ui = fixture("child");
  await ui.reply(0, ["child", "sibling"]);
  ui.input.value = "not sent";
  ui.find("cp-side-return").click();
  assert.match(ui.find("cp-side-note").textContent, /draft/);
  assert.equal(ui.location.hash, "#/device/pc/thread/child");
  assert.equal(ui.find("cp-side-row").getAttribute("aria-current"), "page");
  ui.find("cp-side-list").children.at(-1).click();
  assert.equal(ui.location.hash, "#/device/pc/thread/child");
  assert.equal(ui.input.value, "not sent");
  assert.equal(ui.window.codexPhoneSideChats.back(), true);
  assert.equal(ui.window.codexPhoneSideChats.back(), false);
  ui.input.value = "";
  ui.find("cp-side-trigger").click();
  ui.find("cp-side-parent").click();
  assert.equal(ui.location.hash, "#/device/pc/thread/parent");
});

test("read-only status remains visible in the current side chat header", async () => {
  const ui = fixture("child");
  ui.calls[0].resolve({
    ok: true,
    json: async () => ({
      parentId: "parent",
      current: { id: "child", name: "Notes", canAcceptDirectInput: false },
      data: [],
    }),
  });
  await new Promise((done) => setImmediate(done));
  assert.equal(ui.find("cp-side-title").textContent, "Read only · Notes");
});
