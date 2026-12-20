import test from "node:test";
import assert from "node:assert/strict";
import { pairingLink, pairingPage, handoffPage } from "../src/pairing.mjs";
import { createGateway, listen } from "../src/gateway.mjs";
import { PhoneAuth } from "../src/auth.mjs";
import { parse } from "parse5";
import { runInNewContext } from "node:vm";

const data = {
  code: "01234567",
  deviceId: "studio-pc",
  deviceName: '<img src=x onerror="alert(1)">',
  endpoint: "https://gateway.test:8443",
  expiresAt: 1234000,
};
const nodes = (node) => [node, ...(node.childNodes || []).flatMap(nodes)];
const attr = (node, name) => node.attrs?.find((a) => a.name === name)?.value;

test("local pairing page encodes a private one-use QR and escapes the computer name", () => {
  const html = pairingPage(data);
  assert.match(html, /远程vibe/);
  assert.match(html, /配对手机/);
  assert.match(handoffPage, /远程vibe/);
  const elements = nodes(parse(html));
  const find = (id) => elements.find((node) => attr(node, "id") === id);
  const link = pairingLink(data);
  assert.equal(link, "https://gateway.test:8443/pair#01234567.studio-pc");
  assert.equal(attr(find("link"), "value"), link);
  assert(nodes(find("qr")).some((node) => node.tagName === "svg"));
  assert(
    !elements.some(
      (e) => e.tagName === "img" || attr(e, "src") || attr(e, "href"),
    ),
  );
  assert(!html.includes(data.deviceName));
  for (const bad of [
    { code: "123" },
    { deviceId: "a/b" },
    { deviceId: "" },
    { endpoint: "http://gateway.test" },
    { endpoint: "https://host.test/path" },
    { endpoint: "https://user@host.test" },
  ])
    assert.throws(() => pairingPage({ ...data, ...bad }));
  assert.throws(() => pairingPage({ ...data, expiresAt: "0;alert()" }));
});

test("browser handoff uses the actual HTTPS origin and strips the fragment without a pairing request", () => {
  const script = nodes(parse(handoffPage)).find((n) => n.tagName === "script")
    .childNodes[0].value;
  for (const fragment of [
    "#01234567.studio-pc",
    "#01234567.bad/name",
    "#one",
    "#12345678.",
    "",
  ]) {
    const open = { hidden: true },
      history = [];
    runInNewContext(script, {
      location: new URL(data.endpoint + "/pair" + fragment),
      navigator: { language: "zh-CN" },
      document: { getElementById: (id) => (id === "open" ? open : {}) },
      history: { replaceState: (_, __, url) => history.push(url) },
      URLSearchParams,
    });
    assert.deepEqual(history, ["/pair"]);
    if (fragment === "#01234567.studio-pc") {
      const link = new URL(open.href);
      assert.equal(link.protocol, "codexphone-public:");
      assert.equal(link.host, "pair");
      assert.deepEqual(Object.fromEntries(link.searchParams), {
        gateway: data.endpoint,
        device: data.deviceId,
        code: data.code,
      });
      assert.equal(open.hidden, false);
    } else assert.equal(open.hidden, true);
  }
});

test("the anonymous handoff has no secrets, cookies or business access and does not consume a pairing code", async (t) => {
  const config = {
    deviceId: data.deviceId,
    relay: { endpoint: data.endpoint },
  };
  const auth = new PhoneAuth(config, {
    sessions: [],
    phones: [],
    pairing: null,
  });
  const pair = await auth.pairCode();
  const gateway = createGateway({
    config,
    auth,
    upstream: { attachWebSocket() {} },
    health: async () => ({ ok: true }),
  });
  const port = await listen(gateway.server, 0);
  t.after(() => gateway.close());
  const origin = "http://127.0.0.1:" + port;
  const response = await fetch(
    origin + "/pair#" + pair.code + "." + config.deviceId,
  );
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-security-policy"),
    /default-src 'none'/,
  );
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(await response.text(), handoffPage);
  assert.equal((await fetch(origin + "/pair", { method: "POST" })).status, 401);
  assert.equal((await fetch(origin + "/codex-api/rpc")).status, 401);
  assert.equal((await fetch(origin + "/")).status, 401);
  assert.equal(auth.list().length, 0);
  assert(
    (await auth.pair({ deviceId: data.deviceId, code: pair.code })).credential,
  );
});
