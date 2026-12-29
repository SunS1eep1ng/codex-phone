import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(
  new URL("../src/model-picker.js", import.meta.url),
  "utf8",
);
const model = {
  model: "example",
  supportedReasoningEfforts: [
    { reasoningEffort: "persistent" },
    { reasoningEffort: "ultra" },
  ],
};
function setup({
  thread = "side",
  effort = "persistent",
  page = () => ({ data: [model] }),
} = {}) {
  const calls = [];
  const storage = new Map([
    [
      "codexPhone.model.v1." + JSON.stringify(["pc", thread]),
      JSON.stringify({ model: model.model, effort }),
    ],
  ]);
  const window = new EventTarget();
  window.codexPhoneActivity = {
    route: () => ({ device: "pc", thread }),
    validId: (id) => !!id,
    t: (_, en) => en,
  };
  window.fetch = async (_, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    return Response.json({
      result:
        body.method === "model/list"
          ? page(body.params.cursor)
          : { thread: { id: "fresh" } },
    });
  };
  const context = vm.createContext({
    window,
    document: { getElementById: () => ({}), querySelectorAll: () => [] },
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    MutationObserver: class {
      observe() {}
    },
    localStorage: {
      getItem: (k) => storage.get(k),
      setItem: (k, v) => storage.set(k, v),
    },
    AbortController,
    Response,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(source, context);
  const installed = window.fetch;
  vm.runInContext(source, context);
  assert.equal(window.fetch, installed);
  return {
    calls,
    post: (params, method = "turn/start", deviceId = "pc") =>
      window.fetch("/codex-api/rpc", {
        method: "POST",
        body: JSON.stringify({ params, deviceId, method }),
      }),
  };
}
test("a paged Desktop choice reaches both turn fields and Plan settings", async () => {
  const { calls, post } = setup({
    page: (cursor) =>
      cursor ? { data: [model] } : { data: [], nextCursor: "second" },
  });
  const params = {
    threadId: "side",
    input: [{ type: "text", text: "draft" }],
    model: "old",
    effort: "medium",
    collaborationMode: {
      mode: "plan",
      settings: {
        model: "old",
        reasoning_effort: "medium",
        developer_instructions: "keep",
      },
    },
  };
  await post(params);
  assert.deepEqual(
    calls.map((x) => x.method),
    ["model/list", "model/list", "turn/start"],
  );
  assert.deepEqual(calls.at(-1).params, {
    ...params,
    model: "example",
    effort: "persistent",
    collaborationMode: {
      mode: "plan",
      settings: {
        model: "example",
        reasoning_effort: "persistent",
        developer_instructions: "keep",
      },
    },
  });
});
test("new thread inherits Ultra on its first turn", async () => {
  const { calls, post } = setup({ thread: "", effort: "ultra" });
  await post({}, "thread/start");
  await post({ threadId: "fresh" });
  assert.deepEqual(
    calls.map((c) => c.method),
    ["model/list", "thread/start", "turn/start"],
  );
  assert.deepEqual(calls[1].params, { model: "example" });
  assert.deepEqual(calls[2].params, {
    threadId: "fresh",
    model: "example",
    effort: "ultra",
  });
});
test("side chat selection does not leak to parent, another PC or resume", async () => {
  const { calls, post } = setup();
  await post({ threadId: "parent" });
  await post({ threadId: "side" }, "turn/start", "other");
  await post({ threadId: "side" }, "thread/resume");
  assert.equal(calls.length, 3);
  for (const call of calls) assert.equal(call.params.model, undefined);
});
test("unavailable choices and broken catalogs never silently downgrade", async () => {
  for (const page of [
    () => ({ data: [{ ...model, hidden: true }] }),
    () => ({
      data: [
        { ...model, supportedReasoningEfforts: [{ reasoningEffort: "max" }] },
      ],
    }),
    () => ({ data: [model], nextCursor: "loop" }),
    () => {
      throw Error("offline");
    },
  ]) {
    const { calls, post } = setup({ page });
    assert.equal((await post({ threadId: "side" })).status, 409);
    assert.ok(calls.every((c) => c.method === "model/list"));
  }
});
