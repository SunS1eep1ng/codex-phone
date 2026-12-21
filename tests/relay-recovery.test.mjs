import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { CloudflareRelay, probeRelay } from "../src/relay.mjs";
const deferred = () => {
  let resolve;
  const promise = new Promise((yes) => (resolve = yes));
  return { promise, resolve };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
function fixture(overrides = {}) {
  const timers = new Set(),
    children = [];
  let log = "",
    registrations = 0;
  const dependencies = {
    platform: "win32",
    arch: "x64",
    stopTimeoutMs: 5,
    download: async () => "synthetic-cloudflared-never-executed",
    spawnProcess: () => {
      const child = new EventEmitter();
      child.exitCode = null;
      child.kill = () => {
        child.exitCode = 0;
        child.emit("exit", 0);
        return true;
      };
      children.push(child);
      return child;
    },
    readLog: async () => log,
    writeLog: async (_path, text) => {
      log = text;
    },
    setInterval: (callback) => {
      const timer = { callback, unref() {} };
      timers.add(timer);
      return timer;
    },
    clearInterval: (timer) => timers.delete(timer),
    register: async () => {
      registrations++;
      return { ok: true };
    },
    probe: async () => ({ ok: true }),
    ...overrides,
  };
  const relay = new CloudflareRelay(
    {
      deviceId: "synthetic-pc",
      relay: {
        endpoint: "https://synthetic.invalid",
        registrationSecret: "synthetic",
      },
      ports: { gateway: 1 },
    },
    "synthetic-state-never-read",
    dependencies,
  );
  return {
    relay,
    timers,
    children,
    setLog: (value) => (log = value),
    get registrations() {
      return registrations;
    },
  };
}
test("external recovery cannot multiply the tunnel monitor; stop clears its only timer", async () => {
  const f = fixture();
  await f.relay.start();
  assert.equal(f.timers.size, 1);
  const firstTimer = f.relay.timer;
  f.children[0].emit("exit", 1);
  await f.relay.start();
  assert.equal(f.children.length, 2);
  assert.equal(f.timers.size, 1);
  assert.equal(f.relay.timer, firstTimer);
  await f.relay.stop();
  assert.equal(f.timers.size, 0);
  assert.equal(f.relay.child, null);
  assert.equal(f.relay.origin, "");
});
test("stop aborts a pending download and late completion cannot spawn; later start still works", async () => {
  const gate = deferred();
  let downloads = 0,
    signal;
  const f = fixture({
    download: async (_asset, _path, options) => {
      downloads++;
      signal = options.signal;
      return downloads === 1 ? gate.promise : "synthetic-only";
    },
  });
  const starting = f.relay.start();
  await tick();
  await f.relay.stop();
  assert.equal(signal.aborted, true);
  gate.resolve("late-synthetic-only");
  await starting;
  assert.equal(f.children.length, 0);
  assert.equal(f.timers.size, 0);
  await f.relay.start();
  assert.equal(f.children.length, 1);
  assert.equal(f.timers.size, 1);
  await f.relay.stop();
});
test("late registration from a stopped generation cannot overwrite a new origin", async () => {
  const gate = deferred();
  let count = 0,
    oldSignal;
  const f = fixture({
    register: async (_url, options) => {
      count++;
      if (count === 1) {
        oldSignal = options.signal;
        return gate.promise;
      }
      return { ok: true };
    },
  });
  await f.relay.start();
  f.setLog("https://old-synthetic.trycloudflare.com");
  const oldTick = f.relay.tick();
  await tick();
  await f.relay.stop();
  assert.equal(oldSignal.aborted, true);
  await f.relay.start();
  f.setLog("https://new-synthetic.trycloudflare.com");
  await f.relay.tick();
  assert.equal(f.relay.origin, "https://new-synthetic.trycloudflare.com");
  gate.resolve({ ok: true });
  await oldTick;
  assert.equal(f.relay.origin, "https://new-synthetic.trycloudflare.com");
  await f.relay.stop();
  assert.equal((await f.relay.health()).ok, false);
});
test("empty logs are valid; registration failures retry once and stable origins do not rewrite KV", async () => {
  let count = 0;
  const f = fixture({
    register: async () =>
      ++count === 1 ? { ok: false, status: 503 } : { ok: true },
  });
  await f.relay.start();
  await f.relay.tick();
  assert.equal(count, 0);
  f.setLog("https://synthetic.trycloudflare.com");
  await assert.rejects(f.relay.tick(), /TUNNEL_REGISTRATION_FAILED: 503/);
  assert.equal(f.relay.origin, "");
  await f.relay.tick();
  await f.relay.tick();
  assert.equal(count, 2);
  assert.equal(f.relay.error, null);
  assert.equal((await f.relay.health()).ok, true);
  await f.relay.stop();
});
test("child error invalidates registration state and the existing monitor recovers", async () => {
  const f = fixture();
  await f.relay.start();
  f.setLog("https://synthetic.trycloudflare.com");
  await f.relay.tick();
  assert(f.relay.origin);
  f.children[0].emit("error", Error("synthetic spawn failure"));
  assert.equal(f.relay.child, null);
  assert.equal(f.relay.origin, "");
  const monitor = [...f.timers][0];
  monitor.callback();
  for (let i = 0; i < 10 && f.children.length < 2; i++) await tick();
  assert.equal(f.children.length, 2);
  assert.equal(f.timers.size, 1);
  await f.relay.stop();
});

test("a rejected live Quick Tunnel is retired and recreated with backoff and one monitor", async () => {
  let now = 0;
  const f = fixture({ now: () => now });
  await f.relay.start();
  f.setLog("https://synthetic.trycloudflare.com\nRegistered tunnel connection");
  await f.relay.tick();
  assert(f.relay.origin);
  f.setLog(
    "https://synthetic.trycloudflare.com\nRegistered tunnel connection\nUnauthorized: Tunnel not found",
  );
  await f.relay.tick();
  assert.equal(f.children[0].exitCode, 0);
  assert.equal(f.relay.child, null);
  assert.equal((await f.relay.health()).registered, false);
  await f.relay.start();
  assert.equal(f.children.length, 1);
  now = 8000;
  await f.relay.start();
  assert.equal(f.children.length, 2);
  assert.equal(f.timers.size, 1);
  assert.equal(f.relay.origin, "");
  await f.relay.stop();
});

test("a later registered connection supersedes an earlier tunnel rejection in the same log", async () => {
  const f = fixture();
  await f.relay.start();
  f.setLog(
    "https://synthetic.trycloudflare.com\nUnauthorized: Tunnel not found\nRegistered tunnel connection",
  );
  await f.relay.tick();
  assert.equal(f.relay.child, f.children[0]);
  assert(f.relay.origin);
  await f.relay.stop();
});

test("signal-only Windows exits, including late kills, never re-register a dead tunnel", async (t) => {
  for (const late of [true, false]) {
    let now = 0;
    const f = fixture({ now: () => now });
    t.after(() => f.relay.stop());
    await f.relay.start();
    const child = f.children[0];
    const signalExit = () => {
      child.signalCode = "SIGTERM";
      child.emit("exit", null, child.signalCode);
    };
    child.kill = () => {
      if (!late) signalExit();
      return true;
    };
    f.setLog("https://fixture.trycloudflare.com");
    await f.relay.tick();
    f.setLog("Unauthorized: Tunnel not found");
    await f.relay.tick();
    if (late) {
      f.setLog("https://fixture.trycloudflare.com");
      await f.relay.tick();
      assert.equal(f.registrations, 1);
      signalExit();
    }
    assert.equal(child.exitCode, null);
    assert.equal(f.relay.child, null);
    assert.equal(f.relay.origin, "");
    now = 8000;
    await f.relay.tick();
    assert.equal(f.children.length, 2);
    assert.equal(f.registrations, 1);
  }
});

test("relay diagnosis distinguishes outages, a wrong PC, malformed entry and failed access checks", async () => {
  const config = {
    deviceId: "fixture",
    relay: { endpoint: "https://gateway.example" },
  };
  for (const [status, body, reason] of [
    [503, { error: "desktop_not_registered" }, "desktop_not_registered"],
    [503, { error: "desktop_unreachable" }, "desktop_unreachable"],
    [530, "Cloudflare", "desktop_unreachable"],
    [404, {}, "invalid_gateway"],
    [200, {}, "invalid_gateway"],
    [200, { deviceId: "other" }, "wrong_computer"],
  ]) {
    const result = await probeRelay(config, {
      request: async () =>
        new Response(typeof body === "string" ? body : JSON.stringify(body), {
          status,
        }),
      checkWS: async () => assert.fail("no valid gateway"),
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, reason);
    assert.ok(result.next.length);
  }
  const request = async (url) =>
    url.endsWith("/info")
      ? Response.json({ deviceId: "fixture" })
      : new Response("", { status: 401 });
  let checks = 0;
  const ready = await probeRelay(config, {
    request,
    checkWS: async () => checks++,
  });
  assert.equal(ready.ok, true);
  assert.equal(checks, 1);
  assert.equal(
    (
      await probeRelay(config, {
        request,
        checkWS: async () => {
          throw Error("unauthenticated_websocket_accepted");
        },
      })
    ).ok,
    false,
  );
});

const offline = { ok: false, reason: "desktop_unreachable" };
const healthy = { ok: true, identity: true };
async function monitored(t, identity) {
  let now = 0;
  const f = fixture({
    now: () => now,
    identity,
    propagationMs: 90,
    probeIntervalMs: 60,
    repairCooldownMs: 600,
  });
  await f.relay.start();
  t.after(() => f.relay.stop());
  f.setLog("https://fixture.trycloudflare.com");
  await f.relay.tick();
  f.at = async (time) => {
    now = time;
    await f.relay.tick();
  };
  return f;
}
test("persistent registration loss reuses the healthy tunnel, with KV grace and write cooldown", async (t) => {
  const calls = [];
  const f = await monitored(t, async (config, { endpoint, workerOnly }) => {
    calls.push(endpoint);
    return workerOnly || endpoint !== config.relay.endpoint
      ? healthy
      : { ok: false, reason: "desktop_not_registered" };
  });
  await f.at(89);
  assert.equal(calls.length, 0);
  for (const time of [90, 91, 150]) await f.at(time);
  assert.equal(calls.length, 2);
  assert.equal(f.registrations, 1);
  await f.at(210);
  assert.equal(f.registrations, 2);
  for (const time of [300, 360, 420, 480]) await f.at(time);
  assert.equal(f.registrations, 2);
  assert.equal(f.children[0].exitCode, null);
});

test("rotation and shared log access failures cannot disable live route checks", async (t) => {
  let calls = 0;
  const f = await monitored(t, async () => {
    calls++;
    return healthy;
  });
  f.setLog("");
  await f.at(90);
  f.setLog("Registered tunnel connection");
  await f.at(150);
  const reader = f.relay.dependencies.readLog;
  f.relay.dependencies.readLog = async () => {
    throw Object.assign(Error("busy"), { code: "EBUSY" });
  };
  await f.at(210);
  assert.match(f.relay.error, /EBUSY/);
  f.relay.dependencies.readLog = reader;
  await f.at(270);
  assert.equal(f.relay.error, null);
  assert.equal(calls, 4);
  assert.equal(f.registrations, 1);
});
test("only sustained failures with a verified Worker and failed direct route retire the owned process", async (t) => {
  let result = offline,
    worker = healthy;
  const f = await monitored(t, async (_config, { workerOnly }) =>
    workerOnly ? worker : result,
  );
  for (const time of [90, 150]) await f.at(time);
  for (const reason of [
    "dns",
    "network",
    "timeout",
    "wrong_computer",
    "invalid_gateway",
  ]) {
    result = { ok: false, reason };
    for (let n = 0; n < 3; n++) await f.at(f.relay.watch.next);
  }
  result = offline;
  worker = { ok: false, reason: "wrong_computer" };
  for (let n = 0; n < 4; n++) await f.at(f.relay.watch.next);
  assert.equal(f.children[0].exitCode, null);
  assert.equal(f.registrations, 1);
  worker = healthy;
  await f.at(f.relay.watch.next);
  assert.equal(f.children[0].exitCode, 0);
  assert.equal(f.relay.child, null);
  await f.at(f.relay.nextStartAt);
  assert.equal(f.children.length, 2);
  assert.equal(f.timers.size, 1);
});
test("late route checks cannot restart a paused tunnel or overlap another probe", async (t) => {
  const deferredProbe = deferred();
  let calls = 0,
    signal;
  const f = await monitored(t, async (_config, options) => {
    calls++;
    signal = options.signal;
    return deferredProbe.promise;
  });
  const pending = f.at(90);
  await tick();
  await f.at(155);
  assert.equal(calls, 1);
  await f.relay.stop();
  assert.equal(signal.aborted, true);
  deferredProbe.resolve(offline);
  await pending;
  assert.equal(f.registrations, 1);
  assert.equal(f.timers.size, 0);
  assert.equal(f.relay.child, null);
});
