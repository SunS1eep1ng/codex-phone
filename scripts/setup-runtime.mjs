// Entry point inside the self-extracting Windows package. No npm or build tools.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  readJSON,
  stateRoot,
  pathIsWithin,
  PhoneError,
} from "../src/state.mjs";
import {
  assertPanelClosed,
  powershell,
  removeShortcuts,
  setLoginStartup,
} from "../src/windows.mjs";
import { commandRunner, performInstall } from "./install-transaction.mjs";
import { readActiveInstallation } from "./install-pointer.mjs";
import { PhoneAuth } from "../src/auth.mjs";
import {
  prepareUninstallCleanup,
  runUninstallCleanup,
} from "./uninstall-cleanup.mjs";

const sourceRoot = resolve(import.meta.dirname, "..");
async function stage(root) {
  const records = await readJSON(join(sourceRoot, "runtime-files.json"));
  const required = new Set([
    "runtime/node.exe",
    "dist/cli.mjs",
    "build/RemoteVibe.exe",
    "scripts/panel-adapter.mjs",
    "dist/upstream/dist/index.html",
    "node_modules/wrangler/bin/wrangler.js",
  ]);
  for (const [name, digest] of Object.entries(records)) {
    const file = resolve(sourceRoot, name),
      target = resolve(root, name);
    if (
      !pathIsWithin(file, sourceRoot) ||
      !pathIsWithin(target, root) ||
      !(await fs.lstat(file)).isFile()
    )
      throw Error("INVALID_PACKAGE_FILE");
    await fs.mkdir(dirname(target), { recursive: true });
    await fs.copyFile(file, target, fs.constants.COPYFILE_EXCL);
    if (
      createHash("sha256")
        .update(await fs.readFile(target))
        .digest("hex") !== digest
    )
      throw Error("PACKAGE_CHECKSUM_MISMATCH");
    required.delete(name);
  }
  if (required.size) throw Error("INCOMPLETE_PACKAGE");
}

async function install(dir, programsDir) {
  const config = await readJSON(join(dir, "config.json"), null);
  if (config) await assertPanelClosed(dir, config.deviceId);
  return performInstall({
    sourceRoot,
    stateDir: dir,
    programsDir,
    preparePackage: stage,
  });
}

async function remove(dir) {
  const active = await readActiveInstallation(dir, {
    fallbackRoot: sourceRoot,
  });
  if (!active.managed) throw new PhoneError("installation_previous_unverified");
  // Keep the cleanup helper's runtime outside the generation it must remove.
  const r = await commandRunner(
    process.execPath,
    [join(active.root, "dist/cli.mjs"), "--state", dir, "uninstall", "--json"],
    { cwd: sourceRoot },
  );
  const answer = JSON.parse(r.stdout);
  if (
    !answer.ok ||
    !answer.cleanupResultFile ||
    !pathIsWithin(answer.cleanupResultFile, dir)
  )
    throw new PhoneError(answer.code || "uninstall_failed");
  for (let i = 0; i < 300; i++) {
    const result = await readJSON(answer.cleanupResultFile, null).catch(
      () => null,
    );
    if (result) return result;
    await sleep(200);
  }
  throw new PhoneError("installation_cleanup_pending");
}

// The installed Node runs this function in its own generation. All imports
// resolve there. No dependency is borrowed from the repository or the setup EXE.
async function smokeGateway() {
  const { default: assert } = await import("node:assert/strict");
  const { EventEmitter } = await import("node:events");
  const { join } = await import("node:path");
  const { readJSON } = await import("./src/state.mjs");
  const { serve, control } = await import("./src/service.mjs");
  const { setTimeout: sleep } = await import("node:timers/promises");
  const dir = process.env.CODEX_PHONE_STATE;
  const config = await readJSON(join(dir, "config.json"));
  assert.equal(config.ports.control, 0);
  assert.equal(config.ports.gateway, 0);
  assert.equal(config.relay.endpoint, "");
  config.relay.endpoint = "https://offline.example.test";
  const thread = { id: "sample-thread", turns: [{ id: "turn", items: [] }] };
  const driver = Object.assign(new EventEmitter(), {
    state: "ready",
    port: 0,
    epoch: "simulation",
    connect: async () => {},
    close: async () => {},
    health: async () => ({ ok: true, nativeThreadList: true }),
    rpc: async (method) =>
      method === "thread/read"
        ? { thread }
        : method === "thread/list"
          ? { data: [thread] }
          : [],
  });
  const service = await serve(config, dir, {
    driver,
    ensureDesktop: async () => ({ ok: true, reused: true }),
    relay: {
      start: async () => {},
      stop: async () => {},
      health: async () => ({ ok: true }),
    },
  });
  try {
    for (let i = 0; i < 100 && !service.status().connection.nativeReady; i++)
      await sleep(50);
    assert.equal(service.status().connection.nativeReady, true);
    const base = "http://127.0.0.1:" + config.ports.gateway;
    const post = (url, data, cookie = "") =>
      fetch(base + url, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(10000),
      });
    assert.equal((await fetch(base + "/")).status, 401);
    const pairing = await control(config, "pair", {});
    const paired = await post("/phone-api/pair", {
      deviceId: config.deviceId,
      code: pairing.code,
      name: "Isolated Android",
    });
    assert.equal(paired.status, 200);
    const phone = await paired.json();
    const renewed = await post("/phone-api/session", phone);
    assert.equal(renewed.status, 200);
    const cookie = renewed.headers.get("set-cookie").split(";")[0];
    const page = await fetch(base + "/", { headers: { cookie } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /phone-recovery\.js/);
    const result = await post(
      "/codex-api/rpc",
      {
        method: "thread/read",
        params: { threadId: thread.id, includeTurns: true },
      },
      cookie,
    );
    assert.equal(result.status, 200);
    assert.equal((await result.json()).result.thread.id, thread.id);
    await control(config, "revoke", { phoneId: phone.phoneId });
    assert.equal(
      (await fetch(base + "/", { headers: { cookie } })).status,
      401,
    );
    console.log("offline_gateway_passed");
  } finally {
    await service.cleanup();
  }
}

// This mode always creates its own temporary root and fake Start menu. It has
// no option to select the real installation, log in, start Desktop or pair.
async function verify() {
  const base = await fs.mkdtemp(join(await fs.realpath(tmpdir()), "rv-安装 "));
  const dir = join(base, "state"),
    menu = join(base, "programs");
  try {
    const first = await install(dir, menu);
    const identity = await readJSON(join(dir, "config.json"));
    const auth = await PhoneAuth.open(identity, dir);
    const grant = await auth.pair({
      deviceId: identity.deviceId,
      name: "Synthetic Android",
      code: (await auth.pairCode()).code,
    });
    const phones = await readJSON(join(dir, "phones.json"));
    // Simulate an independently paired prototype alongside the new installation.
    const legacy = join(base, "prototype");
    const older = await PhoneAuth.open({ deviceId: "prototype" }, legacy);
    const olderGrant = await older.pair({
      deviceId: "prototype",
      code: (await older.pairCode()).code,
    });
    const original = await fs.readFile(join(legacy, "phones.json"));
    const startup = join(menu, "Startup", "RemoteVibe.lnk");
    await assert.rejects(fs.access(startup));
    await setLoginStartup(first.root, dir, true, {
      programsDir: menu,
      runtime: join(first.root, "runtime/node.exe"),
    });
    await fs.access(startup);
    const second = await install(dir, menu);
    assert.equal(second.previous, first.root);
    assert.equal(
      (await readJSON(join(dir, "config.json"))).deviceId,
      identity.deviceId,
    );
    assert.deepEqual(await readJSON(join(dir, "phones.json")), phones);
    // Fail after switching the active pointer, before committing the third
    // generation. Use real packaged processes for preparation and rollback.
    let injected = false;
    await assert.rejects(
      performInstall({
        stateDir: dir,
        sourceRoot,
        programsDir: menu,
        preparePackage: stage,
        runner: (exe, args, opts) => {
          if (
            args.includes("setup") &&
            args.includes(dir) &&
            opts.env.CODEX_PHONE_INSTALL_TOKEN
          ) {
            injected = true;
            return Promise.resolve({
              code: 1,
              stdout: "",
              stderr: "activation test",
            });
          }
          return commandRunner(exe, args, opts);
        },
      }),
      { code: "installation_activation_failed" },
    );
    assert.equal(injected, true);
    assert.equal((await readActiveInstallation(dir)).root, second.root);
    const restored = await PhoneAuth.open(
      await readJSON(join(dir, "config.json")),
      dir,
    );
    assert.equal((await restored.session(grant)).phoneId, grant.phoneId);
    await assert.rejects(restored.session(olderGrant), {
      code: "wrong_computer",
    });
    const runtime = join(second.root, "runtime/node.exe");
    const link = join(menu, "codex-phone", "远程vibe.lnk").replaceAll(
      "'",
      "''",
    );
    const target = JSON.parse(
      await powershell(
        "$ErrorActionPreference='Stop'; Add-Type -LiteralPath '" +
          join(sourceRoot, "windows/Shortcut.cs").replaceAll("'", "''") +
          "'; $s=[RemoteVibe.Shortcut]::new('" +
          link +
          "'); $login=[RemoteVibe.Shortcut]::new('" +
          startup.replaceAll("'", "''") +
          "'); ConvertTo-Json -Compress @($s.TargetPath,$s.Arguments,$login.TargetPath,$login.Arguments)",
      ),
    );
    assert.equal(target[0], second.panel);
    assert(target[1].includes(runtime));
    assert.equal(target[2], second.panel);
    assert.ok(target[3].startsWith("--login ") && target[3].includes(runtime));
    const check = async (args) => {
      const r = await commandRunner(runtime, args, {
        cwd: second.root,
        env: {
          ...process.env,
          CODEX_PHONE_STATE: dir,
          WRANGLER_SEND_METRICS: "false",
          WRANGLER_HOME: join(base, "data"),
          XDG_CONFIG_HOME: join(base, "settings"),
          APPDATA: join(base, "profile"),
          LOCALAPPDATA: join(base, "local"),
        },
      });
      if (r.code !== 0 && r.code !== 2) throw Error(r.stderr || r.stdout);
      return r.stdout;
    };
    const state = JSON.parse(
      await check(["scripts/panel-adapter.mjs", "status", "--state", dir]),
    );
    assert.equal(state.code, "relay_not_configured");
    assert.equal(state.phoneCount, 1);
    assert.match(
      await check(["node_modules/wrangler/bin/wrangler.js", "--version"]),
      /\d+\.\d+\.\d+/,
    );
    await check([
      "--input-type=module",
      "-e",
      "await Promise.all(['./dist/upstream/dist-cli/server.mjs','./src/pairing.mjs','./src/supervisor.mjs','./src/native.mjs'].map(p=>import(p)))",
    ]);
    const gatewayCheck = await check([
      "--input-type=module",
      "-e",
      "await (" + smokeGateway.toString() + ")()",
    ]);
    assert.match(gatewayCheck, /offline_gateway_passed/);
    const worker = await check([
      "node_modules/wrangler/bin/wrangler.js",
      "deploy",
      "src/worker-template.mjs",
      "--dry-run",
      "--compatibility-date",
      "2026-10-30",
      "--name",
      "offline-test",
      "--outdir",
      join(base, "dry-run"),
    ]);
    assert.match(worker, /dry-run/i);
    const tunnel = await commandRunner(
      join(second.root, "runtime/cloudflared.exe"),
      ["--version"],
      { cwd: second.root },
    );
    assert.equal(tunnel.code, 0);
    await removeShortcuts(second.root, dir, { programsDir: menu, runtime });
    await assert.rejects(fs.access(startup));
    assert.equal((await fs.readdir(join(menu, "codex-phone"))).length, 0);
    const cleanup = await prepareUninstallCleanup(dir, identity.deviceId, {
      bootstrapRoot: sourceRoot,
    });
    assert.equal(cleanup.job.roots.length, 3);
    assert.equal(
      (await runUninstallCleanup(cleanup.job, { isAlive: () => false })).ok,
      true,
    );
    assert.deepEqual(await fs.readFile(join(legacy, "phones.json")), original);
    assert.equal((await older.session(olderGrant)).phoneId, olderGrant.phoneId);
    return {
      ok: true,
      code: "packaged_install_upgrade_rollback_menu_gateway_pairing_cleanup_passed",
    };
  } finally {
    await fs.rm(base, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 250,
    });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  try {
    if (
      process.platform !== "win32" ||
      !["install", "remove", "verify"].includes(mode) ||
      resolve(process.execPath) !== join(sourceRoot, "runtime", "node.exe")
    )
      throw new PhoneError("invalid_installer");
    const result =
      mode === "verify"
        ? await verify()
        : mode === "remove"
          ? await remove(stateRoot())
          : await install(stateRoot());
    process.stdout.write(
      JSON.stringify({ ok: result.ok, code: result.code, panel: result.panel }),
    );
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    if (mode === "verify") console.error(error);
    process.stdout.write(
      JSON.stringify({ ok: false, code: error.code || "installation_failed" }),
    );
    process.exitCode = 1;
  }
}
