import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import {
  generatedImageIndex,
  imageHistorySource,
  linkGeneratedImages,
} from "../src/generated-images.mjs";
import { createRendererCommandSource } from "../src/renderer-bootstrap.ts";

const png = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.alloc(65536),
]);
async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), "phone-image-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "mock images"),
    id = randomUUID(),
    itemId = "exec-" + randomUUID();
  const dir = join(root, id),
    file = join(dir, itemId + ".png");
  await mkdir(dir, { recursive: true });
  await writeFile(file, png);
  const item = {
    type: "imageGeneration",
    id: itemId,
    result: png.toString("base64"),
  };
  const result = {
    threadTurnStartIndex: 2,
    thread: {
      id,
      turns: [
        {
          id: "turn1",
          items: [{ type: "agentMessage", text: "unchanged" }, item],
        },
      ],
    },
  };
  return { root, dir, file, id, item, result };
}

test("generated media becomes lazy same-origin links before the CDP frame, preserving the original", async (t) => {
  const { root, file, id, item, result } = await fixture(t);
  const index = await generatedImageIndex(
    "thread/read",
    { threadId: id },
    root,
  );
  const command = createRendererCommandSource(
    "rpc",
    { method: "thread/read", params: { threadId: id, includeTurns: true } },
    "fixture",
  );
  let count = 0;
  const source = imageHistorySource(command, index);
  assert(!source.includes(item.result));
  const response = await vm.runInNewContext(source, {
    fixture: {
      protocol: 1,
      rpc() {
        count++;
        return result;
      },
    },
  });
  assert.equal(count, 1);
  assert.equal(response.thread.id, id);
  assert.equal(response.threadTurnStartIndex, 2);
  const [message, image] = response.thread.turns[0].items;
  assert.equal(message.text, "unchanged");
  assert.equal(image.type, item.type);
  assert.equal(image.id, item.id);
  const url = new URL(image.result, "https://example.test");
  assert.equal(url.pathname, "/codex-local-image");
  assert.equal(url.searchParams.get("source"), "server");
  assert.equal(url.searchParams.get("path"), file);
  assert.equal(result.thread.turns[0].items[1].result, png.toString("base64"));
  assert(JSON.stringify(response).length < 1024);
});

test("incomplete, unrelated or missing images remain intact and other RPCs skip file lookup", async (t) => {
  const { root, file, dir, id, item, result } = await fixture(t);
  await writeFile(join(dir, "notes.png"), png);
  const index = await generatedImageIndex(
    "thread/resume",
    { threadId: id },
    root,
  );
  assert.deepEqual(Object.keys(index.files), [item.id]);
  assert.equal(
    linkGeneratedImages(result, { ...index, threadId: randomUUID() }),
    result,
  );
  for (const params of [
    { threadId: "../" + id },
    { threadId: id, includeTurns: false },
    null,
  ])
    assert.equal(await generatedImageIndex("thread/read", params, root), null);
  assert.equal(
    await generatedImageIndex("turn/start", { threadId: id }, root),
    null,
  );
  assert.equal(
    await generatedImageIndex("thread/read", { threadId: randomUUID() }, root),
    null,
  );
  assert.equal(imageHistorySource("run()", null), "run()");
  const items = result.thread.turns[0].items;
  items.push(
    { ...item, id: "not-saved" },
    { ...item, result: "https://example.test/sample" },
    { ...item, result: "" },
    { ...item, type: "other" },
  );
  await writeFile(file, png.subarray(0, 64));
  const partial = await generatedImageIndex(
    "thread/rollback",
    { threadId: id },
    root,
  );
  assert.deepEqual(linkGeneratedImages(result, partial), result);
  const linked = linkGeneratedImages(result, index).thread.turns[0].items;
  assert.deepEqual(linked.slice(2), items.slice(2));
});

test("many generated images do not multiply the history payload or change turn order", async (t) => {
  const { root, id, item, result } = await fixture(t);
  const index = await generatedImageIndex(
    "thread/read",
    { threadId: id },
    root,
  );
  const turns = (result.thread.turns = Array.from({ length: 12 }, (_, k) => ({
    id: "turn" + k,
    items: Array.from({ length: 6 }, () => ({
      ...item,
      result: "data:image/png;base64," + item.result,
    })),
  })));
  const compact = linkGeneratedImages(result, index);
  assert.deepEqual(
    compact.thread.turns.map((t) => t.id),
    turns.map((t) => t.id),
  );
  assert.equal(
    compact.thread.turns
      .flatMap((t) => t.items)
      .filter((it) => it.result.startsWith("/codex-local-image?")).length,
    72,
  );
  assert(JSON.stringify(compact).length < 50000);
});
