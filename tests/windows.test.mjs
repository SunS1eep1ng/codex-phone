import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { join, resolve } from "node:path";
import { runLauncher } from "../scripts/launcher.mjs";
import {
  activateDesktop,
  verifyDesktopPort,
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
};
const app = (pid, port, exe = `"${newer}"`) => ({
  path: newer,
  pid,
  commandLine: port ? `${exe} --remote-debugging-port=${port}` : exe,
});
const alreadyRunning = (running) => ({
  inspect: async () => selectDesktop({ running, installed: [newer] }),
  verify: async () => assert.fail("must not probe a different profile"),
  activate: async () => assert.fail("must not launch another instance"),
});
test("Store activation addresses the Start menu application and only requests a loopback port", async () => {
  const { signal } = new AbortController();
  let script;
  const pid = await activateDesktop(
    45678,
    signal,
    async (source, args, options) => {
      script = source;
      assert.deepEqual(args, []);
      assert.equal(options.signal, signal);
      return "1234";
    },
  );
  assert.equal(pid, 1234);
  assert.match(script, /OpenAI\.Codex_2p2nqsd0c76g0!App/);
  assert.match(script, /\.ActivateApplication\(/);
  assert.match(script, /--remote-debugging-port=45678\b/);
  assert.match(script, /--remote-debugging-address=127\.0\.0\.1\b/);
  assert.doesNotMatch(
    script,
    /chatgpt-desktop\.exe|--user-data-dir|Start-Process/i,
  );
});
test("activation rejects an invalid port, missing registration or invalid PID and defers to a racing Desktop", async () => {
  for (const port of [0, 65536, "45678"]) {
    await assert.rejects(
      activateDesktop(port, undefined, async () =>
        assert.fail("invalid port reached Windows"),
      ),
      { code: "desktop_activation_failed" },
    );
  }
  for (const [output, code] of [
    ["", "desktop_activation_unavailable"],
    ["busy", "desktop_starting"],
    ["0", "desktop_activation_failed"],
    ["invalid", "desktop_activation_failed"],
  ]) {
    await assert.rejects(
      activateDesktop(45678, undefined, async () => output),
      { code },
    );
  }
});
test("cold start activates the registered application once and subsequent service starts reuse Desktop", async () => {
  const config = { ports: { desktop: 0 }, desktopPath: old };
  const { signal } = new AbortController();
  const calls = [];
  const first = await ensureDesktop(config, {
    ...cold,
    signal,
    activate: async (port, observed) => {
      calls.push([port, observed]);
      return 1234;
    },
  });
  assert.equal(first.launched, true);
  assert.equal(first.pid, 1234);
  assert.ok(first.port > 0);
  assert.deepEqual(calls, [[first.port, signal]]);
  assert.equal(config.ports.desktop, first.port);
  const running = [app(first.pid, first.port)];
  for (let i = 0; i < 3; i++) {
    const next = await ensureDesktop(config, {
      ...alreadyRunning(running),
      verify: async (port) => {
        assert.equal(port, first.port);
        return { pid: first.pid };
      },
    });
    assert.equal(next.reused, true);
    assert.equal(next.port, first.port);
  }
});
test("ordinary running Desktop stays open without launching a second profile", async () => {
  const result = await ensureDesktop(
    { ports: { desktop: 0 } },
    alreadyRunning([app(1)]),
  );
  assert.equal(result.code, "desktop_normal_exit_required");
});
test("an alias launch with a valid official path and port is still a separate profile", async () => {
  for (const executable of [
    "chatgpt-desktop.exe",
    '"chatgpt-desktop.exe"',
    alias,
    `"${alias}"`,
  ]) {
    const config = { ports: { desktop: 0 } };
    const result = await ensureDesktop(
      config,
      alreadyRunning([
        app(1, 45678, executable),
        app(2, 45678, `"${newer}" --type=renderer`),
        app(3),
      ]),
    );
    assert.equal(result.code, "desktop_profile_mismatch");
    assert.equal(config.ports.desktop, 0);
  }
});
test("direct native reconnect rejects the alias and its profile reported by a child", async () => {
  const owner = { ...app(1, 45678), address: "127.0.0.1" };
  for (const other of [{ commandLine: alias }, { otherProfile: true }]) {
    await assert.rejects(
      verifyDesktopPort(45678, async () => [{ ...owner, ...other }]),
      {
        code: "desktop_profile_mismatch",
      },
    );
  }
  assert.equal(await verifyDesktopPort(45678, async () => [owner]), owner);
});
test("when both profiles have ports, only the non-alias application is verified", async () => {
  const config = { ports: { desktop: 45678 } };
  const checked = [];
  const result = await ensureDesktop(config, {
    ...alreadyRunning([app(1, 45678, `"${alias}"`), app(2, 45679)]),
    verify: async (port) => {
      checked.push(port);
      return { pid: 2 };
    },
  });
  assert.equal(result.reused, true);
  assert.deepEqual(checked, [45679]);
  assert.equal(config.ports.desktop, 45679);
});
test("a different port owner cannot be substituted for the selected application", async () => {
  const config = { ports: { desktop: 0 } };
  await assert.rejects(
    ensureDesktop(config, {
      ...alreadyRunning([app(2, 45678)]),
      verify: async () => ({ pid: 1 }),
    }),
    { code: "desktop_port_owner_invalid" },
  );
  assert.equal(config.ports.desktop, 0);
});
test("unavailable registration and activation failures never fall back to the internal executable", async () => {
  for (const [error, code] of [
    [
      Object.assign(new Error(), { code: "desktop_activation_unavailable" }),
      "desktop_activation_unavailable",
    ],
    [new Error("activation failed"), "desktop_activation_failed"],
    [
      Object.assign(new Error(), { code: "desktop_starting" }),
      "desktop_starting",
    ],
  ]) {
    const config = { ports: { desktop: 0 } };
    let attempts = 0;
    const result = await ensureDesktop(config, {
      ...cold,
      activate: async () => {
        attempts++;
        throw error;
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(attempts, 1);
    assert.equal(config.ports.desktop, 0);
  }
});
test("a stop before activation prevents a late Desktop launch", async () => {
  const lifetime = new AbortController();
  let checks = 0,
    launches = 0;
  await assert.rejects(
    ensureDesktop(
      { ports: { desktop: 0 } },
      {
        ...cold,
        signal: lifetime.signal,
        checkCancelled: async () => {
          if (++checks === 3) lifetime.abort();
        },
        activate: async () => {
          launches++;
          return 1234;
        },
      },
    ),
    { name: "AbortError" },
  );
  assert.equal(launches, 0);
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

for (const action of ["start", "pair"]) {
  test(`Windows ${action} shortcut opens the management panel only for start`, async () => {
    const root = resolve("fake installation");
    const dir = resolve("mock private state");
    const runtime = join(root, "runtime/node.exe");
    const calls = [];
    const spawnProcess = (file, args, options) => {
      const child = new EventEmitter();
      const call = { file, args, options, unref: false };
      calls.push(call);
      child.unref = () => {
        call.unref = true;
      };
      queueMicrotask(() => {
        child.emit("spawn");
        child.emit("close", file === runtime && action === "pair" ? 2 : 0);
      });
      return child;
    };
    const code = await runLauncher({
      root,
      dir,
      action,
      runtime,
      spawnProcess,
    });
    const start = action === "start";
    assert.equal(code, start ? 0 : 2);
    assert.equal(calls.length, start ? 2 : 1);
    const cli = calls.find((c) => c.file === runtime);
    assert.equal(cli.options.windowsHide, true);
    assert.deepEqual(cli.args, [
      join(root, "dist/cli.mjs"),
      "--state",
      dir,
      action,
      "--open",
      ...(start ? ["--supervise"] : []),
    ]);
    if (!start) return;
    const panel = calls.find(
      (c) => c.file === join(root, "build/RemoteVibe.exe"),
    );
    assert.deepEqual(panel.args, ["--state", dir, "--node", runtime]);
    assert.notEqual(panel.options.windowsHide, true);
    assert.equal(panel.options.detached, true);
    assert.equal(panel.unref, true);
  });
}
