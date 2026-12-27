import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { webcrypto } from "node:crypto";
import {
  createThreadDiff,
  digestTurn,
  trimThreadWindow,
} from "../src/thread-diff.mjs";

test("thread diff aligns the recent ten-turn window and always includes an active tail", () => {
  const turns = Array.from({ length: 12 }, (_, index) => ({
    id: `turn-${index}`,
    status: index === 11 ? "inProgress" : "completed",
    items: [{ text: String(index) }],
  }));
  const current = { thread: { id: "thread-1", turns } };
  const window = trimThreadWindow(current);
  assert.equal(window.start, 2);
  const result = createThreadDiff(current, {
    threadId: "thread-1",
    baseTurnStartIndex: 2,
    turns: window.turns.map((turn) => ({ id: turn.id, digest: digestTurn(turn) })),
  });
  assert.equal(result.threadTurnStartIndex, 2);
  assert.equal(result.changedTurns.length, 1);
  assert.equal(result.changedTurns[0].id, "turn-11");
  assert.equal(result.hasMoreOlder, true);
  assert.deepEqual(result.result.thread.turns, []);
});

async function browser(fetch, crypto = webcrypto) {
  const script = await readFile(new URL("../src/diff.js", import.meta.url), "utf8");
  const window = {
    fetch,
    crypto,
    localStorage: { getItem: () => "desktop-1" },
    location: { href: "https://phone.test/", hash: "#/device/desktop-1/thread/thread-1" },
  };
  runInNewContext(script, {
    window,
    Request,
    Response,
    URL,
    TextEncoder,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  const request = (method = "thread/read", deviceId) =>
    window.fetch("https://phone.test/codex-api/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method, deviceId, params: { threadId: "thread-1" } }),
    });
  return { window, request };
}

test("browser patch uses thread-diff after the first read and permanently downgrades a 404", async () => {
  const calls = [];
  const first = {
    result: {
      thread: {
        id: "thread-1",
        turns: [
          { id: "turn-1", status: "completed", items: [{ text: "old" }] },
          { id: "turn-2", status: "inProgress", items: [{ text: "draft" }] },
        ],
      },
      threadTurnStartIndex: 4,
    },
  };
  const updated = {
    ...first.result,
    thread: {
      ...first.result.thread,
      turns: [
        first.result.thread.turns[0],
        { id: "turn-2", status: "completed", items: [{ text: "done" }] },
      ],
    },
  };
  let mode = "working";
  const originalFetch = async (input, init) => {
    const url = String(input?.url || input);
    calls.push({ url, init });
    if (url === "/phone-api/thread-diff") {
      if (mode === "missing") return new Response("", { status: 404 });
      return new Response(
        JSON.stringify({
          result: {
            ...updated,
            thread: { ...updated.thread, turns: [] },
          },
          threadTurnStartIndex: 4,
          windowTurnIds: ["turn-1", "turn-2"],
          changedTurns: [{ index: 1, id: "turn-2", turn: updated.thread.turns[1] }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify(first), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const { window, request } = await browser(originalFetch);
  assert.deepEqual((await (await request()).json()).result.thread.turns, first.result.thread.turns);
  const merged = await (await request("thread/resume")).json();
  assert.equal(merged.result.thread.turns[1].items[0].text, "done");
  assert.equal(calls.filter(({ url }) => url === "/phone-api/thread-diff").length, 1);
  mode = "missing";
  await request();
  assert.equal(window.codexPhoneThreadDiff.disabled, true);
  await request();
  assert.equal(calls.filter(({ url }) => url === "/phone-api/thread-diff").length, 2);
});

test("diff prefers the decoded device route and only uses storage on legacy routes", async () => {
  const devices = [];
  const result = { thread: { id: "thread-1", turns: [{ id: "turn-1" }] } };
  const { window, request } = await browser(async (url, init) => {
    if (url !== "/phone-api/thread-diff") return Response.json({ result });
    const body = JSON.parse(init.body);
    devices.push(body.deviceId);
    return Response.json(createThreadDiff(result, body));
  });
  window.location.hash = "#/device/desktop%3A2/thread/thread-1?tab=chat";
  await request();
  await request("thread/resume", "desktop:2");
  assert.deepEqual(devices, ["desktop:2"]);

  window.location.hash = "#/thread/thread-1";
  await request();
  await request();
  assert.deepEqual(devices, ["desktop:2", "desktop-1"]);

  // An explicit invalid route or a conflicting RPC must not use the stored device.
  for (const id of ["", "%", "bad%2Fid", ".bad"]) {
    window.location.hash = "#/device/" + id + "/thread/thread-1";
    await request();
  }
  window.location.hash = "#/device/desktop-1/thread/thread-1";
  await request("thread/read", "desktop:2");
  window.localStorage.getItem = () => {
    throw Error("storage unavailable");
  };
  window.location.hash = "#/thread/thread-1";
  await request();
  assert.deepEqual(devices, ["desktop:2", "desktop-1"]);
  assert.equal(window.codexPhoneThreadDiff.size(), 2);
});

test("a late read cannot replace the same thread's window on another device", async () => {
  const late = Promise.withResolvers();
  const result = (text) => ({
    thread: { id: "thread-1", turns: [{ id: "turn-1", text }] },
  });
  const diffs = [];
  const { window, request } = await browser(async (url, init) => {
    const body = JSON.parse(init.body);
    if (url === "/phone-api/thread-diff") {
      diffs.push(body);
      return Response.json(createThreadDiff(result("new"), body));
    }
    if (body.deviceId === "desktop-1") return late.promise;
    return Response.json({ result: result("new") });
  });
  const first = request("thread/read", "desktop-1");
  window.location.hash = "#/device/desktop-2/thread/thread-1";
  await request("thread/read", "desktop-2");
  late.resolve(Response.json({ result: result("old") }));
  await first;
  assert.equal(window.codexPhoneThreadDiff.size(), 2);
  await request("thread/read", "desktop-2");
  assert.equal(diffs.length, 1);
  assert.equal(diffs[0].deviceId, "desktop-2");
  assert.equal(diffs[0].turns[0].digest, digestTurn(result("new").thread.turns[0]));
});

test("a mismatched diff response falls back to the original read", async () => {
  let reads = 0, diffs = 0;
  const result = { thread: { id: "thread-1", turns: [{ id: "turn-1" }] } };
  const { request } = await browser(async (url, init) => {
    if (url !== "/phone-api/thread-diff")
      return Response.json({ result: { ...result, read: ++reads } });
    diffs++;
    const diff = createThreadDiff(result, JSON.parse(init.body));
    return Response.json({ ...diff, deviceId: "desktop-2" });
  });
  await request();
  const fallback = await (await request()).json();
  assert.equal(diffs, 1);
  assert.equal(fallback.result.read, 2);
});

test("diff reuses only unchanged digests across a sliding window and same-id edits", async () => {
  let hashes = 0;
  const crypto = {
    subtle: {
      digest(...args) {
        hashes++;
        return webcrypto.subtle.digest(...args);
      },
    },
  };
  const turns = Array.from({ length: 10 }, (_, i) => ({ id: "t" + i, text: "old" }));
  const result = { thread: { id: "thread-1", turns } };
  const diffs = [];
  const { request } = await browser(async (url, init) => {
    if (url !== "/phone-api/thread-diff") return Response.json({ result });
    const body = JSON.parse(init.body);
    diffs.push(body);
    return Response.json(createThreadDiff(result, body));
  }, crypto);
  await request();
  assert.equal(hashes, 10);
  await request();
  assert.equal(hashes, 10);
  turns[9].text = "edited";
  const edited = await (await request()).json();
  assert.equal(edited.result.thread.turns[9].text, "edited");
  assert.equal(hashes, 11);
  turns.push({ id: "t10", text: "new" });
  const shifted = await (await request()).json();
  assert.deepEqual(shifted.result.thread.turns, turns.slice(1));
  assert.equal(hashes, 12);
  await request();
  assert.equal(hashes, 12);
  assert.equal(diffs.length, 4);
  assert.equal(diffs[3].baseTurnStartIndex, 1);
  assert.deepEqual(
    diffs[3].turns,
    turns.slice(1).map((turn) => ({ id: turn.id, digest: digestTurn(turn) })),
  );
});
