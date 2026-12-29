import {
  mkdir,
  readdir,
  readFile,
  writeFile,
  copyFile,
  rm,
} from "node:fs/promises";
import { join, resolve, sep, delimiter, basename } from "node:path";
import { lock, downloadVerified } from "./prepare-upstream.mjs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const { version } = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
);
const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const sdk =
  option("--sdk") || process.env.ANDROID_SDK_ROOT || process.env.ANDROID_HOME;
const jdk = option("--jdk") || process.env.JAVA_HOME;
const tools = option("--tools") || (sdk && join(sdk, "build-tools", "35.0.0"));
const platform =
  option("--platform") ||
  (sdk && join(sdk, "platforms", "android-35", "android.jar"));
if (!jdk || !tools || !platform)
  throw Error(
    "Set JAVA_HOME and ANDROID_SDK_ROOT (platform 35, build-tools 35.0.0), or pass --jdk --tools --platform.",
  );
const debug = args.includes("--debug");
const destination = join(root, "build/android" + (debug ? "-dev" : ""));
if (!destination.startsWith(root + sep)) throw Error("UNSAFE_BUILD_PATH");
await mkdir(destination, { recursive: true });
for (const name of ["gen", "classes", "dex"]) {
  const path = join(destination, name);
  await rm(path, { recursive: true, force: true });
  await mkdir(path);
}
const exe = (name) => (process.platform === "win32" ? name + ".exe" : name);
const java = join(jdk, "bin", exe("java"));
const run = (p, values) =>
  execFileSync(p, values, {
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, JAVA_HOME: jdk },
  });
async function dependency(asset, filename = basename(asset.url)) {
  const cache = join(root, ".cache", filename);
  try {
    return await downloadVerified(asset, cache);
  } catch (error) {
    // Shared CI addresses can hit Maven Central rate limits. Only retry HTTP
    // failures, and verify the mirror against the very same digest.
    if (error.code !== 22 || !asset.mirror) throw error;
    return downloadVerified({ ...asset, url: asset.mirror }, cache);
  }
}
const libraries = await Promise.all([
  dependency(lock.android.zxing, "zxing-core-3.5.4.jar"),
  dependency(lock.android.websocket),
  dependency(lock.android.slf4j),
]);
const assets = join(destination, "assets");
await mkdir(assets, { recursive: true });
await copyFile(
  join(root, "licenses/Apache-2.0.txt"),
  join(assets, "ZXing-Apache-2.0.txt"),
);
for (const name of ["Java-WebSocket-MIT.txt", "SLF4J-MIT.txt"])
  await copyFile(join(root, "licenses", name), join(assets, name));
// The APK also runs against gateways predating the activity view. Keep the
// mobile and activity initializers independent, in the same order as on web.
await Promise.all(
  ["css", "js"].map(async (ext) => {
    const parts = await Promise.all(
      ["mobile", "activity", "inbox", "live"].map((name) =>
        readFile(join(root, `src/${name}.${ext}`), "utf8"),
      ),
    );
    if (ext === "js") {
      // An already-paired gateway may supply Activity CSS but no model picker.
      const css = await readFile(join(root, "src/model-picker.css"), "utf8");
      parts.push(`if (!window.codexPhoneModels && !document.getElementById("cp-model-style")) {
        const style=document.createElement("style");
        style.id="cp-model-style"; style.textContent=${JSON.stringify(css)};
        document.head.append(style);
      }`);
      parts.push(await readFile(join(root, "src/model-picker.js"), "utf8"));
      for (const name of ["pictures.js", "reminder.js"])
        parts.push(await readFile(join(root, "android", name), "utf8"));
    }
    await writeFile(
      join(assets, "mobile." + ext),
      parts.join(ext === "js" ? "\n;\n" : "\n"),
      "utf8",
    );
  }),
);
const sources = [];
for (const path of await files(join(root, "android/src"), ".java")) {
  let code = await readFile(path, "utf8");
  if (debug)
    code = code.replaceAll(
      "io.github.suns1eep1ng.codexphone",
      "io.github.suns1eep1ng.codexphone.dev",
    );
  const source = join(destination, basename(path));
  await writeFile(source, code);
  sources.push(source);
}
let manifest = await readFile(
  join(root, "android/AndroidManifest.xml"),
  "utf8",
);
if (debug) {
  manifest = manifest
    .replaceAll(
      "io.github.suns1eep1ng.codexphone",
      "io.github.suns1eep1ng.codexphone.dev",
    )
    .replaceAll("codexphone-public", "codexphone-public-dev")
    .replace('android:label="远程vibe"', 'android:label="远程vibe Dev"');
}
await writeFile(join(destination, "AndroidManifest.xml"), manifest);
const resources = join(destination, "resources.zip"),
  unsigned = join(destination, "unsigned.apk");
run(join(tools, exe("aapt2")), [
  "compile",
  "--dir",
  join(root, "android/res"),
  "-o",
  resources,
]);
run(join(tools, exe("aapt2")), [
  "link",
  "-o",
  unsigned,
  "-I",
  platform,
  "--manifest",
  join(destination, "AndroidManifest.xml"),
  "-R",
  resources,
  "--java",
  join(destination, "gen"),
  "--auto-add-overlay",
  "-A",
  assets,
]);
async function files(dir, ext) {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) result.push(...(await files(path, ext)));
    else if (path.endsWith(ext)) result.push(path);
  }
  return result;
}
run(join(jdk, "bin", exe("javac")), [
  "-encoding",
  "UTF-8",
  "-source",
  "8",
  "-target",
  "8",
  "-classpath",
  [platform, ...libraries].join(delimiter),
  "-d",
  join(destination, "classes"),
  ...sources,
  ...(await files(join(destination, "gen"), ".java")),
]);
// Exercise the same link parser and scanner code on the host JVM. The test
// output is deliberately separate from the classes passed to D8.
if (!debug) {
  const testClasses = join(destination, "host-tests");
  await mkdir(testClasses, { recursive: true });
  const classpath = [
    testClasses,
    join(destination, "classes"),
    ...libraries,
  ].join(delimiter);
  run(join(jdk, "bin", exe("javac")), [
    "-encoding",
    "UTF-8",
    "-cp",
    classpath,
    "-d",
    testClasses,
    join(root, "tests/PairLinkTest.java"),
    join(root, "tests/ImageStoreTest.java"),
    join(root, "tests/ReminderStateTest.java"),
  ]);
  run(java, [
    "-cp",
    classpath,
    "io.github.suns1eep1ng.codexphone.PairLinkTest",
    ...(args.includes("--panel-qr")
      ? [join(root, "build/panel-pair.png"), "panel"]
      : []),
  ]);
  run(java, [
    "-cp",
    classpath,
    "io.github.suns1eep1ng.codexphone.ImageStoreTest",
  ]);
  run(java, [
    "-cp",
    classpath,
    "io.github.suns1eep1ng.codexphone.ReminderStateTest",
  ]);
}
run(java, [
  "-cp",
  join(tools, "lib/d8.jar"),
  "com.android.tools.r8.D8",
  "--lib",
  platform,
  "--min-api",
  "26",
  "--output",
  join(destination, "dex"),
  ...libraries,
  ...(await files(join(destination, "classes"), ".class")),
]);
run(join(jdk, "bin", exe("jar")), [
  "uf",
  unsigned,
  "-C",
  join(destination, "dex"),
  "classes.dex",
]);
await mkdir(join(root, "release"), { recursive: true });
const out = join(
  root,
  "release",
  `codex-phone-v${version}${debug ? "-dev" : ""}-unsigned.apk`,
);
run(join(tools, exe("zipalign")), ["-p", "-f", "4", unsigned, out]);
console.log("Unsigned APK: " + out);
