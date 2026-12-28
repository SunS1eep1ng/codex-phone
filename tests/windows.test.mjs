import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  selectDesktop,
  officialPath,
  freePort,
  ensureDesktop,
} from "../src/windows.mjs";
import { runTool } from "../src/relay.mjs";
const old =
    "C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe",
  newer = old.replace("26.1.0", "26.2.0");
test("old running official instance remains valid after Store update", () => {
  const plan = selectDesktop({
    running: [
      { path: old, pid: 1 },
      { path: "C:\\fake\\ChatGPT.exe", pid: 2 },
    ],
    installed: [newer],
  });
  assert.equal(plan.running.length, 1);
  assert.equal(plan.running[0].path, old);
  assert.equal(plan.launchPath, newer);
  assert(!officialPath("C:\\fake\\ChatGPT.exe"));
});
const alias =
  "C:\\Local\\Microsoft\\WindowsApps\\OpenAI.Codex_2p2nqsd0c76g0\\chatgpt-desktop.exe";
const cold = {
  inspect: async () => selectDesktop({ running: [], installed: [newer] }),
  resolveAlias: async () => alias,
};
test("cold start uses the packaged alias and subsequent service starts reuse Desktop", async () => {
  const config = { ports: { desktop: 0 }, desktopPath: old };
  let launch,
    detached = false;
  const first = await ensureDesktop(config, {
    ...cold,
    spawnDesktop(file, args, options) {
      launch = { file, args, options };
      const child = new EventEmitter();
      child.unref = () => {
        detached = true;
      };
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
  });
  assert.equal(first.launched, true);
  assert.equal(launch.file, alias);
  assert.equal(detached, true);
  assert.equal(launch.options.detached, true);
  assert.equal(launch.options.windowsHide, false);
  assert.equal(
    Object.keys(launch.options.env).some((k) => /^CODEX_PHONE_/i.test(k)),
    false,
  );
  assert.ok(first.port > 0);
  assert.deepEqual(launch.args, [
    `--remote-debugging-port=${first.port}`,
    "--remote-debugging-address=127.0.0.1",
  ]);
  const running = [{ path: newer, commandLine: launch.args.join(" ") }];
  for (let i = 0; i < 3; i++) {
    const next = await ensureDesktop(config, {
      inspect: async () => selectDesktop({ running, installed: [newer] }),
      verify: async (port) => assert.equal(port, first.port),
      resolveAlias: async () => assert.fail("must not relaunch"),
      spawnDesktop: () => assert.fail("must not spawn"),
    });
    assert.equal(next.reused, true);
    assert.equal(next.port, first.port);
  }
});
test("ordinary running Desktop stays open without launching a second profile", async () => {
  let launches = 0;
  const result = await ensureDesktop(
    { ports: { desktop: 0 } },
    {
      ...cold,
      inspect: async () => ({ running: [{ path: newer, commandLine: newer }] }),
      spawnDesktop: () => {
        launches++;
      },
    },
  );
  assert.equal(launches, 0);
  assert.equal(result.code, "desktop_normal_exit_required");
});
test("missing alias and asynchronous activation errors never fall back to the internal executable", async () => {
  for (const found of [false, true]) {
    const files = [];
    const config = { ports: { desktop: 0 } };
    const result = await ensureDesktop(config, {
      ...cold,
      resolveAlias: async () => (found ? alias : ""),
      spawnDesktop(file) {
        files.push(file);
        const child = new EventEmitter();
        queueMicrotask(() =>
          child.emit("error", new Error("activation failed")),
        );
        return child;
      },
    });
    assert.equal(result.ok, false);
    assert.equal(
      result.code,
      found ? "desktop_activation_failed" : "desktop_activation_unavailable",
    );
    assert.deepEqual(files, found ? [alias] : []);
    assert.equal(config.ports.desktop, 0);
  }
});
test("a stop while Windows resolves the alias prevents a late desktop launch", async () => {
  const lifetime = new AbortController();
  await assert.rejects(
    ensureDesktop(
      { ports: { desktop: 0 } },
      {
        ...cold,
        signal: lifetime.signal,
        resolveAlias: async () => {
          lifetime.abort();
          return alias;
        },
        spawnDesktop: () => assert.fail("must not spawn after stop"),
      },
    ),
    { name: "AbortError" },
  );
});
test("occupied ports are rejected, never killed", async () => {
  const net = await import("node:net");
  const s = net.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  await assert.rejects(freePort(s.address().port), { code: "EADDRINUSE" });
  await new Promise((r) => s.close(r));
});
test("child failures retain real exit code; empty output is valid", async () => {
  assert.equal(await runTool(process.execPath, ["-e", ""]), "");
  await assert.rejects(
    runTool(process.execPath, ["-e", "process.exit(7)"]),
    /CHILD_EXIT_7/,
  );
});
