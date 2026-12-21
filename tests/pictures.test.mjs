import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const source = await readFile(
  new URL("../android/pictures.js", import.meta.url),
  "utf8",
);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const page = (id, keys, hasMoreOlder = false) =>
  Response.json({
    result: {
      thread: {
        id: "thread",
        turns: [
          {
            id,
            items: [...keys].reverse().map((key) => ({
              type: "imageGeneration",
              result: "/codex-local-image?key=" + key,
            })),
          },
        ],
      },
    },
    hasMoreOlder,
  });
const stale = () =>
  Response.json({ error: "gallery_cursor_changed" }, { status: 409 });

// Run the actual injected script with deterministic image completion order.
// No WebView, real HTTP request or desktop instance is involved.
function fixture(t, fetchPage) {
  const cursors = [],
    images = [];
  let visible;
  class Element {
    children = [];
    append(...nodes) {
      for (const node of nodes) node.parentNode = this;
      this.children.push(...nodes);
    }
    remove() {
      if (this.parentNode)
        this.parentNode.children = this.parentNode.children.filter(
          (n) => n !== this,
        );
      this.parentNode = null;
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    getContext() {
      return { drawImage() {} };
    }
    get isConnected() {
      return !!this.parentNode;
    }
    setAttribute() {}
    showModal() {}
    close() {}
  }
  const document = Object.assign(new EventTarget(), {
    head: new Element(),
    body: new Element(),
    documentElement: { lang: "en" },
    createElement: () => new Element(),
    querySelectorAll: () => [],
  });
  const window = new EventTarget();
  vm.runInNewContext(source, {
    window,
    document,
    AbortController,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    addEventListener: window.addEventListener.bind(window),
    location: { hash: "#/device/pc/thread/thread" },
    fetch(path) {
      const q = new URL(path, "https://example.test").searchParams;
      cursors.push(q.get("beforeTurnId"));
      return fetchPage(cursors.length);
    },
    Image: class {
      naturalWidth = 100;
      naturalHeight = 100;
      set src(url) {
        this.key = url.split("=")[1];
        images.push(this);
      }
      removeAttribute() {
        this.cancelled = true;
      }
    },
    IntersectionObserver: class {
      constructor(callback) {
        visible = (target) => callback([{ target, isIntersecting: true }]);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
  const api = window.codexPhonePictures;
  api.open();
  t.after(() => api.pause());
  const [header, grid] = document.body.children[0].children;
  return {
    api,
    images,
    visible,
    grid,
    cursors,
    window,
    document,
    status: header.children[1],
    retry: header.children[2],
  };
}

test("one transfer per original with taps and visible thumbnails ahead of the backlog", async (t) => {
  const ui = fixture(t, () => page("first", ["a", "a", "b", "c", "d", "e"]));
  await tick();
  assert.equal(ui.grid.children.length, 6);
  assert.deepEqual(
    ui.images.map((x) => x.key),
    ["a", "b"],
  );
  ui.visible(ui.grid.children[4]);
  ui.grid.children[5].onclick();
  ui.images[0].onload();
  assert.equal(ui.images[2].key, "e");
  assert.equal(ui.status.textContent, "2 / 6");
  ui.images[1].onload();
  assert.equal(ui.images[3].key, "d");
  ui.document.hidden = true;
  ui.images[2].onload();
  assert.equal(ui.images.length, 4);
  ui.document.hidden = false;
  ui.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(ui.images[4].key, "c");
  ui.images[3].onerror();
  ui.grid.children[4].onclick();
  assert.equal(ui.images[5].key, "d");
  ui.images[4].onload();
  ui.images[5].onload();
  assert.equal(ui.status.textContent, "6 / 6");
  assert.ok(ui.grid.children.every((button) => button.children.length === 1));
});

test("an expired cursor refreshes history, drops removed rows and reuses surviving thumbnails", async (t) => {
  const conflict = Promise.withResolvers();
  const ui = fixture(t, (n) => {
    if (n === 1) return page("cut", ["stays", "removed"], true);
    if (n === 2) return conflict.promise;
    if (n === 3) return page("new", ["recent"], true);
    return page("older", ["stays", "recent"]);
  });
  await tick();
  ui.images[0].onload();
  conflict.resolve(stale());
  await tick();
  assert.deepEqual(ui.cursors, [null, "cut", null, "new"]);
  assert.ok(ui.images[1].cancelled);
  assert.deepEqual(
    ui.images.map((x) => x.key),
    ["stays", "removed", "recent"],
  );
  ui.images[2].onload();
  assert.equal(ui.grid.children.length, 3);
  assert.equal(ui.status.textContent, "3 / 3");
});

test("repeat conflicts stop automatic rescans and retry starts with a fresh cursor", async (t) => {
  const ui = fixture(t, (n) => {
    if (n === 5) return page("latest", ["a", "b"]);
    return n % 2 ? page("cut", [], true) : stale();
  });
  await tick();
  assert.deepEqual(ui.cursors, [null, "cut", null, "cut"]);
  assert.equal(ui.retry.hidden, false);
  ui.retry.onclick();
  await tick();
  assert.equal(ui.cursors.length, 5);
  assert.equal(ui.cursors.at(-1), null);
  assert.equal(ui.retry.hidden, true);
  ui.api.back();
  assert.ok(ui.images.every((x) => x.cancelled && !x.onload && !x.onerror));
});
