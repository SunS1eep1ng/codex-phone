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

function fixture() {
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
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(source, context);
  return {
    notices,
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
