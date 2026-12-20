import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createGateway, listen } from "../src/gateway.mjs";
import { PhoneAuth } from "../src/auth.mjs";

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
