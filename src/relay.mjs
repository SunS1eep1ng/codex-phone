import { readFile, writeFile, mkdir, access, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import https from "node:https";
import WebSocket from "ws";
import { HttpsProxyAgent } from "https-proxy-agent";
import {
  httpsOrigin,
  saveJSON,
  readJSON,
  secret,
  PhoneError,
} from "./state.mjs";
import { downloadVerified, lock } from "../scripts/prepare-upstream.mjs";
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const exited = (child) => child.exitCode != null || child.signalCode != null;
async function remoteFetch(url, options = {}, proxy = "") {
  if (!proxy)
    return fetch(url, {
      ...options,
      signal: options.signal || AbortSignal.timeout(12000),
    });
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: options.method || "GET",
        headers: options.headers,
        agent: new HttpsProxyAgent(proxy),
        signal: options.signal || AbortSignal.timeout(12000),
      },
      (res) => {
        const data = [];
        let length = 0;
        res.on("data", (b) => {
          length += b.length;
          if (length > 1024 * 1024) {
            req.destroy(Error("RELAY_RESPONSE_TOO_LARGE"));
            return;
          }
          data.push(b);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            const noBody = [204, 205, 304].includes(res.statusCode);
            resolve(
              new Response(noBody ? null : Buffer.concat(data), {
                status: res.statusCode,
                headers: res.headers,
              }),
            );
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}
export async function rejectsAnonymousWS(endpoint, proxy = "") {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      endpoint.replace(/^https:/, "wss:") + "/codex-api/ws",
      {
        handshakeTimeout: 12000,
        ...(proxy ? { agent: new HttpsProxyAgent(proxy) } : {}),
      },
    );
    ws.once("open", () => {
      ws.close();
      reject(Error("unauthenticated_websocket_accepted"));
    });
    ws.once("unexpected-response", (_r, res) => {
      res.resume();
      ws.terminate();
      res.statusCode === 401
        ? resolve(true)
        : reject(Error("websocket_rejection_" + res.statusCode));
    });
    ws.once("error", reject);
  });
}
const identityAdvice = {
  desktop_not_registered:
    "The relay has no PC address yet. Allow a minute for registration, then check the tunnel.",
  desktop_unreachable:
    "The relay cannot reach the PC. Check the tunnel and the local gateway.",
  wrong_computer:
    "This endpoint belongs to another PC. Verify the address before pairing.",
  invalid_gateway:
    "Check that the HTTPS endpoint forwards /phone-api/info to this gateway.",
  network: "Check your network, proxy and TLS settings.",
  timeout: "Retry after checking the connection to the relay.",
  dns: "Check the relay domain and process proxy settings.",
};
export async function probeIdentity(
  config,
  {
    request = remoteFetch,
    endpoint = config.relay.endpoint,
    signal,
    workerOnly = false,
  } = {},
) {
  const failure = (reason) => ({
    ok: false,
    code: "relay_unavailable",
    reason,
    message: reason,
    next: [identityAdvice[reason]],
  });
  try {
    const response = await request(
      httpsOrigin(endpoint) +
        (workerOnly ? "/_bridge/health" : "/phone-api/info"),
      { redirect: "error", signal, cache: "no-store" },
      config.proxy,
    );
    const info = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 503 && info?.error === "desktop_not_registered")
        return failure("desktop_not_registered");
      if ([502, 503, 504, 521, 522, 523, 524, 530].includes(response.status))
        return failure("desktop_unreachable");
      return failure("invalid_gateway");
    }
    if (
      typeof info?.deviceId !== "string" ||
      !/^[\w.:-]{1,128}$/.test(info.deviceId)
    )
      return failure("invalid_gateway");
    if (workerOnly && info.service !== "codex-phone-gateway")
      return failure("invalid_gateway");
    if (info.deviceId !== config.deviceId) return failure("wrong_computer");
    return { ok: true, identity: true };
  } catch (e) {
    return failure(
      ["ENOTFOUND", "EAI_AGAIN"].includes(e.cause?.code || e.code)
        ? "dns"
        : e.name === "TimeoutError" || /timeout|timed out/i.test(e.message)
          ? "timeout"
          : "network",
    );
  }
}
export async function probeRelay(
  config,
  { request = remoteFetch, checkWS = rejectsAnonymousWS } = {},
) {
  if (!config.relay.endpoint)
    return {
      ok: false,
      code: "relay_not_configured",
      next: ["Configure Cloudflare or a provided HTTPS endpoint."],
    };
  try {
    const url = httpsOrigin(config.relay.endpoint);
    const identity = await probeIdentity(config, { request });
    if (!identity.ok) return identity;
    const rejection = await request(
      url + "/codex-api/rpc",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      },
      config.proxy,
    );
    if (rejection.status !== 401) throw Error("authentication_boundary_failed");
    await checkWS(url, config.proxy);
    return {
      ok: true,
      identity: true,
      unauthenticatedHTTPRejected: true,
      unauthenticatedWSRejected: true,
      endpoint: url,
    };
  } catch (e) {
    return {
      ok: false,
      code: "relay_unavailable",
      reason: ["ENOTFOUND", "EAI_AGAIN"].includes(e.cause?.code || e.code)
        ? "dns"
        : e.name === "TimeoutError" || /timeout|timed out/i.test(e.message)
          ? "timeout"
          : "network",
      message: e.message,
      next: [
        "Check DNS/TLS, tunnel registration and endpoint forwarding; do not change system DNS automatically.",
      ],
    };
  }
}
export class ProvidedRelay {
  constructor(config) {
    this.config = config;
  }
  async configure(endpoint) {
    this.config.relay = {
      provider: "provided",
      endpoint: httpsOrigin(endpoint),
    };
  }
  async start() {
    return { ok: true, externallyManaged: true };
  }
  async stop() {}
  async health() {
    return probeRelay(this.config);
  }
}
export class CloudflareRelay {
  constructor(config, dir, dependencies = {}) {
    this.config = config;
    this.dir = dir;
    this.dependencies = {
      download: downloadVerified,
      spawnProcess: spawn,
      register: remoteFetch,
      readLog: readFile,
      writeLog: writeFile,
      setInterval,
      clearInterval,
      platform: process.platform,
      arch: process.arch,
      monitorIntervalMs: 4000,
      stopTimeoutMs: 1500,
      probe: probeRelay,
      identity: probeIdentity,
      propagationMs: 90000,
      probeIntervalMs: 60000,
      repairCooldownMs: 600000,
      now: Date.now,
      restartBackoffMs: 8000,
      restartMaxBackoffMs: 60000,
      ...dependencies,
    };
    this.child = null;
    this.origin = "";
    this.stopped = false;
    this.error = null;
    this.timer = null;
    this.starting = null;
    this.stopping = null;
    this.generation = 0;
    this.epoch = (config.deviceId || "local") + ":tunnel:0";
    this.registration = null;
    this.startAbort = null;
    this.recovering = null;
    this.nextStartAt = 0;
    this.invalidations = 0;
    this.watch = null;
    this.repairAfter = 0;
    this.logfile = join(dir, "cloudflared.log");
  }
  current(generation, child) {
    return (
      !this.stopped &&
      generation === this.generation &&
      (!child || this.child === child)
    );
  }
  ensureMonitor() {
    if (this.timer !== null) return;
    this.timer = this.dependencies.setInterval(() => {
      if (this.stopped) return;
      const work = this.child
        ? this.tick(this.logfile, this.generation)
        : this.start();
      void work.catch((error) => {
        if (!this.stopped) this.error = error.message;
      });
    }, this.dependencies.monitorIntervalMs);
    this.timer.unref?.();
  }
  async start() {
    if (this.stopping)
      throw new PhoneError(
        "relay_stopping",
        "Relay is still stopping; retry after it stops.",
      );
    if (this.starting) return this.starting;
    if (this.child) return;
    if (this.dependencies.now() < this.nextStartAt) return;
    const cf = this.config.relay;
    if (!cf.registrationSecret || !cf.endpoint)
      throw new PhoneError("cloudflare_not_deployed");
    if (
      this.dependencies.platform !== "win32" ||
      this.dependencies.arch !== "x64"
    )
      throw new PhoneError("unsupported_tunnel_platform");
    this.stopped = false;
    this.ensureMonitor();
    const generation = ++this.generation;
    this.epoch = (this.config.deviceId || "local") + ":tunnel:" + generation;
    this.origin = "";
    this.resetWatch();
    this.startAbort = new AbortController();
    const promise = this.startInner(generation, this.startAbort.signal);
    this.starting = promise;
    try {
      return await promise;
    } catch (error) {
      if (this.current(generation)) {
        this.error = error.message;
        throw error;
      }
    } finally {
      if (this.starting === promise) {
        this.starting = null;
        this.startAbort = null;
      }
    }
  }
  async startInner(generation, signal) {
    const bundled = join(root, "runtime/cloudflared.exe");
    const destination =
      this.dependencies.download === downloadVerified &&
      (await access(bundled).then(
        () => true,
        () => false,
      ))
        ? bundled
        : join(this.dir, "bin/cloudflared.exe");
    const exe = await this.dependencies.download(
      lock.cloudflared["windows-x64"],
      destination,
      { signal },
    );
    if (!this.current(generation) || signal.aborted) return;
    await this.dependencies.writeLog(this.logfile, "");
    if (!this.current(generation) || signal.aborted) return;
    const env = {
      ...process.env,
      ...(this.config.proxy
        ? { HTTP_PROXY: this.config.proxy, HTTPS_PROXY: this.config.proxy }
        : {}),
    };
    const child = this.dependencies.spawnProcess(
      exe,
      [
        "tunnel",
        "--no-autoupdate",
        "--logfile",
        this.logfile,
        "--url",
        `http://127.0.0.1:${this.config.ports.gateway}`,
      ],
      { stdio: "ignore", windowsHide: true, env },
    );
    this.child = child;
    this.error = null;
    const lost = (error) => {
      if (!this.current(generation, child)) return;
      this.child = null;
      this.origin = "";
      this.resetWatch();
      this.error =
        error?.message || "Tunnel child exited; waiting for recovery.";
      ++this.generation;
      this.epoch =
        (this.config.deviceId || "local") + ":tunnel:" + this.generation;
      this.startAbort?.abort();
      this.startAbort = null;
      this.starting = null;
      this.registration?.controller.abort();
      this.registration = null;
    };
    child.on("error", lost);
    child.on("exit", () => lost());
    await this.tick(this.logfile, generation);
  }
  async tick(logfile = this.logfile, generation = this.generation) {
    if (!this.current(generation)) return;
    if (!this.child) return this.start();
    if (this.retiring === this.child) return;
    const child = this.child;
    let text;
    try {
      text = await this.dependencies.readLog(logfile, "utf8");
    } catch (error) {
      if (!this.current(generation, child)) return;
      this.error = "TUNNEL_LOG_READ_FAILED: " + error.code;
    }
    if (!this.current(generation, child)) return;
    if (text != null && this.error?.startsWith("TUNNEL_LOG_READ_FAILED:"))
      this.error = null;
    // Quick Tunnels can be invalidated while cloudflared remains alive and
    // retries forever. A fresh tunnel is required after this terminal rejection.
    const log = String(text || "");
    const invalidated = log.lastIndexOf("Unauthorized: Tunnel not found");
    if (
      invalidated >= 0 &&
      invalidated > log.lastIndexOf("Registered tunnel connection")
    ) {
      return this.retireInvalidatedChild(generation, child);
    }
    // After registration a rotated or locked log must not disable route probes.
    const origin =
      log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g)?.at(-1) ||
      this.origin;
    if (!origin) return;
    if (origin === this.origin)
      return this.checkRoute(generation, child, origin);
    return this.registerOrigin(generation, child, origin);
  }
  resetWatch() {
    this.watch?.controller?.abort();
    this.watch = null;
  }
  async checkRoute(generation, child, origin) {
    const watch = this.watch;
    const { now, identity, probeIntervalMs, repairCooldownMs } =
      this.dependencies;
    if (!watch || watch.controller || this.registration || now() < watch.next)
      return;
    const current = () =>
      this.current(generation, child) &&
      this.origin === origin &&
      this.watch === watch;
    const controller = new AbortController();
    watch.controller = controller;
    const probe = (endpoint, workerOnly = false) =>
      identity(this.config, {
        endpoint,
        workerOnly,
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(12000),
        ]),
      });
    try {
      const fixed = await probe(this.config.relay.endpoint);
      if (!current()) return;
      // A local DNS outage, TLS/proxy issue or foreign device is never proof
      // of a bad tunnel. Allow the Worker's KV entry to propagate first.
      if (
        !["desktop_not_registered", "desktop_unreachable"].includes(
          fixed.reason,
        )
      ) {
        watch.failures = 0;
        if (fixed.ok) this.invalidations = 0;
        return;
      }
      if (++watch.failures < 3 || now() < this.repairAfter) return;
      const worker = await probe(this.config.relay.endpoint, true);
      if (!current() || !worker.ok) return;
      const direct = await probe(origin);
      if (!current() || this.registration) return;
      watch.failures = 0;
      if (direct.ok) {
        this.repairAfter = now() + repairCooldownMs;
        return await this.registerOrigin(generation, child, origin);
      }
      if (direct.reason === "desktop_unreachable") {
        this.repairAfter = now() + repairCooldownMs;
        return await this.retireInvalidatedChild(generation, child);
      }
    } finally {
      watch.controller = null;
      watch.next = now() + probeIntervalMs;
    }
  }
  async registerOrigin(generation, child, origin) {
    if (this.registration?.generation === generation)
      return this.registration.promise;
    const registration = {
      generation,
      controller: new AbortController(),
      promise: null,
    };
    this.registration = registration;
    registration.promise = (async () => {
      try {
        const response = await this.dependencies.register(
          this.config.relay.endpoint + "/_bridge/register",
          {
            method: "POST",
            headers: {
              authorization: "Bearer " + this.config.relay.registrationSecret,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ deviceId: this.config.deviceId, origin }),
            signal: AbortSignal.any([
              registration.controller.signal,
              AbortSignal.timeout(10000),
            ]),
          },
          this.config.proxy,
        );
        if (
          !this.current(generation, child) ||
          registration.controller.signal.aborted
        )
          return;
        if (!response.ok)
          throw Error("TUNNEL_REGISTRATION_FAILED: " + response.status);
        this.resetWatch();
        this.watch = {
          failures: 0,
          next: this.dependencies.now() + this.dependencies.propagationMs,
        };
        this.origin = origin;
        this.error = null;
      } catch (error) {
        if (
          this.current(generation, child) &&
          !registration.controller.signal.aborted
        ) {
          this.error = error.message;
          throw error;
        }
      } finally {
        if (this.registration === registration) this.registration = null;
      }
    })();
    return registration.promise;
  }
  async retireInvalidatedChild(generation, child) {
    if (!this.current(generation, child)) return;
    if (this.recovering) return this.recovering;
    this.resetWatch();
    const retiredGeneration = ++this.generation;
    this.retiring = child;
    this.epoch =
      (this.config.deviceId || "local") + ":tunnel:" + retiredGeneration;
    this.origin = "";
    this.error =
      "TUNNEL_INVALIDATED: Cloudflare rejected the live tunnel; waiting to create a fresh tunnel.";
    this.registration?.controller.abort();
    this.registration = null;
    // A signalled Node child may never have a numeric exitCode. The actual
    // exit can also arrive after the bounded shutdown wait has elapsed.
    const retired = () => {
      if (!this.current(retiredGeneration, child)) return;
      this.retiring = null;
      this.child = null;
      this.nextStartAt =
        this.dependencies.now() +
        Math.min(
          this.dependencies.restartMaxBackoffMs,
          this.dependencies.restartBackoffMs *
            2 ** Math.min(this.invalidations++, 8),
        );
    };
    child.once("exit", retired);
    const recovering = (async () => {
      await this.stopChild(child);
      if (!this.current(retiredGeneration, child)) return;
      if (exited(child)) retired();
      else
        this.error = "TUNNEL_STOP_FAILED: invalidated tunnel has not exited.";
    })();
    this.recovering = recovering;
    try {
      await recovering;
    } finally {
      if (this.recovering === recovering) this.recovering = null;
    }
  }
  async stopChild(child) {
    if (!child) return;
    await new Promise((resolve) => {
      let timer,
        finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        child.off?.("exit", done);
        child.off?.("close", done);
        resolve();
      };
      child.once?.("exit", done);
      child.once?.("close", done);
      timer = setTimeout(() => {
        try {
          if (child.kill("SIGKILL") === false && !exited(child))
            this.error =
              "TUNNEL_STOP_FAILED: owned child did not acknowledge termination.";
        } catch (error) {
          this.error = "TUNNEL_STOP_FAILED: " + error.message;
        }
        done();
      }, this.dependencies.stopTimeoutMs);
      try {
        if (exited(child)) done();
        else child.kill();
      } catch (error) {
        this.error = "TUNNEL_STOP_FAILED: " + error.message;
        done();
      }
    });
  }
  async stop() {
    if (this.stopping) return this.stopping;
    this.stopped = true;
    this.resetWatch();
    this.repairAfter = 0;
    this.retiring = null;
    this.nextStartAt = 0;
    this.invalidations = 0;
    ++this.generation;
    this.epoch =
      (this.config.deviceId || "local") + ":tunnel:" + this.generation;
    if (this.timer !== null) this.dependencies.clearInterval(this.timer);
    this.timer = null;
    const pending = this.starting;
    this.starting = null;
    this.startAbort?.abort();
    this.startAbort = null;
    const registration = this.registration;
    this.registration = null;
    registration?.controller.abort();
    const child = this.child;
    this.child = null;
    this.origin = "";
    const waitBounded = (promise) => {
      let timer;
      return Promise.race([
        Promise.resolve(promise).catch(() => {}),
        new Promise((resolve) => {
          timer = setTimeout(resolve, this.dependencies.stopTimeoutMs);
        }),
      ]).finally(() => clearTimeout(timer));
    };
    const stopping = (async () => {
      await this.stopChild(child);
      await Promise.all([
        waitBounded(pending),
        waitBounded(registration?.promise),
      ]);
    })();
    this.stopping = stopping;
    try {
      await stopping;
    } finally {
      if (this.stopping === stopping) this.stopping = null;
    }
  }
  async health() {
    const result = await this.dependencies.probe(this.config);
    const registered = !!this.child && !!this.origin;
    return {
      ...result,
      ok: result.ok && registered,
      provider: "cloudflare",
      tunnelProcess: !!this.child,
      registered,
      error: this.error,
      epoch: this.epoch,
    };
  }
}

export function runTool(
  executable,
  args,
  { cwd = root, input, env = {}, timeout = 180000, onOutput } = {},
) {
  return new Promise((resolve, reject) => {
    const p = spawn(executable, args, {
      cwd,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...env },
    });
    let out = "",
      err = "";
    const timer = setTimeout(() => {
      p.kill();
      reject(Error("CHILD_TIMEOUT"));
    }, timeout);
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.stdin.on("error", () => {}); // The exit code still reports an early close.
    p.stdout.setEncoding("utf8").on("data", (b) => {
      out += b;
      onOutput?.(out);
    });
    p.stderr.setEncoding("utf8").on("data", (b) => {
      err += b;
      onOutput?.(err);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      code === 0
        ? resolve(out)
        : reject(Error("CHILD_EXIT_" + code + ": " + err.slice(-1800)));
    });
    p.stdin.end(input);
  });
}
export async function deployCloudflare(
  config,
  dir,
  { account, name, namespace, tool = runTool, env = {}, progress = () => {} },
) {
  if (!/^[a-f0-9]{32}$/.test(account || ""))
    throw new PhoneError(
      "cloudflare_account_required",
      "Provide your Cloudflare account ID.",
      ["Run npx wrangler whoami; authorize with npx wrangler login first."],
    );
  const work = join(dir, "cloudflare");
  await mkdir(work, { recursive: true });
  const script = join(root, "src/worker-template.mjs");
  // A cancelled deployment can have a KV namespace but no reachable Worker.
  // Keep it separate until the registration secret is installed.
  const pending = join(work, account + ".pending.json");
  const previous = await readJSON(pending, null);
  const cf =
    previous?.deviceId === config.deviceId &&
    previous.relay?.accountId === account
      ? { ...previous.relay }
      : config.relay.provider === "cloudflare" &&
          config.relay.accountId === account
        ? { ...config.relay }
        : {};
  cf.provider = "cloudflare";
  cf.accountId = account;
  cf.name = name || cf.name || "codex-phone-" + config.deviceId.slice(0, 8);
  cf.registrationSecret ||= secret();
  if (!/^[a-z0-9-]{3,63}$/.test(cf.name)) throw Error("INVALID_WORKER_NAME");
  const path = join(work, "wrangler.json");
  const wrangler = join(root, "node_modules/wrangler/wrangler-dist/cli.js");
  const invoke = (cmd, input) =>
    tool(process.execPath, [wrangler, ...cmd, ...args], {
      cwd: work,
      env,
      input,
    });
  const args = ["--config", path];
  const write = () =>
    saveJSON(path, {
      name: cf.name,
      main: script,
      account_id: account,
      compatibility_date: "2026-10-30",
      workers_dev: true,
      vars: { DEVICE_ID: config.deviceId },
      ...(cf.namespaceId
        ? {
            kv_namespaces: [
              { binding: "DESKTOP_ENDPOINTS", id: cf.namespaceId },
            ],
          }
        : {}),
    });
  await write();
  cf.namespaceId = namespace || cf.namespaceId;
  if (!cf.namespaceId) {
    progress("namespace");
    const output = await invoke([
      "kv",
      "namespace",
      "create",
      cf.name + "-endpoints",
      "--update-config=false",
    ]);
    cf.namespaceId =
      /"id"\s*:\s*"([a-f0-9]{32})"/.exec(output)?.[1] ||
      /id\s*=\s*"([a-f0-9]{32})"/.exec(output)?.[1];
    if (!cf.namespaceId) throw Error("KV_ID_NOT_FOUND");
  }
  if (!/^[a-f0-9]{32}$/.test(cf.namespaceId)) throw Error("INVALID_KV_ID");
  await saveJSON(pending, { deviceId: config.deviceId, relay: cf });
  await write();
  progress("deploy");
  const output = await invoke(["deploy"]);
  cf.endpoint =
    /https:\/\/[a-z0-9.-]+\.workers\.dev/.exec(output)?.[0] || cf.endpoint;
  if (!cf.endpoint) throw Error("WORKER_URL_NOT_FOUND");
  progress("register");
  await invoke(
    ["secret", "put", "REGISTRATION_SECRET"],
    cf.registrationSecret + "\n",
  );
  config.relay = cf;
  await saveJSON(join(dir, "config.json"), config);
  await unlink(pending).catch(() => {});
  return {
    ok: true,
    endpoint: cf.endpoint,
    next: ["Start the companion and run doctor before pairing."],
  };
}
