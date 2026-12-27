import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createGateway, listen } from "../src/gateway.mjs";
import { PhoneAuth } from "../src/auth.mjs";
import { createThreadImages } from "../src/thread-images.mjs";

test("overlapping gallery and thumbnail reads share a native snapshot, and failures can be retried", async () => {
  const path = join(tmpdir(), "not-an-attachment.jpg");
  const url = new URL("https://example.test/codex-local-image");
  url.search = new URLSearchParams({
    source: "desktop",
    threadId: "one",
    deviceId: "pc",
    path,
  });
  const calls = [];
  const images = createThreadImages("pc", async (id) => {
    calls.push(id);
    if (calls.length === 1) throw Error("offline");
    return {
      thread: {
        id,
        turns: [
          { id: "first", items: [{ type: "agentMessage", text: "private" }] },
        ],
      },
    };
  });
  const gallery = (id) => images.gallery(id, null, "phone");
  await assert.rejects(gallery("one"), /offline/);
  const [first, second, attachment, other] = await Promise.all([
    gallery("one"),
    gallery("one"),
    images.serve(url, {}, () => true),
    gallery("two"),
  ]);
  assert.deepEqual(calls, ["one", "one", "two"]);
  assert.equal(attachment, false);
  assert.deepEqual(first, [{ id: "first", items: [] }]);
  assert.deepEqual(first, second);
  assert.deepEqual(first, other);
  await gallery("one");
  assert.equal(calls.length, 4, "a later open always reads fresh history");
});

test("gallery cursor hits use the retained index without rescanning rows", async () => {
  let calls = 0;
  const images = createThreadImages("pc", async (id) => {
    calls++;
    return {
      thread: {
        id,
        turns: [
          { id: "first", items: [] },
          { id: "second", items: [] },
        ],
      },
    };
  });
  const turns = await images.gallery("one", null, "phone");
  turns.some = () => {
    throw Error("gallery cursor scan should not run");
  };
  assert.deepEqual(await images.gallery("one", "first", "phone"), turns);
  assert.equal(calls, 1);
});

test("older user uploads stream over 8 MiB with full history, identity and session checks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "phone-refs-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const image = join(root, "sample 1.png"),
    bad = join(root, "bad.png");
  const bytes = Buffer.alloc(11 * 1024 * 1024);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  await Promise.all([
    writeFile(image, bytes),
    writeFile(bad, "This is not an image."),
  ]);
  const config = {
    deviceId: "pc",
    deviceName: "Test",
    relay: { endpoint: "https://example.test" },
  };
  const auth = new PhoneAuth(config, {
    phones: [],
    sessions: [],
    pairing: null,
  });
  const pair = await auth.pairCode();
  const grant = await auth.pair({ deviceId: "pc", code: pair.code });
  const headers = { cookie: "bridge_phone_session=" + grant.token };
  const turns = Array.from({ length: 15 }, (_, n) => ({
    id: "turn" + n,
    items: [],
  }));
  turns[0].items.push({
    type: "userMessage",
    content: [image, bad].map((path) => ({ type: "localImage", path })),
  });
  let reads = 0;
  const gateway = createGateway({
    config,
    auth,
    upstream: {
      attachWebSocket() {},
      app(req, res) {
        res.writeHead(403).end();
      },
    },
    nativeRPC: async (method, params) => {
      assert.equal(method, "thread/read");
      assert.equal(params.codexPhoneFullHistory, true);
      reads++;
      return {
        thread: {
          id: params.threadId,
          turns: params.threadId === "t1" ? turns : [],
        },
      };
    },
  });
  const base = "http://127.0.0.1:" + (await listen(gateway.server, 0));
  t.after(() => gateway.close());
  const url = (path, threadId = "t1", deviceId = "pc") =>
    base +
    "/codex-local-image?" +
    new URLSearchParams({ source: "desktop", deviceId, threadId, path });
  assert.equal((await fetch(url(image))).status, 401);
  assert.equal(
    (await fetch(url(image, "t1", "other"), { headers })).status,
    400,
  );
  assert.equal(
    (await fetch(url(image) + "&path=bad", { headers })).status,
    400,
  );
  assert.equal(reads, 0);
  const page = await (
    await fetch(base + "/codex-api/thread-turn-page?threadId=t1", { headers })
  ).json();
  assert.equal(page.startTurnIndex, 5);
  const r = await fetch(url(image), { headers });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "image/png");
  assert.match(r.headers.get("cache-control"), /no-store/);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), bytes);
  assert.equal((await fetch(url(bad), { headers })).status, 415);
  assert.equal(reads, 1);
  assert.equal((await fetch(url(image, "other"), { headers })).status, 403);
  await auth.revoke(grant.phoneId);
  assert.equal((await fetch(url(image), { headers })).status, 401);
});

test("the gallery pages a compact image index, refreshes on reopen and refuses a stale cursor", async (t) => {
  const config = {
    deviceId: "pc",
    relay: { endpoint: "https://example.test" },
  };
  const auth = new PhoneAuth(config, {
    phones: [],
    sessions: [],
    pairing: null,
  });
  const grant = await auth.pair({
    deviceId: "pc",
    code: (await auth.pairCode()).code,
  });
  const headers = { cookie: "bridge_phone_session=" + grant.token };
  const turns = Array.from({ length: 127 }, (_, i) => ({
    id: "turn-" + i,
    items: [
      { type: "agentMessage", text: "x".repeat(4000) },
      {
        type: "userMessage",
        content: [
          { type: "text", text: "not in gallery" },
          { type: "localImage", path: "file" + i + ".jpg" },
        ],
      },
      {
        type: "imageGeneration",
        result: "/codex-local-image?example=" + i,
        prompt: "not in gallery",
      },
    ],
  }));
  let reads = 0;
  const gateway = createGateway({
    config,
    auth,
    upstream: { attachWebSocket() {} },
    nativeRPC: async () => {
      reads++;
      return { thread: { id: "t", turns, title: "not in gallery" } };
    },
  });
  t.after(() => gateway.close());
  const base =
    "http://127.0.0.1:" +
    (await listen(gateway.server, 0)) +
    "/codex-api/thread-turn-page?threadId=t&deviceId=pc&limit=50";
  const url = base + "&imagesOnly=1";
  assert.equal((await fetch(url)).status, 401);
  assert.equal(
    (await fetch(url.replace("deviceId=pc", "deviceId=other"), { headers }))
      .status,
    400,
  );
  let query = url;
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const response = await fetch(query, { headers });
    const raw = await response.text();
    assert.ok(!raw.includes("not in gallery") && raw.length < 14000);
    const page = JSON.parse(raw);
    assert.equal(page.hasMoreOlder, i !== 2);
    const rows = page.result.thread.turns;
    assert.ok(rows.every((row) => row.items.length === 2));
    ids.unshift(...rows.map((r) => r.id));
    query = url + "&beforeTurnId=" + rows[0].id;
  }
  assert.deepEqual(
    ids,
    turns.map((t) => t.id),
  );
  assert.equal(reads, 1);
  turns.push({ id: "new", items: [] });
  assert.equal(
    (await (await fetch(url, { headers })).json()).result.thread.turns.at(-1)
      .id,
    "new",
  );
  assert.equal(reads, 2);
  assert.equal(
    (await fetch(url + "&beforeTurnId=missing", { headers })).status,
    409,
  );
  assert.ok(
    (await (await fetch(base, { headers })).text()).includes("not in gallery"),
  );
  await auth.revoke(grant.phoneId);
  assert.equal((await fetch(query, { headers })).status, 401);
});
