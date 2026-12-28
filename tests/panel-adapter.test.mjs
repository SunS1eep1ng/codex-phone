import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  realpath,
  rm,
  readFile,
  writeFile,
  access,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import qr from "qrcode-generator";
import { createControl, listen } from "../src/gateway.mjs";
import { saveJSON } from "../src/state.mjs";

const script = fileURLToPath(
  new URL("../scripts/panel-adapter.mjs", import.meta.url),
);
async function fixture(t) {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), "codex-phone-panel-")),
  );
  t.after(() => rm(base, { recursive: true, force: true }));
  const dir = join(base, "临时 state");
  const config = {
    application: "codex-phone",
    schema: 1,
    deviceId: "synthetic-pc",
    deviceName: "模拟电脑",
    adminSecret: "fixture-admin-secret",
    agentSecret: "fixture-agent-secret",
    relay: { provider: "provided", endpoint: "https://example.test" },
    ports: { control: 0 },
  };
  const now = Date.now();
  const phones = [
    {
      phoneId: "one",
      name: "Old phone",
      createdAt: now - 200,
      expiresAt: now + 600000,
    },
    { name: "新手机", createdAt: now - 100, expiresAt: now + 600000 },
    {
      name: "revoked",
      createdAt: now,
      expiresAt: now + 600000,
      revokedAt: now,
    },
    { name: "expired", createdAt: now, expiresAt: now - 1 },
  ];
  const state = {
    dir,
    config,
    phones,
    requests: [],
    desktop: { ok: true, nativeThreadList: true, agentConnected: true },
    relay: {
      ok: true,
      identity: true,
      unauthenticatedHTTPRejected: true,
      unauthenticatedWSRejected: true,
    },
  };
  state.save = () => saveJSON(join(dir, "config.json"), config);
  state.run = async (...args) => {
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [script, ...args, "--state", dir],
      {
        windowsHide: true,
        timeout: 12000,
        env: {
          ...process.env,
          CODEX_PHONE_STATE: dir,
          CODEX_PHONE_INSTALL_TOKEN: "",
        },
      },
    );
    assert.equal(stderr, "");
    assert.equal(stdout.trim().split(/\r?\n/).length, 1);
    assert(
      !stdout.includes("fixture-") && !stdout.includes("private-debug-value"),
    );
    const result = JSON.parse(stdout);
    assert.equal(typeof result.ok, "boolean");
    assert.equal(typeof result.message, "string");
    return result;
  };
  state.listen = async () => {
    const server = createControl({
      config: { ...config },
      upstream: { attachWebSocket() {} },
      actions: async (name, body) => {
        state.requests.push(name);
        switch (name) {
          case "status":
            return {
              ok: true,
              relay: config.relay,
              desktop: state.desktop,
              connection: { nativeReady: state.desktop.ok },
              driver: { error: "private-debug-value" },
            };
          case "phones":
            return { phones };
          case "revoke":
            phones.find((p) => p.phoneId === body.phoneId).revokedAt =
              Date.now();
            return { ok: true };
          case "doctor":
            return {
              ok: state.desktop.ok && state.relay.ok,
              desktop: state.desktop,
              relay: state.relay,
            };
          case "pair":
            return {
              code: "01234567",
              expiresAt: now + 600000,
              endpoint: config.relay.endpoint,
            };
          default:
            throw Error("unexpected_action");
        }
      },
    });
    config.ports.control = await listen(server, 0);
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    await state.save();
  };
  return state;
}

test("panel only accepts a single allowlisted command and never sets up an absent installation", async (t) => {
  const f = await fixture(t);
  for (const action of ["status", "doctor", "start", "stop", "pair"]) {
    const result = await f.run(action);
    assert.equal(result.code, "setup_required");
    assert.equal(result.running, false);
    assert.equal(result.ok, false);
  }
  for (const args of [
    ["uninstall"],
    ["status", "--open"],
    ["pair", "--state", f.dir],
  ]) {
    assert.equal((await f.run(...args)).code, "invalid_action");
  }
  await assert.rejects(access(f.dir), { code: "ENOENT" });
});

test("login respects manual pause and a disabled startup preference", async (t) => {
  const f = await fixture(t);
  await f.save();
  assert.equal((await f.run("login")).code, "service_not_running");
  await saveJSON(join(f.dir, "panel.json"), { login: true });
  await saveJSON(join(f.dir, "supervisor-stop.json"), {
    deviceId: f.config.deviceId,
  });
  assert.equal((await f.run("login")).code, "service_not_running");
  assert.deepEqual(f.requests, []);
});

test("panel accepts private settings on stdin and revokes only the selected active phone", async (t) => {
  const f = await fixture(t);
  await f.listen();
  const run = (action, data) =>
    new Promise((done, fail) => {
      const p = execFile(
        process.execPath,
        [script, action, "--state", f.dir],
        { windowsHide: true, timeout: 8000 },
        (e, stdout) => (e ? fail(e) : done(JSON.parse(stdout))),
      );
      p.stdin.end(JSON.stringify(data));
    });
  assert.equal(
    (
      await run("configure", {
        provider: "provided",
        endpoint: "https://other.test",
      })
    ).code,
    "configuration_requires_stop",
  );
  assert.equal((await run("revoke", { id: "other" })).code, "phone_not_found");
  assert.ok(!f.requests.includes("revoke"));
  const result = await run("revoke", { id: "one" });
  assert.equal(result.code, "phone_revoked");
  assert.equal(result.phoneCount, 1);
  assert.equal(f.requests.filter((x) => x === "revoke").length, 1);
});

test("status polls authenticated services, excludes revoked and expired phones and never issues pairing codes", async (t) => {
  const f = await fixture(t);
  await f.listen();
  const status = await f.run("status");
  assert.equal(status.running, true);
  assert.equal(status.canStop, true);
  assert.equal(status.native, "ready");
  assert.equal(status.relay, "unknown");
  assert.equal(status.phoneCount, 2);
  assert.equal(status.phoneName, "新手机");
  assert.equal(status.phoneUpdatedAt, f.phones[1].createdAt);
  assert.equal(status.deviceName, "模拟电脑");
  assert.equal(status.endpoint, "https://example.test");
  assert.equal(status.pairing, undefined);
  assert.deepEqual([...f.requests].sort(), ["phones", "status"]);
  f.config.adminSecret = "fixture-other-secret";
  await f.save();
  assert.equal((await f.run("pair")).code, "control_identity_mismatch");
  assert(!f.requests.includes("pair"));
});

test("unconfigured and invalid relay settings never start a service or display embedded credentials", async (t) => {
  const f = await fixture(t);
  f.config.relay.endpoint = "";
  await f.save();
  for (const action of ["status", "doctor", "start", "pair"]) {
    assert.equal((await f.run(action)).code, "relay_not_configured");
  }
  f.config.relay.endpoint =
    "https://fixture-user:fixture-password@example.test";
  await f.save();
  const result = await f.run("status");
  assert.equal(result.code, "configuration_invalid");
  assert.equal(result.endpoint, "");
  assert.equal(result.canStop, false);
});

test("desktop activation errors give specific advice without asking to exit Codex", async (t) => {
  const f = await fixture(t);
  await f.listen();
  for (const [code, advice] of [
    ["desktop_activation_unavailable", /Microsoft Store/],
    ["desktop_activation_failed", /开始菜单/],
    ["desktop_profile_mismatch", /只关闭空白登录窗口/],
  ]) {
    f.desktop = { ok: false, code };
    const result = await f.run("doctor");
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.match(result.message, advice);
    assert.doesNotMatch(result.message, /退出/);
  }
});

test("doctor only reports ready after native thread/list and relay authentication checks", async (t) => {
  const f = await fixture(t);
  await f.listen();
  assert.equal((await f.run("doctor")).code, "ready");
  f.desktop.nativeThreadList = false;
  const partial = await f.run("doctor");
  assert.equal(partial.ok, false);
  assert.equal(partial.native, "down");
  assert.equal(partial.relay, "ready");
  f.desktop.nativeThreadList = true;
  f.relay.unauthenticatedWSRejected = false;
  const unsafe = await f.run("doctor");
  assert.equal(unsafe.ok, false);
  assert.equal(unsafe.relay, "down");
  assert.equal(unsafe.code, "authentication_boundary_failed");
  for (const reason of [
    "desktop_not_registered",
    "desktop_unreachable",
    "wrong_computer",
    "invalid_gateway",
  ]) {
    f.relay = { ok: false, registered: true, provider: "cloudflare", reason };
    const result = await f.run("doctor");
    assert.equal(result.code, reason);
    assert.equal(result.native, "ready");
    assert.equal(result.relay, "down");
  }
  assert(!f.requests.includes("pair"));
});

test("the panel generates a single in-memory pairing code and a scan matrix for the HTTPS handoff", async (t) => {
  const f = await fixture(t);
  await f.listen();
  const result = await f.run("pair");
  assert.equal(result.ok, true);
  const p = result.pairing;
  assert.equal(p.code, "01234567");
  assert.equal(p.link, "https://example.test/pair#01234567.synthetic-pc");
  assert(p.expiresAt > Date.now());
  const matrix = qr(0, "M");
  matrix.addData(p.link, "Byte");
  matrix.make();
  assert.equal(p.qr.length, matrix.getModuleCount());
  for (const [y, row] of p.qr.entries()) {
    assert.equal(row.length, p.qr.length);
    for (let x = 0; x < row.length; x++)
      assert.equal(row[x], matrix.isDark(y, x) ? "1" : "0");
  }
  assert.deepEqual(f.requests.slice(0, 2).sort(), ["phones", "status"]);
  assert.deepEqual(f.requests.slice(2), ["pair"]);
  await assert.rejects(access(join(f.dir, "pairing.html")), { code: "ENOENT" });
});

test("supervised start and stop use the verified active generation and follow its saved control port", async (t) => {
  const f = await fixture(t);
  await f.listen();
  const port = f.config.ports.control;
  f.config.ports.control = 0;
  await f.save();
  await saveJSON(join(f.dir, "phones.json"), { phones: f.phones });
  const generation = join(f.dir, "install", "generations", "test");
  const pointer = {
    root: generation,
    generationId: "test",
    schema: 1,
    deviceId: f.config.deviceId,
  };
  await saveJSON(join(f.dir, "install", "active.json"), pointer);
  const marker = join(generation, ".codex-phone-generation.json");
  await saveJSON(marker, {
    ...pointer,
    ready: true,
    application: "codex-phone",
  });
  const cli = join(generation, "dist", "cli.mjs");
  await saveJSON(cli, {});
  await writeFile(
    cli,
    `
    import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
    import {join} from 'node:path';
    const dir=process.env.CODEX_PHONE_STATE;
    const args=process.argv.slice(2);
    appendFileSync(join(dir,"calls"),JSON.stringify(args)+"\\n");
    const file=join(dir,"config.json");
    const config=JSON.parse(readFileSync(file));
    config.ports.control=args.includes("start")?${port}:0;
    writeFileSync(file,JSON.stringify(config));
    console.log(JSON.stringify({ok:true,debug:"private-debug-value"}));
  `,
  );
  const start = await f.run("start");
  assert.equal(start.ok, true);
  assert.equal(start.running, true);
  const stop = await f.run("stop");
  assert.equal(stop.ok, true);
  assert.equal(stop.running, false);
  assert.equal(stop.phoneCount, 2);
  const calls = await readFile(join(f.dir, "calls"), "utf8");
  assert.deepEqual(
    calls
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
    [
      ["--state", f.dir, "start", "--json", "--supervise"],
      ["--state", f.dir, "stop", "--json"],
    ],
  );
  await saveJSON(marker, {
    ...pointer,
    ready: false,
    application: "codex-phone",
  });
  assert.equal((await f.run("start")).code, "installation_invalid");
  assert.equal(await readFile(join(f.dir, "calls"), "utf8"), calls);
});
