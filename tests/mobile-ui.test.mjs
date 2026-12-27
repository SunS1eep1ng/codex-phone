import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(
  new URL("../src/mobile.js", import.meta.url),
  "utf8",
);

class Element {
  constructor(tagName = "div") {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.hidden = false;
    this.className = "";
  }

  append(...nodes) {
    this.children.push(...nodes);
  }

  setAttribute(name, value) {
    this[name] = value;
  }

  getAttribute(name) {
    return this[name] ?? null;
  }

  matches(selector) {
    return selector === 'input[type="file"]' && this.tagName === "INPUT";
  }

  querySelectorAll() {
    return [];
  }
}

function fixture(fetch) {
  const listeners = new Map();
  const notices = [];
  const document = {
    documentElement: { lang: "zh-CN" },
    body: { append: (node) => notices.push(node) },
    addEventListener(type, callback) {
      const callbacks = listeners.get(type) || [];
      callbacks.push(callback);
      listeners.set(type, callbacks);
    },
    createElement: (tagName) => new Element(tagName),
    getElementById: (id) => (id === "app" ? root : null),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const root = new Element("main");
  root.nodeType = 1;
  root.childElementCount = 0;
  const window = {
    codexPhoneMobile: false,
    addEventListener() {},
    fetch,
  };
  const context = {
    window,
    document,
    navigator: { language: "zh-CN" },
    location: { hash: "#/device/desk/thread/current" },
    localStorage: { getItem: () => null, setItem() {} },
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    setTimeout: (...args) => setTimeout(...args).unref(),
    clearTimeout,
  };
  vm.runInNewContext(source, context);
  return {
    notices,
    window,
    location: context.location,
    change(target) {
      let prevented = false;
      const event = {
        target,
        preventDefault() {
          prevented = true;
        },
      };
      for (const callback of listeners.get("change") || [])
        callback(event);
      return { prevented };
    },
  };
}

test("file selection gives immediate feedback without blocking the input change", () => {
  const ui = fixture();
  const input = new Element("input");
  input.files = [{ name: "one.jpg" }, { name: "two.jpg" }];
  const event = ui.change(input);
  assert.equal(ui.notices.length, 1);
  assert.equal(ui.notices[0].textContent, "已选择 2 个附件");
  assert.equal(ui.notices[0].getAttribute?.("role"), "status");
  assert.equal(event.prevented, false);
});

test("cancelled file selection stays silent", () => {
  const ui = fixture();
  const input = new Element("input");
  input.files = [];
  ui.change(input);
  assert.equal(ui.notices.length, 0);
});

function selectPhotos(ui, ...names) {
  const input = new Element("input");
  input.files = names.map(
    (name) => new File(["photo"], name, { type: "image/png" }),
  );
  ui.change(input);
  return input.files.map((file) => {
    const body = new FormData();
    body.append("file", file);
    return { method: "POST", body };
  });
}

test("only failed photos in a selection show a retry notice, preserving upload responses", async () => {
  const results = [
    Response.json({ path: "photo.png" }),
    new Response(null, { status: 413 }),
    Response.json({}),
  ];
  const ui = fixture(async () => results.shift());
  const photos = selectPhotos(ui, "ok.png", "large.png", "missing-path.png");
  const [ok, rejected, missing] = await Promise.all(
    photos.map((init) => ui.window.fetch("/codex-api/upload-file", init)),
  );
  assert.deepEqual(await ok.json(), { path: "photo.png" });
  assert.equal(rejected.status, 413);
  assert.deepEqual(await missing.json(), {});
  await new Promise(setImmediate);
  assert.equal(ui.notices.length, 1);
  assert.equal(ui.notices[0].textContent, "有 2 个附件上传失败，请重新选择");
});

test("failed uploads keep the original network error and never report on a different thread", async () => {
  const error = new Error("offline");
  const ui = fixture(async () => {
    throw error;
  });
  const [photo] = selectPhotos(ui, "one.png");
  await assert.rejects(ui.window.fetch("/codex-api/rpc", photo), error);
  assert.equal(ui.notices[0].textContent, "已选择 1 个附件");
  await assert.rejects(ui.window.fetch("/codex-api/upload-file", photo), error);
  assert.equal(ui.notices[0].textContent, "有 1 个附件上传失败，请重新选择");
  const [next] = selectPhotos(ui, "next.png");
  const pending = ui.window.fetch("/codex-api/upload-file", next);
  ui.location.hash = "#/device/desk/thread/other";
  await assert.rejects(pending, error);
  assert.equal(ui.notices[0].textContent, "已选择 1 个附件");
});
