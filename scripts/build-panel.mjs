// Windows 11 ships the .NET Framework compiler, WPF and WinForms.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") throw Error("PANEL_REQUIRES_WINDOWS");
const root = fileURLToPath(new URL("../", import.meta.url));
const framework = join(
  process.env.SystemRoot,
  "Microsoft.NET/Framework64/v4.0.30319",
);
const compile = (...args) =>
  execFileSync(
    join(framework, "csc.exe"),
    [
      "/nologo",
      "/optimize+",
      "/utf8output",
      "/codepage:65001",
      "/warnaserror+",
      ...args.map((arg) => arg.replaceAll(/(?<=.)\//g, "\\")),
    ],
    { cwd: root, windowsHide: true, stdio: "inherit" },
  );
const build = join(root, "build");
await mkdir(build, { recursive: true });
const { version } = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
);
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("INVALID_PANEL_VERSION");
await writeFile(
  join(build, "Version.cs"),
  `[assembly:System.Reflection.AssemblyVersion("${version}.0")]\n`,
);
compile("/r:System.Drawing.dll", "/out:build/Brand.exe", "windows/Brand.cs");
execFileSync(join(build, "Brand.exe"), ["build/Vibe.ico"], {
  cwd: root,
  windowsHide: true,
});
const refs = [
  "/lib:" + join(framework, "WPF"),
  "/r:PresentationFramework.dll",
  "/r:WindowsBase.dll",
  "/r:PresentationCore.dll",
  "/r:System.Xaml.dll",
  "/r:System.Windows.Forms.dll",
  "/r:System.Drawing.dll",
  "/r:System.Web.Extensions.dll",
];
compile(
  ...refs,
  "/target:winexe",
  "/platform:x64",
  "/win32icon:build/Vibe.ico",
  "/resource:windows/Main.xaml,Main.xaml",
  "/resource:build/Vibe.ico,Vibe.ico",
  "/out:build/RemoteVibe.exe",
  "build/Version.cs",
  "windows/Adapter.cs",
  "windows/Panel.cs",
  "windows/Settings.cs",
);
if (process.argv.includes("--test")) {
  const qr = (await import("qrcode-generator")).default(0, "M");
  const link = "https://studio.example.test/pair#01234567.synthetic-pc";
  qr.addData(link, "Byte");
  qr.make();
  const indexes = Array.from({ length: qr.getModuleCount() }, (_, i) => i);
  await writeFile(
    join(build, "fixture.json"),
    JSON.stringify({
      link,
      code: "01234567",
      qr: indexes.map((y) =>
        indexes.map((x) => (qr.isDark(y, x) ? "1" : "0")).join(""),
      ),
    }),
  );
  compile(
    ...refs,
    "/platform:x64",
    "/r:build/RemoteVibe.exe",
    "/out:build/PanelTests.exe",
    "tests/PanelTests.cs",
  );
  execFileSync(join(build, "PanelTests.exe"), [], {
    cwd: root,
    windowsHide: true,
    stdio: "inherit",
  });
}
console.log("Built build/RemoteVibe.exe");
