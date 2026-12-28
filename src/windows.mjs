import { execFile } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { lstat, open } from "node:fs/promises";
import { promisify } from "node:util";
import net from "node:net";
import { pathKey, PhoneError, readJSON, saveJSON } from "./state.mjs";
import { readActiveInstallation } from "../scripts/install-pointer.mjs";
const exec = promisify(execFile);
export async function powershell(script, args = [], { signal } = {}) {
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
    { windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024, signal },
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
// Activate the registered Start menu application. The execution alias can have
// the right package identity but select an entirely different Electron profile.
const appId = "OpenAI.Codex_2p2nqsd0c76g0!App";
const registration = String.raw`
  $ErrorActionPreference='Stop'
  $id='${appId}'
  $pkg=Get-AppxPackage -Name OpenAI.Codex |
    Where-Object PackageFamilyName -eq ($id.Split('!')[0]) |
    Sort-Object Version -Descending | Select-Object -First 1
  if (!$pkg) {return}
  $app=(Get-AppxPackageManifest -Package $pkg.PackageFullName).Package.Applications.Application |
    Where-Object { ($pkg.PackageFamilyName+'!'+$_.Id) -eq $id -and ($_.Executable -replace '\\','/') -eq 'app/ChatGPT.exe' }
  if (!$app) {return}
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace RemoteVibe {
  [ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")]
  public class ActivationManager {}
  [ComImport, Guid("2E941141-7F97-4756-BA1D-9DECDE894A3D"),
   InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IApplicationActivationManager {
    [PreserveSig] int ActivateApplication(
      [MarshalAs(UnmanagedType.LPWStr)] string appUserModelId,
      [MarshalAs(UnmanagedType.LPWStr)] string arguments,
      uint options, out uint processId);
  }
  public class Desktop {
    readonly IApplicationActivationManager manager =
      (IApplicationActivationManager)new ActivationManager();
    public uint Activate(string id, string args) {
      uint pid;
      const uint NoErrorUI = 2;
      Marshal.ThrowExceptionForHR(manager.ActivateApplication(id, args, NoErrorUI, out pid));
      return pid;
    }
  }
}
'@
  $manager=[RemoteVibe.Desktop]::new()
`;

export async function activateDesktop(port, signal, run = powershell) {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new PhoneError("desktop_activation_failed");
  const output = await run(
    registration +
      `
      if (Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*\\WindowsApps\\OpenAI.Codex_*\\app\\ChatGPT.exe' }) { 'busy'; return }
      $manager.Activate($id, '--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1')
    `,
    [],
    { signal },
  );
  if (!output) throw new PhoneError("desktop_activation_unavailable");
  if (output === "busy") throw new PhoneError("desktop_starting");
  const pid = Number(output);
  if (!Number.isSafeInteger(pid) || pid < 1)
    throw new PhoneError("desktop_activation_failed");
  return pid;
}

function aliasProfile(commandLine) {
  return /^\s*"?(?:[^"]*[\\/])?chatgpt-desktop\.exe"?(?:\s|$)/i.test(
    commandLine || "",
  );
}
export async function portOwner(port) {
  if (!port) return null;
  return JSON.parse(
    await powershell(String.raw`
      $items=@(Get-NetTCPConnection -State Listen -LocalPort ${Number(port)} -ErrorAction SilentlyContinue | ForEach-Object {
        $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$_.OwningProcess)
        $other=$false
        if ($p.Name -eq 'ChatGPT.exe') {
          $children=Get-CimInstance Win32_Process -Filter ("Name='ChatGPT.exe' AND ParentProcessId="+$p.ProcessId)
          $other=[bool]($children.CommandLine -match '--user-data-dir[= ].*?\\Codex\\web\\chatgpt-desktop(?=["\s]|$)')
        }
        @{pid=$p.ProcessId;path=$p.ExecutablePath;address=$_.LocalAddress;otherProfile=$other;commandLine=if ($p.Name -eq 'ChatGPT.exe') {$p.CommandLine}}
      })
      ConvertTo-Json -InputObject $items -Compress
    `),
  );
}
export async function verifyDesktopPort(port, lookup = portOwner) {
  const owners = await lookup(port);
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
  if (owner.otherProfile || aliasProfile(owner.commandLine))
    throw new PhoneError("desktop_profile_mismatch");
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
    activate = activateDesktop,
  } = {},
) {
  signal?.throwIfAborted();
  await checkCancelled();
  const data = await inspect();
  signal?.throwIfAborted();
  await checkCancelled();
  let wrongProfile = false;
  for (const p of data.running) {
    // Chromium children inherit the port but do not own the listener.
    if (/(?:^|\s)--type[= ]/i.test(p.commandLine || "")) continue;
    if (aliasProfile(p.commandLine)) {
      wrongProfile = true;
      continue;
    }
    const match = /--remote-debugging-port[= ](\d+)/.exec(p.commandLine || "");
    if (match) {
      const port = Number(match[1]);
      const owner = await verify(port);
      if (owner?.pid && owner.pid !== p.pid)
        throw new PhoneError("desktop_port_owner_invalid");
      signal?.throwIfAborted();
      config.ports.desktop = port;
      return { ok: true, reused: true, port, path: p.path };
    }
  }
  if (wrongProfile)
    return {
      ok: false,
      code: "desktop_profile_mismatch",
      next: [
        "Close only the empty window opened via the app execution alias. Keep your normal profile signed in.",
      ],
    };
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
    const pid = await activate(port, signal);
    config.ports.desktop = port;
    return { ok: true, launched: true, port, path, pid };
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === "desktop_starting")
      return { ok: false, code: "desktop_starting" };
    return {
      ok: false,
      code:
        error.code === "desktop_activation_unavailable"
          ? error.code
          : "desktop_activation_failed",
      next: [
        "Check the official ChatGPT entry in the Windows Start menu. Do not launch the internal executable or its execution alias.",
      ],
    };
  }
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
