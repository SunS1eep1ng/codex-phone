import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { basename, dirname, join } from "node:path";
import { lstat, open } from "node:fs/promises";
import { promisify } from "node:util";
import net from "node:net";
import { pathKey, PhoneError, readJSON, saveJSON } from "./state.mjs";
import { readActiveInstallation } from "../scripts/install-pointer.mjs";
const exec = promisify(execFile);
export async function powershell(script, args = []) {
  const { stdout } = await exec(
    "powershell.exe",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);" + script,
      ...args,
    ],
    { windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024 },
  );
  return stdout.trim();
}
export const officialPath = (p) =>
  typeof p === "string" &&
  /[\\/]WindowsApps[\\/]OpenAI\.Codex_[0-9.]+_x64__2p2nqsd0c76g0[\\/]app[\\/]ChatGPT\.exe$/i.test(
    p,
  );
export function selectDesktop({ running, installed }) {
  const valid = running.filter((p) => officialPath(p.path));
  return {
    running: valid,
    launchPath: installed.find(officialPath) || valid[0]?.path || null,
  };
}
export async function inventory() {
  if (process.platform !== "win32")
    throw new PhoneError(
      "unsupported_platform",
      "Windows Desktop is required.",
    );
  const raw = await powershell(
    `$ErrorActionPreference='Stop';$r=@(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe'" | ForEach-Object {@{pid=$_.ProcessId;path=$_.ExecutablePath;commandLine=$_.CommandLine}});$i=@(Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | ForEach-Object {Join-Path $_.InstallLocation 'app\\ChatGPT.exe'});@{running=$r;installed=$i}|ConvertTo-Json -Depth 5 -Compress`,
  );
  return selectDesktop(JSON.parse(raw));
}
// Launch through the registered App execution alias. Starting the internal
// WindowsApps binary directly can lose the package identity and signed-in profile.
// Resolve only on cold start, never via PATH or a user-supplied executable.
export async function desktopAlias() {
  return powershell(String.raw`
    $ErrorActionPreference='Stop'
    $pkg=Get-AppxPackage -Name OpenAI.Codex | Where-Object PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' | Sort-Object Version -Descending | Select-Object -First 1
    if (!$pkg) {return}
    $app=(Get-AppxPackageManifest -Package $pkg.PackageFullName).Package.Applications.Application |
      Where-Object { $_.Id -eq 'App' -and ($_.Executable -replace '\\','/') -eq 'app/ChatGPT.exe' }
    $name='chatgpt-desktop.exe'
    if ($app.Extensions.Extension.AppExecutionAlias.ExecutionAlias.Alias -notcontains $name) {return}
    $folder=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('Microsoft\WindowsApps\'+$pkg.PackageFamilyName)
    $file=Get-Item -LiteralPath (Join-Path $folder $name) -Force -ErrorAction SilentlyContinue
    if ($file -and ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
        $file.Length -eq 0 -and $file.LinkType -notin @('SymbolicLink','Junction')) {
      $file.FullName
    }
  `);
}
export async function portOwner(port) {
  if (!port) return null;
  return JSON.parse(
    await powershell(
      `$items=@(Get-NetTCPConnection -State Listen -LocalPort ${Number(port)} -ErrorAction SilentlyContinue | ForEach-Object {$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$_.OwningProcess);@{pid=$p.ProcessId;path=$p.ExecutablePath;address=$_.LocalAddress}});ConvertTo-Json -InputObject $items -Compress`,
    ),
  );
}
export async function verifyDesktopPort(port) {
  const owners = await portOwner(port);
  const owner = owners?.[0];
  if (
    !owner ||
    !owners.every(
      (item) =>
        officialPath(item.path) &&
        item.pid === owner.pid &&
        ["127.0.0.1", "::1"].includes(item.address),
    )
  )
    throw new PhoneError(
      "desktop_port_owner_invalid",
      "Desktop debug port must belong to an official loopback-only Desktop instance.",
      ["Run doctor; do not kill another process."],
    );
  return owner;
}
export async function freePort(preferred = 0) {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(preferred, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}
export async function ensureDesktop(
  config,
  {
    signal,
    checkCancelled = async () => {},
    inspect = inventory,
    verify = verifyDesktopPort,
    resolveAlias = desktopAlias,
    spawnDesktop = spawn,
  } = {},
) {
  signal?.throwIfAborted();
  await checkCancelled();
  const data = await inspect();
  signal?.throwIfAborted();
  await checkCancelled();
  for (const p of data.running) {
    const match = /--remote-debugging-port[= ](\d+)/.exec(p.commandLine || "");
    if (match) {
      const port = Number(match[1]);
      await verify(port);
      signal?.throwIfAborted();
      config.ports.desktop = port;
      return { ok: true, reused: true, port, path: p.path };
    }
  }
  if (data.running.length)
    return {
      ok: false,
      code: "desktop_normal_exit_required",
      next: [
        "Normally exit Codex, including the tray icon. The companion will reopen it. Do not force-close it.",
      ],
    };
  const path = data.launchPath;
  if (!path || !officialPath(path))
    return {
      ok: false,
      code: "desktop_not_installed",
      next: ["Install and log in to the official Codex Desktop app."],
    };
  const alias = await resolveAlias().catch(() => null);
  if (!alias)
    return {
      ok: false,
      code: "desktop_activation_unavailable",
      next: [
        "Check the chatgpt-desktop.exe app execution alias in Windows Settings and the official Store installation.",
      ],
    };
  let port;
  try {
    port = await freePort(config.ports.desktop);
  } catch (e) {
    if (e.code !== "EADDRINUSE") throw e;
    port = await freePort();
  }
  await checkCancelled();
  signal?.throwIfAborted();
  try {
    // Keep companion-only state, setup tokens and relay proxy out of Desktop.
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (
        /^CODEX_PHONE_/i.test(key) ||
        (config.proxy &&
          /^HTTPS?_PROXY$/i.test(key) &&
          env[key] === config.proxy)
      )
        delete env[key];
    }
    const child = spawnDesktop(
      alias,
      [
        `--remote-debugging-port=${port}`,
        "--remote-debugging-address=127.0.0.1",
      ],
      { detached: true, stdio: "ignore", windowsHide: false, env },
    );
    await once(child, "spawn");
    child.unref();
  } catch {
    return {
      ok: false,
      code: "desktop_activation_failed",
      next: [
        "Check the Windows app execution alias and retry. Do not launch the internal ChatGPT.exe directly.",
      ],
    };
  }
  config.ports.desktop = port;
  return { ok: true, launched: true, port, path };
}
export async function panelAvailable(root) {
  const file = join(root, "build", "RemoteVibe.exe");
  try {
    if (!(await lstat(file)).isFile()) return false;
    const handle = await open(file, "r");
    try {
      const header = Buffer.alloc(64);
      const { bytesRead } = await handle.read(header);
      if (bytesRead !== header.length || header.readUInt16LE() !== 0x5a4d)
        return false;
      const signature = Buffer.alloc(4);
      await handle.read(signature, 0, 4, header.readUInt32LE(60));
      return signature.readUInt32LE() === 0x4550;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

const quote = (s) => "'" + s.replaceAll("'", "''") + "'";
// The same ownership checks apply to upgrades and uninstall. Do not enumerate
// the Start menu or touch a shortcut belonging to another state directory.
async function manageShortcuts(mode, root, dir, options) {
  if (process.platform !== "win32") return;
  const runtime = options.runtime || process.execPath;
  const programs = options.programsDir
    ? quote(options.programsDir)
    : "([Environment]::GetFolderPath('Programs'))";
  const login = options.loginOnly === true;
  const entries = login
    ? [
        {
          name: "RemoteVibe",
          action: "panel",
          target: join(root, "build", "RemoteVibe.exe"),
          args: '--login --state "' + dir + '" --node "' + runtime + '"',
        },
      ]
    : [
        ...["start", "pair"].map((action) => ({
          name: action === "start" ? "Codex Phone" : "Codex Phone Pair",
          action,
          target: join(process.env.SystemRoot, "System32", "wscript.exe"),
          args: `"${join(root, "scripts", "launch.vbs")}" "${root}" "${dir}" ${action} "${runtime}"`,
        })),
        {
          name: "远程vibe",
          action: "panel",
          target: join(root, "build", "RemoteVibe.exe"),
          args: `--state "${dir}" --node "${runtime}"`,
        },
      ];
  const encoded = Buffer.from(JSON.stringify(entries)).toString("base64");
  await powershell(String.raw`
    $ErrorActionPreference='Stop'
    $mode=${quote(mode)}
    $folder=${login ? (options.programsDir ? quote(join(options.programsDir, "Startup")) : "([Environment]::GetFolderPath('Startup'))") : "Join-Path " + programs + " 'codex-phone'"}
    $backup=${quote(join(root, "build", "menu-rollback"))}
    $entries=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')))
    $state=[regex]::Escape(${quote(dir)})
    $description='codex-phone managed companion'
    Add-Type -LiteralPath ${quote(join(import.meta.dirname, "../windows/Shortcut.cs"))}
    if ($mode -in @('create','activate')) {[IO.Directory]::CreateDirectory($folder)|Out-Null}
    if (!(Test-Path -LiteralPath $folder)) {return}
    if ((Get-Item -LiteralPath $folder -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      if ($mode -in @('remove','restore')) {return}
      throw 'UNSAFE_SHORTCUT_DIRECTORY'
    }
    $changes=foreach($entry in $entries) {
      $file=Join-Path $folder ($entry.name+'.lnk')
      $exists=Test-Path -LiteralPath $file
      if (!$exists -and $mode -in @('remove','restore')) {continue}
      if ($exists -and ((Get-Item -LiteralPath $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        if ($mode -in @('remove','restore')) {continue}
        throw 'UNSAFE_SHORTCUT_PATH'
      }
      $link=[RemoteVibe.Shortcut]::new($file)
      if ($exists) {
        $owned=$link.Description -eq $description
        if ($entry.action -eq 'panel') {
          $owned=$owned -and [IO.Path]::GetFileName($link.TargetPath) -eq 'RemoteVibe.exe' -and $link.Arguments -match ('^${login ? "--login " : ""}--state "'+$state+'" --node "[^"]+"$')
        } else {
          $owned=$owned -and [IO.Path]::GetFileName($link.TargetPath) -eq 'wscript.exe' -and $link.Arguments -match ('^"[^"]+\\scripts\\launch\.vbs" "[^"]+" "'+$state+'" '+$entry.action+' "[^"]+"$')
        }
        if (!$owned) {
          if ($mode -in @('remove','restore')) {continue}
          throw 'SHORTCUT_OWNERSHIP_CONFLICT'
        }
      }
      [pscustomobject]@{Path=$file;Existed=$exists;Link=$link;Entry=$entry;Backup=(Join-Path $backup ($entry.name+'.bak'))}
    }
    if ($mode -eq 'activate') {
      [IO.Directory]::CreateDirectory($backup)|Out-Null
      foreach($item in $changes) {
        if ($item.Existed) {[IO.File]::Copy($item.Path,$item.Backup)}
        else {[IO.File]::WriteAllBytes($item.Backup,[byte[]]@())}
      }
    }
    foreach($item in $changes) {
      $entry=$item.Entry
      $link=$item.Link
      if ($mode -eq 'remove') {Remove-Item -LiteralPath $item.Path;continue}
      if ($mode -eq 'restore') {
        if ($link.Arguments -ne $entry.args -or !(Test-Path -LiteralPath $item.Backup)) {continue}
        if ($entry.action -eq 'panel' -and $link.TargetPath -ne $entry.target) {continue}
        if ((Get-Item -LiteralPath $item.Backup).Length -gt 0) {[IO.File]::Copy($item.Backup,$item.Path,$true)}
        else {Remove-Item -LiteralPath $item.Path}
        continue
      }
      $link.TargetPath=$entry.target
      $link.Arguments=$entry.args
      $link.WorkingDirectory=${quote(root)}
      $link.Description=$description
      $link.Save()
    }
  `);
}
export async function createShortcuts(root, dir, options = {}) {
  if (process.platform !== "win32") return;
  const active = await readActiveInstallation(dir, {
    fallbackRoot: root,
    activationToken: options.activationToken,
  });
  root = active.root;
  if (!(await panelAvailable(root))) {
    await exec(process.execPath, [join(root, "scripts", "build-panel.mjs")], {
      cwd: root,
      windowsHide: true,
      timeout: 90000,
    });
    if (!(await panelAvailable(root)))
      throw new PhoneError("panel_build_failed");
  }
  await manageShortcuts(
    options.activationToken ? "activate" : "create",
    root,
    dir,
    options,
  );
  if ((await readJSON(join(dir, "panel.json"), {})).login)
    await manageShortcuts(
      options.activationToken ? "activate" : "create",
      root,
      dir,
      { ...options, loginOnly: true },
    );
}
export async function restoreShortcuts(root, dir, options = {}) {
  await manageShortcuts("restore", root, dir, options);
  if ((await readJSON(join(dir, "panel.json"), {})).login)
    await manageShortcuts("restore", root, dir, {
      ...options,
      loginOnly: true,
    });
}
export async function removeShortcuts(root, dir, options = {}) {
  await manageShortcuts("remove", root, dir, options);
  if ((await readJSON(join(dir, "panel.json"), {})).login)
    await manageShortcuts("remove", root, dir, { ...options, loginOnly: true });
}
export async function setLoginStartup(root, dir, login, options = {}) {
  if (process.platform !== "win32" || typeof login !== "boolean")
    throw new PhoneError("invalid_action");
  const active = await readActiveInstallation(dir, { fallbackRoot: root });
  if (!active.managed) throw new PhoneError("installation_invalid");
  await manageShortcuts(login ? "create" : "remove", active.root, dir, {
    ...options,
    loginOnly: true,
  });
  await saveJSON(join(dir, "panel.json"), { login });
}

export async function assertPanelClosed(dir, deviceId, options = {}) {
  if (process.platform !== "win32") return;
  const output = await (options.run || powershell)(
    "ConvertTo-Json -Compress -InputObject @(Get-Process -Name RemoteVibe -ErrorAction SilentlyContinue | ForEach-Object { if ($_.Path) { $_.Path } })",
  );
  for (const file of JSON.parse(output)) {
    const id = basename(dirname(dirname(file)));
    const root = join(dir, "install", "generations", id);
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id) ||
      pathKey(file) !== pathKey(join(root, "build", "RemoteVibe.exe"))
    )
      continue;
    const marker = await readJSON(
      join(root, ".codex-phone-generation.json"),
      null,
    );
    if (
      marker?.application === "codex-phone" &&
      marker.schema === 1 &&
      marker.deviceId === deviceId &&
      marker.generationId === id
    )
      throw new PhoneError(
        "panel_still_running",
        "请先在托盘选择“退出面板”，然后重新卸载。",
        ["Exit RemoteVibe from its tray menu and repeat uninstall."],
      );
  }
}
