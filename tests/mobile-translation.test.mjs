import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(
  new URL("../src/mobile.js", import.meta.url),
  "utf8",
);

class Text {
  constructor(value) {
    this.nodeType = 3;
    this.nodeValue = value;
  }
}

class Element {
  constructor(tagName = "div") {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.childNodes = [];
    this.attributes = new Map();
    this.hidden = false;
    this.className = "";
    this.nodeValue = null;
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node.nodeType === 3) this.childNodes.push(node);
      else this.childNodes.push(node);
    }
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  matches() {
    return false;
  }
  querySelectorAll() {
    return [];
  }
  querySelector() {
    return null;
  }
}

function fixture(lang = "zh-CN") {
  let observerCallback;
  const root = new Element("div");
  const document = {
    documentElement: { lang },
    body: new Element("body"),
    addEventListener() {},
    createElement: (tagName) => new Element(tagName),
    getElementById: (id) => (id === "app" ? root : null),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const window = {
    codexPhoneMobile: false,
    addEventListener() {},
    fetch: async () => new Response(null),
  };
  vm.runInNewContext(source, {
    window,
    document,
    navigator: { language: lang },
    location: { hash: "#/device/desk/thread/current" },
    localStorage: { getItem: () => null, setItem() {} },
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    MutationObserver: class {
      constructor(callback) {
        observerCallback = callback;
      }
      observe() {}
      disconnect() {}
    },
    setTimeout: (...args) => setTimeout(...args).unref(),
    clearTimeout,
  });
  return { root, document, add: (node) => observerCallback([{ addedNodes: [node] }]) };
}

function menuItem(label, title) {
  const button = new Element("button");
  button.setAttribute("title", title || "");
  button.append(new Text(label));
  return button;
}

test("chinese UI translates leftover pinned menu labels and tooltips", () => {
  const ui = fixture();
  const item = menuItem(" Browse files ", "Copy chat");
  ui.root.append(item);
  // Startup scan translates existing nodes.
  const initial = menuItem(" Create chat fork ");
  ui.root.append(initial);
  // The initial scan only runs during resize(); trigger it through a UI resize.
  ui.add(item);
  const text = (node) => node.childNodes[0].nodeValue;
  assert.equal(text(item), " 浏览文件 ");
  assert.equal(item.getAttribute("title"), "复制聊天");
});

test("dynamically added menus are translated by the observer", () => {
  const ui = fixture();
  const added = menuItem("Pin thread", "Open this chat before copying");
  ui.add(added);
  assert.equal(added.childNodes[0].nodeValue, "固定会话");
  assert.equal(added.getAttribute("title"), "先打开此聊天再复制");
  const unpin = menuItem("Unpin thread");
  ui.add(unpin);
  assert.equal(unpin.childNodes[0].nodeValue, "取消固定会话");
  const auto = menuItem("Manage automations…");
  ui.add(auto);
  assert.equal(auto.childNodes[0].nodeValue, "管理自动化…");
  const fork = menuItem("Export Project");
  ui.add(fork);
  assert.equal(fork.childNodes[0].nodeValue, "导出项目");
  const path = menuItem("Copy path");
  ui.add(path);
  assert.equal(path.childNodes[0].nodeValue, "复制路径");
  const sidebar = menuItem("Automations");
  ui.add(sidebar);
  assert.equal(sidebar.childNodes[0].nodeValue, "自动化");
  const add = menuItem("Add automation…");
  ui.add(add);
  assert.equal(add.childNodes[0].nodeValue, "添加自动化…");
});

test("english UI keeps the original labels", () => {
  const ui = fixture("en-US");
  const item = menuItem(" Browse files ", "Copy chat");
  ui.add(item);
  assert.equal(item.childNodes[0].nodeValue, " Browse files ");
  assert.equal(item.getAttribute("title"), "Copy chat");
});