// One UTF-8 JSON record per invocation. Polling must never invoke CLI setup,
// open a browser, change phone authorizations, or create private state.
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { requestControl } from "../src/control-auth.mjs";
import {
  assertPrivateStateDirectory,
  httpsOrigin,
  PhoneError,
  readJSON,
  stateRoot,
} from "../src/state.mjs";
import { readActiveInstallation } from "./install-pointer.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const messages = new Map(
  Object.entries({
    invalid_action: "请选择受支持的面板操作。",
    setup_required: "请先运行 Install.ps1 完成安装，再配置 HTTPS 中继。",
    configuration_invalid: "无法验证本机配置，请检查安装目录和设备身份。",
    installation_invalid: "安装版本尚未就绪，请重新运行安装或更新脚本。",
    service_not_running: "服务已停止。启动后即可连接这台电脑。",
    service_start_failed: "启动未完成，请检查本机服务日志后重试。",
    service_stop_failed: "停止未完成，请刷新状态后重试。",
    control_identity_mismatch: "本机管理端口身份校验失败。请检查端口归属。",
    control_timeout: "响应超时，请刷新状态后重试。",
    control_failed: "无法读取本机服务状态，请稍后重试。",
    desktop_normal_exit_required:
      "请正常退出 Codex 和托盘图标，服务会自动重新打开它。",
    desktop_not_installed: "请先安装并登录官方 Codex 桌面应用。",
    desktop_port_owner_invalid: "Codex 本机端口归属异常，请先检查桌面应用。",
    desktop_starting: "正在等待 Codex 桌面应用就绪。",
    desktop_unavailable: "暂时无法读取 Codex 会话，请检查桌面应用和登录状态。",
    relay_not_configured: "请先部署 Cloudflare 中继或设置自有 HTTPS 入口。",
    relay_unavailable: "无法通过中继连接这台电脑，请检查网络和中继配置。",
    authentication_boundary_failed:
      "中继身份或访问控制检查失败，请检查入口转发配置。",
    pairing_failed: "生成配对码失败，请检查连接后重新生成。",
    pairing_ready: "请在手机上扫码，核对入口后确认连接。",
    running: "服务正在运行。",
    stopped: "服务已停止，手机授权已保留。",
    ready: "已验证 Codex 会话访问和中继连接。",
  }),
);
const label = (text) =>
  typeof text === "string"
    ? text.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 120)
    : "";
const state = {
  running: false,
  native: "unknown",
  relay: "unknown",
  phoneCount: 0,
  phoneName: "",
  phoneUpdatedAt: 0,
  deviceName: "",
  endpoint: "",
  canStop: false,
};
const report = (code, ok = false) => ({
  ...state,
  ok,
  code,
  message: messages.get(code),
});
const quick = { timeout: 2500 };

function summarizePhones(phones) {
  const now = Date.now();
  const active = phones.filter((p) => !p.revokedAt && p.expiresAt > now);
  state.phoneCount = active.length;
  const latest = active.sort((a, b) => b.createdAt - a.createdAt)[0];
  state.phoneName = label(latest?.name);
  state.phoneUpdatedAt = Number(latest?.createdAt) || 0;
}

// Only explicit lifecycle actions run the already verified active generation's CLI.
// Never return stderr, arbitrary exception text, or the CLI's original payload.
async function lifecycle(activeRoot, dir, action) {
  const args = [
    join(activeRoot, "dist/cli.mjs"),
    "--state",
    dir,
    action,
    "--json",
  ];
  if (action === "start") args.push("--supervise");
  try {
    const { stdout } = await promisify(execFile)(process.execPath, args, {
      windowsHide: true,
      timeout: 40000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, CODEX_PHONE_STATE: dir },
    });
    if (JSON.parse(stdout).ok !== true) throw new Error();
  } catch (e) {
    if (e.killed) throw new PhoneError("control_timeout");
    throw new PhoneError(
      action === "start" ? "service_start_failed" : "service_stop_failed",
    );
  }
}

async function pair(config, activeRoot) {
  if (!state.endpoint) return report("relay_not_configured");
  // The bootstrap checkout may have no node_modules. Resolve QR dependencies
  // before issuing a code so missing files never invalidate a working code.
  let pairingLink, qr;
  try {
    ({ pairingLink } = await import(
      pathToFileURL(join(activeRoot, "src/pairing.mjs"))
    ));
    qr = createRequire(join(activeRoot, "package.json"))("qrcode-generator");
    if (typeof pairingLink !== "function" || typeof qr !== "function")
      throw new Error();
  } catch {
    return report("installation_invalid");
  }
  const data = await requestControl(config, "pair", {}, { timeout: 10000 });
  if (
    data.endpoint !== state.endpoint ||
    !Number.isSafeInteger(data.expiresAt) ||
    data.expiresAt <= Date.now()
  )
    return report("pairing_failed");
  const link = pairingLink(data),
    matrix = qr(0, "M");
  matrix.addData(link, "Byte");
  matrix.make();
  const size = matrix.getModuleCount();
  const rows = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) =>
      matrix.isDark(y, x) ? "1" : "0",
    ).join(""),
  );
  return {
    ...report("pairing_ready", true),
    pairing: { code: data.code, expiresAt: data.expiresAt, link, qr: rows },
  };
}

async function panel([action, flag, path, ...extra]) {
  if (
    !["status", "doctor", "start", "stop", "pair"].includes(action) ||
    (flag !== undefined &&
      (flag !== "--state" || !path || path.startsWith("--"))) ||
    extra.length
  )
    return report("invalid_action");
  const dir = await assertPrivateStateDirectory(path || stateRoot(), {
    checkoutRoots: [root],
  });
  const load = () => readJSON(join(dir, "config.json"), null);
  let config = await load();
  if (!config) return report("setup_required");
  if (
    config.application !== "codex-phone" ||
    config.schema !== 1 ||
    typeof config.deviceId !== "string" ||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(config.deviceId) ||
    typeof config.adminSecret !== "string" ||
    !config.adminSecret ||
    !Number.isInteger(config.ports?.control) ||
    config.ports.control < 0 ||
    config.ports.control > 65535
  )
    return report("configuration_invalid");
  state.deviceName = label(config.deviceName) || hostname();
  if (config.relay?.endpoint)
    state.endpoint = httpsOrigin(config.relay.endpoint);
  const active = await readActiveInstallation(dir, { fallbackRoot: root });
  if (action === "start" || action === "stop") {
    if (action === "start" && !state.endpoint)
      return report("relay_not_configured");
    await lifecycle(active.root, dir, action);
    const latest = await load();
    if (
      latest?.deviceId !== config.deviceId ||
      latest.adminSecret !== config.adminSecret
    )
      return report("configuration_invalid");
    config = latest; // The service may have moved to a different loopback port.
  }
  let status, phones;
  try {
    [status, phones] = await Promise.all([
      requestControl(config, "status", undefined, quick),
      requestControl(config, "phones", undefined, quick),
    ]);
  } catch (e) {
    if (e.code !== "service_not_running" && e.cause?.code !== "ECONNREFUSED")
      throw e;
    // Stopping the companion does not revoke any phone credentials.
    const local = await readJSON(join(dir, "phones.json"), null);
    if (Array.isArray(local?.phones)) summarizePhones(local.phones);
    if (action === "stop") return report("stopped", true);
    return report(
      state.endpoint ? "service_not_running" : "relay_not_configured",
    );
  }
  if (status.ok !== true) return report("control_failed");
  state.running = state.canStop = true;
  state.native = status.connection?.nativeReady === true ? "ready" : "down";
  if (action === "stop") return report("service_stop_failed");
  if (status.relay?.endpoint !== config.relay?.endpoint)
    return report("configuration_invalid");
  const desktopCode =
    messages.has(status.desktop?.code) &&
    status.desktop.code.startsWith("desktop_")
      ? status.desktop.code
      : "desktop_unavailable";
  summarizePhones(phones.phones);
  if (action === "pair") return pair(config, active.root);
  if (action !== "doctor") {
    if (!state.endpoint) return report("relay_not_configured");
    return report(state.native === "ready" ? "running" : desktopCode, true);
  }
  const { desktop, relay } = await requestControl(config, "doctor", undefined, {
    timeout: 45000,
  });
  state.native =
    desktop?.ok === true &&
    desktop.nativeThreadList === true &&
    desktop.agentConnected !== false
      ? "ready"
      : "down";
  state.relay =
    relay?.ok === true &&
    relay.identity === true &&
    relay.unauthenticatedHTTPRejected === true &&
    relay.unauthenticatedWSRejected === true
      ? "ready"
      : "down";
  if (state.native !== "ready") return report(desktopCode);
  if (!state.endpoint) return report("relay_not_configured");
  if (state.relay !== "ready") {
    const unsafe =
      relay?.ok === true ||
      [
        "wrong_computer",
        "authentication_boundary_failed",
        "unauthenticated_websocket_accepted",
      ].includes(relay?.message);
    return report(
      unsafe ? "authentication_boundary_failed" : "relay_unavailable",
    );
  }
  return report("ready", true);
}

const result = await panel(process.argv.slice(2)).catch((e) => {
  if (e.name === "TimeoutError") return report("control_timeout");
  if (
    e instanceof SyntaxError ||
    [
      "unsafe_state_directory",
      "https_origin_required",
      "ERR_INVALID_URL",
    ].includes(e.code)
  )
    return report("configuration_invalid");
  if (e.code?.startsWith?.("installation_") || e.code === "ENOENT")
    return report("installation_invalid");
  return report(messages.has(e.code) ? e.code : "control_failed");
});
console.log(JSON.stringify(result));
