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

test("browser patch uses thread-diff after the first read and permanently downgrades a 404", async () => {
  const script = await readFile(new URL("../src/diff.js", import.meta.url), "utf8");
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
  const localStorage = { getItem: () => "desktop-1" };
  const window = {
    fetch: originalFetch,
    crypto: webcrypto,
    localStorage,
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
  const request = (method = "thread/read") =>
    window.fetch("https://phone.test/codex-api/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method, params: { threadId: "thread-1" } }),
    });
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
