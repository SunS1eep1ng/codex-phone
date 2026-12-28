import { spawn } from "node:child_process";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readActiveInstallation } from "./install-pointer.mjs";

export async function runLauncher({
  root,
  dir,
  action,
  runtime = process.execPath,
  spawnProcess = spawn,
}) {
  const args = [
    join(root, "dist/cli.mjs"),
    "--state",
    dir,
    action,
    "--open",
    ...(action === "start" ? ["--supervise"] : []),
  ];
  const cli = spawnProcess(runtime, args, {
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, CODEX_PHONE_STATE: dir },
  });
  const [code] = await once(cli, "close");
  // Wait for the service check so the panel's first diagnosis sees current
  // state. A second invocation wakes the existing panel for this state root.
  if (action === "start") {
    const panel = spawnProcess(
      join(root, "build/RemoteVibe.exe"),
      ["--state", dir, "--node", runtime],
      { cwd: root, detached: true, stdio: "ignore", windowsHide: false },
    );
    await once(panel, "spawn");
    panel.unref();
  }
  return code ?? 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [, , bootstrap, dir, action] = process.argv;
    if (!dir || !["start", "pair"].includes(action))
      throw Error(
        "Launcher requires a private state directory and start/pair action.",
      );
    const active = await readActiveInstallation(dir, {
      fallbackRoot: resolve(
        bootstrap || fileURLToPath(new URL("..", import.meta.url)),
      ),
    });
    process.exitCode = await runLauncher({ root: active.root, dir, action });
  } catch (e) {
    console.error(e.code || e.message);
    process.exitCode = 1;
  }
}
