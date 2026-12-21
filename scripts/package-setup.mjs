import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  rm,
  readdir,
  readFile,
  writeFile,
  copyFile,
  stat,
} from "node:fs/promises";
import { join, resolve, dirname, relative, sep, posix } from "node:path";
import { root, lock, downloadVerified } from "./prepare-upstream.mjs";

if (process.platform !== "win32" || process.arch !== "x64")
  throw Error("WINDOWS_X64_REQUIRED");
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const run = (command, args, cwd = root) =>
  execFileSync(command, args, { cwd, windowsHide: true, stdio: "inherit" });
const runtimeZip = "node-v" + lock.node.version + "-win-x64";
const archive = await downloadVerified(
  lock.node["windows-x64"],
  join(root, ".cache", runtimeZip + ".zip"),
);
const build = join(root, "build"),
  payload = join(build, "setup-files"),
  clean = join(build, "setup-dependencies");
const release = join(root, "release"),
  output = join(release, "RemoteVibe-v" + pkg.version + "-Setup.exe");
for (const dir of [payload, clean]) {
  if (dirname(dir) !== build) throw Error("UNSAFE_BUILD_PATH");
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
}
await mkdir(release, { recursive: true });
await mkdir(join(payload, "runtime"));
run(
  "tar",
  [
    "-xf",
    archive,
    "--strip-components",
    "1",
    runtimeZip + "/node.exe",
    runtimeZip + "/LICENSE",
  ],
  join(payload, "runtime"),
);
const copy = async (from, name) => {
  const target = resolve(payload, name);
  if (!target.startsWith(payload + sep)) throw Error("UNSAFE_PACKAGE_PATH");
  await mkdir(dirname(target), { recursive: true });
  await copyFile(from, target);
};
async function files(base, folder = "", dependencies = false) {
  const list = [];
  for (const entry of await readdir(join(base, folder), {
    withFileTypes: true,
  })) {
    if (
      dependencies &&
      (entry.name === "node_modules" || entry.name.endsWith(".map"))
    )
      continue;
    const name = posix.join(folder, entry.name);
    if (entry.isDirectory())
      list.push(...(await files(base, name, dependencies)));
    else if (entry.isFile()) list.push(name);
    else throw Error("UNEXPECTED_PACKAGE_LINK: " + name);
  }
  return list;
}
const manifest = JSON.parse(
  await readFile(join(root, "public-files.json"), "utf8"),
);
const scripts = [
  "setup-runtime",
  "install-pointer",
  "install-transaction",
  "launcher",
  "panel-adapter",
  "prepare-upstream",
  "uninstall-cleanup",
  "watch-service",
  "manage",
];
for (const name of [
  ...manifest.files.filter(
    (n) =>
      (n.startsWith("src/") && n.endsWith(".mjs")) || n.startsWith("licenses/"),
  ),
  ...scripts.map((s) => "scripts/" + s + ".mjs"),
  "src/renderer-bootstrap.ts",
  "windows/Shortcut.cs",
  "scripts/launch.vbs",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "package.json",
  "upstream.lock.json",
  "build/RemoteVibe.exe",
  "dist/cli.mjs",
  "dist/upstream/dist-cli/server.mjs",
  ...(await files(root, "dist/upstream/dist")),
])
  await copy(join(root, name), name);
const tunnel = await downloadVerified(
  lock.cloudflared["windows-x64"],
  join(root, ".cache", "cloudflared.exe"),
);
await copy(tunnel, "runtime/cloudflared.exe");

// Never package the maintainer's working node_modules tree. Use a fresh,
// lock-verified install without lifecycle scripts, then select the transitive
// runtime packages for this OS, including Wrangler for the setup assistant.
for (const name of ["package-lock.json", "package.json"])
  await copyFile(join(root, name), join(clean, name));
const npm =
  process.env.npm_execpath ||
  join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
run(
  process.execPath,
  [
    npm,
    "ci",
    "--include=dev",
    "--ignore-scripts",
    "--prefer-offline",
    "--no-audit",
    "--no-fund",
  ],
  clean,
);
const { packages } = JSON.parse(
  await readFile(join(root, "package-lock.json"), "utf8"),
);
const included = new Set();
async function add(parent, name, optional = false) {
  let prefix = parent;
  for (;;) {
    const key = posix.join(prefix, "node_modules", name);
    if (included.has(key)) return;
    if (
      packages[key] &&
      (await stat(join(clean, key)).catch(() => null))?.isDirectory()
    ) {
      included.add(key);
      for (const file of await files(clean, key, true))
        await copy(join(clean, file), file);
      const {
        dependencies = {},
        optionalDependencies = {},
        peerDependencies = {},
        peerDependenciesMeta = {},
      } = packages[key];
      for (const child of Object.keys({
        ...dependencies,
        ...optionalDependencies,
        ...peerDependencies,
      })) {
        await add(
          key,
          child,
          !!optionalDependencies[child] ||
            !!peerDependenciesMeta[child]?.optional,
        );
      }
      return;
    }
    if (!prefix) break;
    prefix = prefix.split("/node_modules/").slice(0, -1).join("/node_modules/");
  }
  if (!optional) throw Error("MISSING_DEPENDENCY: " + parent + " → " + name);
}
for (const name of [
  "commander",
  "express",
  "https-proxy-agent",
  "qrcode-generator",
  "ws",
  "wrangler",
])
  await add("", name);
const inventory = {};
for (const name of await files(payload)) {
  if (
    /(?:^|\/)(?:\.env|\.npmrc|\.dev\.vars|\.wrangler|\.git)(?:$|\/)|\.(?:log|p12|jks|pass|apk|pem)$/i.test(
      name,
    )
  )
    throw Error("UNEXPECTED_RUNTIME_FILE: " + name);
  inventory[name] = createHash("sha256")
    .update(await readFile(join(payload, name)))
    .digest("hex");
}
await writeFile(join(payload, "runtime-files.json"), JSON.stringify(inventory));
const zip = join(build, "setup-payload.zip");
run("tar", ["-a", "-cf", zip, "-C", payload, "."]);
const compiler = join(
  process.env.SystemRoot,
  "Microsoft.NET/Framework64/v4.0.30319/csc.exe",
);
run(compiler, [
  "/nologo",
  "/optimize+",
  "/utf8output",
  "/codepage:65001",
  "/warnaserror+",
  "/platform:x64",
  "/target:winexe",
  "/r:System.Drawing.dll",
  "/r:System.Windows.Forms.dll",
  "/r:System.Web.Extensions.dll",
  "/r:System.IO.Compression.dll",
  "/r:System.IO.Compression.FileSystem.dll",
  "/win32icon:build\\Vibe.ico",
  "/win32manifest:windows\\Setup.manifest",
  "/resource:build\\setup-payload.zip,payload.zip",
  "/out:" + output,
  "windows\\Setup.cs",
  "build\\Version.cs",
]);
console.log("Checking installer with no global Node, npm or Git on PATH…");
const result = execFileSync(output, ["--self-test"], {
  windowsHide: true,
  encoding: "utf8",
  timeout: 240000,
  stdio: ["ignore", "pipe", "inherit"],
});
console.log(
  result.trim(),
  included.size,
  "packages,",
  (await stat(output)).size,
  "bytes.",
);
console.log("Installer:", relative(root, output));
