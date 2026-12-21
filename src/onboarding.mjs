import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { deployCloudflare, runTool } from "./relay.mjs";
import {
  httpsOrigin,
  PhoneError,
  saveJSON,
  readJSON,
  withFileLock,
} from "./state.mjs";
import { requestControl } from "./control-auth.mjs";
import { freePort } from "./windows.mjs";

const id = /^[a-f0-9]{32}$/;
export function proxyOrigin(value) {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/"
    )
      return url.origin;
  } catch {}
  throw new PhoneError("invalid_proxy");
}

export function cloudEnvironment(dir, proxy) {
  const home = join(dir, "cloudflare", "profile");
  return {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    CLOUDFLARE_API_TOKEN: undefined,
    CLOUDFLARE_API_KEY: undefined,
    CLOUDFLARE_EMAIL: undefined,
    CLOUDFLARE_ACCOUNT_ID: undefined,
    CF_API_TOKEN: undefined,
    CF_API_KEY: undefined,
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_LOG_PATH: join(home, "logs"),
    NO_COLOR: "1",
    ...(proxy ? { HTTP_PROXY: proxy, HTTPS_PROXY: proxy } : {}),
  };
}
export function deviceCode(text) {
  return /enter the code:\s*([A-Za-z0-9-]{6,20})(?:\s|$)/i.exec(text)?.[1];
}
const scopes = [
  "account:read",
  "user:read",
  "workers:write",
  "workers_scripts:write",
  "workers_kv:write",
  "workers_routes:write",
];
export async function accounts(
  root,
  dir,
  proxy,
  { login = false, progress = () => {}, tool = runTool } = {},
) {
  const env = cloudEnvironment(dir, proxy),
    cwd = join(dir, "cloudflare", "profile");
  await mkdir(cwd, { recursive: true });
  const cli = join(root, "node_modules/wrangler/wrangler-dist/cli.js");
  if (login) {
    let shown = false;
    try {
      await tool(
        process.execPath,
        [cli, "login", "--device", "--browser", "--scopes", ...scopes],
        {
          cwd,
          env,
          timeout: 340000,
          onOutput(text) {
            const code = deviceCode(text);
            if (code && !shown) {
              shown = true;
              progress("authorize", code);
            }
          },
        },
      );
    } catch {
      throw new PhoneError("cloud_login_failed");
    }
  }
  let data;
  try {
    const result = await tool(process.execPath, [cli, "whoami", "--json"], {
      env,
      cwd,
      timeout: 30000,
    });
    data = JSON.parse(result);
  } catch {
    throw new PhoneError("cloud_login_required");
  }
  const list = (data.accounts || [])
    .filter((x) => id.test(x.id))
    .map((x) => ({
      id: x.id,
      name:
        String(x.name || "Cloudflare")
          .replace(/[\u0000-\u001f]/g, " ")
          .slice(0, 70) +
        " · " +
        x.id.slice(-6),
    }));
  if (!data.loggedIn || !list.length)
    throw new PhoneError("cloud_login_required");
  return list;
}

export async function configureRelay(
  root,
  dir,
  identity,
  options,
  { tool = runTool, progress = () => {} } = {},
) {
  const proxy = proxyOrigin(options.proxy);
  return withFileLock(join(dir, "initialization.lock"), async () => {
    const config = await readJSON(join(dir, "config.json"));
    if (
      config?.deviceId !== identity.deviceId ||
      config.adminSecret !== identity.adminSecret
    )
      throw new PhoneError("configuration_invalid");
    try {
      await requestControl(config, "status", undefined, { timeout: 2500 });
      throw new PhoneError("configuration_requires_stop");
    } catch (e) {
      if (e.code !== "service_not_running" && e.cause?.code !== "ECONNREFUSED")
        throw e;
    }
    config.proxy = proxy;
    if (!config.ports.gateway) config.ports.gateway = await freePort();
    if (options.provider === "provided") {
      try {
        config.relay = {
          provider: "provided",
          endpoint: httpsOrigin(options.endpoint),
        };
      } catch {
        throw new PhoneError("invalid_endpoint");
      }
    } else if (options.provider === "cloudflare") {
      if (options.account) {
        const allowed = await accounts(root, dir, proxy, { tool });
        if (!allowed.some((a) => a.id === options.account))
          throw new PhoneError("cloud_login_required");
        try {
          await deployCloudflare(config, dir, {
            account: options.account,
            env: cloudEnvironment(dir, proxy),
            progress,
            tool,
          });
        } catch (e) {
          const msg = String(e.message);
          if (
            /authentication|permission|10000|unauthorized|forbidden/i.test(msg)
          )
            throw new PhoneError("cloud_login_required");
          if (/workers\.dev subdomain|subdomain.*workers\.dev/i.test(msg))
            throw new PhoneError("cloud_subdomain_required");
          throw new PhoneError("cloud_deploy_failed");
        }
      } else if (
        config.relay.provider !== "cloudflare" ||
        !config.relay.endpoint
      )
        throw new PhoneError("cloud_login_required");
    } else throw new PhoneError("invalid_action");
    await saveJSON(join(dir, "config.json"), config);
    return config;
  });
}
