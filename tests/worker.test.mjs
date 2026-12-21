import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest } from "../src/worker-template.mjs";
test("registration is authenticated, constrained and forwards cookies/upgrade without admin headers", async () => {
  let entry;
  const env = {
    DEVICE_ID: "test-pc",
    REGISTRATION_SECRET: "test-secret",
    DESKTOP_ENDPOINTS: {
      put: async (_k, v) => (entry = JSON.parse(v)),
      get: async () => entry,
    },
  };
  let result = await handleRequest(
    new Request("https://worker.test/_bridge/register", {
      method: "POST",
      body: "{}",
    }),
    env,
  );
  assert.equal(result.status, 401);
  const register = (origin) =>
    handleRequest(
      new Request("https://worker.test/_bridge/register", {
        method: "POST",
        headers: { authorization: "Bearer test-secret" },
        body: JSON.stringify({ deviceId: "test-pc", origin }),
      }),
      env,
    );
  assert.equal((await register("https://internal.example")).status, 400);
  assert.equal(
    (await register("https://test-origin.trycloudflare.com")).status,
    200,
  );
  result = await handleRequest(
    new Request("https://worker.test/codex-api/rpc", {
      method: "POST",
      headers: { Cookie: "phone=test", "x-codex-admin-key": "secret" },
      body: "{}",
    }),
    env,
    async (req) => {
      assert.equal(req.headers.get("cookie"), "phone=test");
      assert.equal(req.headers.get("x-codex-admin-key"), null);
      assert.equal(new URL(req.url).hostname, "test-origin.trycloudflare.com");
      return new Response("Unauthorized", { status: 401 });
    },
  );
  assert.equal(result.status, 401);
  assert.equal(
    (
      await handleRequest(
        new Request("https://worker.test/_phone-local/status"),
        env,
      )
    ).status,
    403,
  );
});
test("Worker never grants cache permissions to API data, HTML, cookies or failures", async () => {
  const env = {
    DEVICE_ID: "mock",
    DESKTOP_ENDPOINTS: {
      get: async () => ({
        deviceId: "mock",
        origin: "https://mock.trycloudflare.com",
      }),
    },
  };
  const script = "/assets/index-01234567.js";
  for (const [path, status, extra] of [
    ["/phone-api/session", 200, {}],
    ["/", 200, {}],
    ["/codex-local-image", 200, {}],
    [script, 401, {}],
    [script, 200, { "set-cookie": "fixture" }],
    [script, 200, { "content-type": "text/html" }],
    [script, 200, { "cache-control": "private" }],
    [script, 200, { "x-codex-phone-static": "0" }],
  ]) {
    const res = await handleRequest(
      new Request("https://worker.test" + path),
      env,
      async () =>
        new Response("mock", {
          status,
          headers: {
            "cache-control": "public, max-age=31536000, immutable",
            "content-type": "text/javascript",
            "x-codex-phone-static": "1",
            ...extra,
          },
        }),
    );
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.has("x-codex-phone-static"), false);
  }
});
