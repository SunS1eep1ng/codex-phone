import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accounts, configureRelay, proxyOrigin } from "../src/onboarding.mjs";
import { readJSON, saveJSON } from "../src/state.mjs";

const account = "1".repeat(32),
  namespace = "a".repeat(32);
async function fixture(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "phone onboarding ")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = {
    deviceId: "abcd1234",
    adminSecret: "simulated",
    ports: { control: 0 },
    relay: { provider: "provided", endpoint: "https://prior.example.test" },
  };
  await saveJSON(join(dir, "config.json"), config);
  return { dir, config };
}
const who = JSON.stringify({
  loggedIn: true,
  accounts: [{ id: account, name: "团队" }, { id: "bad" }],
});
test("device authorization isolates Wrangler, uses explicit permissions and can retry expiry", async (t) => {
  const { dir } = await fixture(t);
  const progress = [];
  const proxy = "http://localhost:8080";
  await assert.rejects(
    accounts(".", dir, proxy, {
      login: true,
      tool: async () => {
        throw Error("expired");
      },
    }),
    { code: "cloud_login_failed" },
  );
  const list = await accounts(".", dir, proxy, {
    login: true,
    progress: (...data) => progress.push(data),
    tool: async (_, args, { env, onOutput }) => {
      assert.equal(env.HTTPS_PROXY, proxy);
      assert.equal(env.CLOUDFLARE_API_TOKEN, undefined);
      assert.ok(env.XDG_CONFIG_HOME.startsWith(dir));
      if (args.includes("login")) {
        assert.ok(
          args.includes("--device") && args.includes("workers_scripts:write"),
        );
        onOutput("and enter the code:\n\n    TEst4Nd7\n");
        onOutput("and enter the code:\n\n    TEst4Nd7\nmore");
        return "";
      }
      return who;
    },
  });
  assert.deepEqual(list, [{ id: account, name: "团队 · 111111" }]);
  assert.deepEqual(progress, [["authorize", "TEst4Nd7"]]);
});
test("a failed deploy keeps the working endpoint and resumes with the same KV and registration identity", async (t) => {
  const { dir, config } = await fixture(t);
  let fail = true;
  const steps = [];
  const tool = async (_, args, { input }) => {
    steps.push(args[1]);
    switch (args[1]) {
      case "whoami":
        return who;
      case "kv":
        return JSON.stringify({ id: namespace });
      case "deploy":
        if (fail) throw Error("network down");
        return "https://relay.example.workers.dev";
      case "secret":
        assert.ok(input.trim().length > 20);
        assert.ok(!args.includes(input.trim()));
        return "";
      default:
        throw Error("unexpected");
    }
  };
  const setup = (id = account) =>
    configureRelay(
      ".",
      dir,
      config,
      { provider: "cloudflare", account: id },
      { tool },
    );
  await assert.rejects(setup(), { code: "cloud_deploy_failed" });
  assert.deepEqual(await readJSON(join(dir, "config.json")), config);
  const partial = await readJSON(
    join(dir, "cloudflare", account + ".pending.json"),
  );
  assert.equal(partial.relay.namespaceId, namespace);
  await assert.rejects(setup("2".repeat(32)), { code: "cloud_login_required" });
  fail = false;
  const result = await setup();
  assert.equal(result.relay.endpoint, "https://relay.example.workers.dev");
  assert.equal(
    result.relay.registrationSecret,
    partial.relay.registrationSecret,
  );
  assert.deepEqual(steps, [
    "whoami",
    "kv",
    "deploy",
    "whoami",
    "whoami",
    "deploy",
    "secret",
  ]);
  assert.equal(
    await readJSON(join(dir, "cloudflare", account + ".pending.json"), null),
    null,
  );
});
test("provided HTTPS saves a loopback port, supports clearing proxy, rejects invalid settings", async (t) => {
  const { dir, config } = await fixture(t);
  const run = (endpoint, proxy) =>
    configureRelay(".", dir, config, { provider: "provided", endpoint, proxy });
  const first = await run(
    "https://phone.example.test/",
    "http://localhost:8080",
  );
  assert.ok(first.ports.gateway > 0);
  assert.equal(first.relay.endpoint, "https://phone.example.test");
  const second = await run(first.relay.endpoint, "");
  assert.equal(second.proxy, "");
  assert.equal(second.ports.gateway, first.ports.gateway);
  assert.throws(() => proxyOrigin("http://me:pass@localhost:8080"), {
    code: "invalid_proxy",
  });
  await assert.rejects(run("http://invalid.test"), {
    code: "invalid_endpoint",
  });
  assert.deepEqual(await readJSON(join(dir, "config.json")), second);
});
