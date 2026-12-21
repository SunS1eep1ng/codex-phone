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
  saveJSON,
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

// This mode always creates its own temporary root and fake Start menu. It has
// no option to select the real installation, log in, start Desktop or pair.
async function verify() {
  const base = await fs.mkdtemp(join(await fs.realpath(tmpdir()), "rv-安装 "));
  const dir = join(base, "state"),
    menu = join(base, "programs");
  try {
    const first = await install(dir, menu);
    const identity = await readJSON(join(dir, "config.json"));
    const phones = {
      phones: [
        {
          phoneId: "synthetic",
          name: "Android",
          expiresAt: Date.now() + 60000,
        },
      ],
      sessions: [],
    };
    await saveJSON(join(dir, "phones.json"), phones);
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
    assert.equal(cleanup.job.roots.length, 2);
    assert.equal(
      (await runUninstallCleanup(cleanup.job, { isAlive: () => false })).ok,
      true,
    );
    return {
      ok: true,
      code: "packaged_install_upgrade_menu_dependencies_cleanup_passed",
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
