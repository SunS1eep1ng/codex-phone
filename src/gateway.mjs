import http from "node:http";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { handoffPage } from "./pairing.mjs";
import { equal } from "./auth.mjs";
import { createThreadImages } from "./thread-images.mjs";
import { createHistoryPages } from "./history-pages.mjs";
import { createThreadReadCache } from "./thread-read-cache.mjs";
import { loadActivityFeed, parseActivityQuery } from "./activity-feed.mjs";
import { createInbox } from "./inbox.mjs";
import { createLiveChannel } from "./live.mjs";
import { verifyControlRequest, controlResponse } from "./control-auth.mjs";
const allowedAPI = new Set([
  "rpc",
  "events",
  "desktop-bridge/status",
  "server-requests/pending",
  "server-requests/respond",
  "meta/methods",
  "meta/notifications",
  "thread-turn-page",
  "thread-live-state",
  "thread-stream-events",
  "thread-file-change-fallback",
  "workspace-roots-state",
  "home-directory",
  "project-root-suggestion",
  "worktree/branches",
  "git/branches",
  "thread-titles",
  "thread-pins",
  "preferences/first-launch-plugins-card",
  "thread-automations",
  "project-automations",
  "prompts",
  "upload-file",
]);
export const json = (res, status, value, headers = {}) => {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(JSON.stringify(value));
};
const JSON_COMPRESSION_THRESHOLD = 1024;
const JSON_COMPRESSION_BUFFER_LIMIT = 32 * 1024 * 1024;
function installJsonCompression(req, res) {
  if (!/\bgzip\b/i.test(String(req.headers["accept-encoding"] || "")))
    return;
  const writeHead = res.writeHead.bind(res);
  const write = res.write.bind(res);
  const end = res.end.bind(res);
  const flushHeaders = res.flushHeaders?.bind(res);
  const chunks = [];
  let size = 0,
    statusCode = 200,
    headArgs = null,
    declaredContentType = "",
    declaredContentEncoding = "",
    bypass = false;
  const headerValue = (headers, name) => {
    if (Array.isArray(headers)) {
      for (let index = 0; index + 1 < headers.length; index += 2)
        if (String(headers[index]).toLowerCase() === name)
          return headers[index + 1];
      return "";
    }
    if (headers && typeof headers === "object") {
      const key = Object.keys(headers).find(
        (value) => value.toLowerCase() === name,
      );
      return key ? headers[key] : "";
    }
    return "";
  };
  const contentType = () =>
    String(declaredContentType || res.getHeader("content-type") || "").toLowerCase();
  const hasContentEncoding = () =>
    Boolean(declaredContentEncoding || res.hasHeader("content-encoding"));
  const streaming = () => contentType().includes("text/event-stream");
  const flush = () => {
    if (bypass) return;
    bypass = true;
    if (headArgs) writeHead(...headArgs);
    for (const chunk of chunks) write(chunk);
    chunks.length = 0;
  };
  res.writeHead = (status, ...args) => {
    statusCode = Number(status) || 200;
    headArgs = [status, ...args];
    const headers = args.at(-1);
    const fromArgs = headerValue(headers, "content-type");
    if (fromArgs) declaredContentType = fromArgs;
    const encoding = headerValue(headers, "content-encoding");
    if (encoding) declaredContentEncoding = encoding;
    if (statusCode !== 200 || streaming() || hasContentEncoding()) {
      flush();
      return res;
    }
    return res;
  };
  res.flushHeaders = () => {
    if (!headArgs && !res.headersSent) headArgs = [res.statusCode || 200];
    flush();
    return flushHeaders?.();
  };
  res.write = (chunk, encoding, callback) => {
    if (bypass) return write(chunk, encoding, callback);
    if (statusCode !== 200 || streaming() || hasContentEncoding()) {
      flush();
      return write(chunk, encoding, callback);
    }
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
    size += data.length;
    if (size > JSON_COMPRESSION_BUFFER_LIMIT) {
      flush();
      return write(data, callback);
    }
    chunks.push(data);
    if (typeof callback === "function") process.nextTick(callback);
    return true;
  };
  res.end = (chunk, encoding, callback) => {
    if (bypass) return end(chunk, encoding, callback);
    // Upstream handlers may rely on Node's implicit response header. Capture
    // that status before handing the body to the original end method.
    if (!headArgs && !res.headersSent) headArgs = [res.statusCode || 200];
    if (chunk != null && chunk.length) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
      size += data.length;
      chunks.push(data);
    }
    const body = Buffer.concat(chunks);
    const eligible =
      statusCode === 200 &&
      !streaming() &&
      !hasContentEncoding() &&
      /^application\/json(?:\s*;|$)/i.test(contentType()) &&
      body.length > JSON_COMPRESSION_THRESHOLD;
    if (eligible) {
      const compressed = gzipSync(body);
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Vary", "Accept-Encoding");
      res.removeHeader("Content-Length");
      if (headArgs) writeHead(...headArgs);
      return end(compressed, callback);
    }
    if (headArgs) writeHead(...headArgs);
    return end(body, callback);
  };
}
export function etagFor(value) {
  return (
    '"' +
    createHash("sha256")
      .update(JSON.stringify(value))
      .digest("hex")
      .slice(0, 32) +
    '"'
  );
}
function matchesETag(header, tag) {
  return String(header || "")
    .split(",")
    .map((value) => value.trim())
    .some((value) => value === "*" || value === tag);
}
const validThreadId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const turnLimit = 10;
const turnDigest = (turn) =>
  createHash("sha256").update(JSON.stringify(turn)).digest("hex");
const inProgressTurn = (turn) =>
  [turn?.status, turn?.status?.type].some((value) =>
    ["inProgress", "in_progress", "active"].includes(value),
  );
function trimThreadWindow(result) {
  const record = result && typeof result === "object" ? result : null;
  const thread = record?.thread;
  const turns = Array.isArray(thread?.turns) ? thread.turns : null;
  if (!record || !thread || !turns) return null;
  const start = Math.max(0, turns.length - turnLimit);
  const previous = Number.isSafeInteger(record.threadTurnStartIndex)
    ? Math.max(0, record.threadTurnStartIndex)
    : 0;
  return {
    record,
    thread,
    turns: turns.slice(start),
    start: previous + start,
  };
}
export async function bodyText(req, limit = 16384) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit)
      throw Object.assign(Error("request_too_large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}
export async function bodyJSON(req, limit = 16384) {
  const text = await bodyText(req, limit);
  try {
    return JSON.parse(text || "{}");
  } catch {
    throw Object.assign(Error("invalid_json"), {
      code: "invalid_json",
      status: 400,
    });
  }
}
export function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server.address().port);
    });
  });
}
export function createGateway({
  config,
  auth,
  upstream,
  health,
  apkPath,
  nativeRPC,
  nativeEvents,
  recovery,
  acknowledgeOperation,
  staticAssets = {},
  authCheckIntervalMs = 1000,
  threadReadCache,
}) {
  const virtual = http.createServer();
  const ownedThreadReadCache =
    nativeRPC &&
    !threadReadCache &&
    createThreadReadCache((threadId) =>
      nativeRPC("thread/read", {
        threadId,
        includeTurns: true,
        codexPhoneFullHistory: true,
      }),
    );
  const reads = threadReadCache || ownedThreadReadCache;
  const readThread = (threadId) => reads.read(threadId);
  readThread.invalidate = (threadId) => reads?.invalidate?.(threadId);
  const images = nativeRPC && createThreadImages(config.deviceId, readThread);
  const pages = nativeRPC && createHistoryPages(readThread, nativeEvents);
  const inbox = createInbox({
    nativeRPC,
    nativeEvents,
    deviceId: config.deviceId,
  });
  const live = createLiveChannel({ nativeEvents, deviceId: config.deviceId });
  const deviceQuery = (url) =>
    url.searchParams.size === 1 &&
    url.searchParams.get("deviceId") === config.deviceId;
  upstream.attachWebSocket(virtual);
  const sockets = new Map();
  const streams = new Map();
  const pageEpochs = new Map();
  const validPage = (value) =>
    typeof value === "string" && /^[A-Za-z0-9._:-]{1,80}$/.test(value)
      ? value
      : null;
  const pageEpoch = (phoneId, pageId, bump = false) => {
    if (!pageId) return null;
    const key = phoneId + ":" + pageId;
    const value = (pageEpochs.get(key) || 0) + (bump ? 1 : 0);
    pageEpochs.delete(key);
    pageEpochs.set(key, value);
    while (pageEpochs.size > 1024)
      pageEpochs.delete(pageEpochs.keys().next().value);
    return value;
  };
  const checkAuthorizations = () => {
    for (const [socket, entry] of sockets)
      if (!auth.authorized(entry.req)) socket.destroy();
    for (const [response, entry] of streams)
      if (!auth.authorized(entry.req)) response.destroy();
  };
  const authorizationTimer = setInterval(
    checkAuthorizations,
    authCheckIntervalMs,
  );
  authorizationTimer.unref();
  const reject = (socket) => {
    socket.end(
      "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
    );
  };
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname;
      installJsonCompression(req, res);
      res.setHeader("Cache-Control", "no-store");
      if (path === "/pair" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        });
        return res.end(handoffPage);
      }
      const asset = staticAssets[path];
      if (asset && ["GET", "HEAD"].includes(req.method)) {
        if (asset.requireSession && !auth.authorized(req))
          return json(res, 401, { error: "phone_not_authorized" });
        const { createReadStream } = await import("node:fs");
        res.setHeader(
          "Content-Type",
          asset.type ||
            (path.endsWith(".css")
              ? "text/css; charset=utf-8"
              : "text/javascript; charset=utf-8"),
        );
        if (asset.version === url.search) {
          res.setHeader("X-Codex-Phone-Static", "1");
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else res.setHeader("Cache-Control", "no-cache");
        if (path === "/sw.js") res.setHeader("Service-Worker-Allowed", "/");
        const stream = createReadStream(asset.path);
        stream.once("error", () => {
          if (!res.headersSent)
            json(res, 503, { error: "client_assets_missing" });
          else res.destroy();
        });
        if (req.method === "HEAD") {
          stream.destroy();
          res.end();
        } else stream.pipe(res);
        return;
      }
      if (path === "/phone-api/info" && req.method === "GET")
        return json(res, 200, {
          deviceId: config.deviceId,
          deviceName: config.deviceName,
        });
      if (path === "/phone-api/app.apk" && req.method === "GET" && apkPath) {
        const { createReadStream } = await import("node:fs");
        const stream = createReadStream(apkPath);
        stream.on("error", () => {
          if (!res.headersSent) json(res, 404, { error: "apk_not_installed" });
          else res.destroy();
        });
        res.setHeader(
          "Content-Type",
          "application/vnd.android.package-archive",
        );
        stream.pipe(res);
        return;
      }
      const origin = req.headers.origin;
      if (origin && origin !== config.relay.endpoint)
        return json(res, 403, { error: "origin_not_allowed" });
      if (
        ["/phone-api/pair", "/phone-api/session", "/phone-api/unpair"].includes(
          path,
        ) &&
        req.method === "POST"
      ) {
        const body = await bodyJSON(req);
        if (path.endsWith("/unpair")) {
          const p = auth.validate(body);
          await auth.revoke(p.phoneId);
          return json(res, 200, { ok: true });
        }
        const result = await (path.endsWith("/pair")
          ? auth.pair(body)
          : auth.session(body));
        const { token, ...safe } = result;
        res.setHeader(
          "Set-Cookie",
          `bridge_phone_session=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.max(0, Math.floor((result.expiresAt - Date.now()) / 1000))}`,
        );
        return json(res, 200, safe);
      }
      const phone = auth.authorized(req);
      if (!phone) return json(res, 401, { error: "phone_not_authorized" });
      streams.set(res, { req, phoneId: phone.phoneId });
      const release = () => streams.delete(res);
      res.once("finish", release);
      res.once("close", release);
      if (path === "/codex-local-image" && req.method === "GET" && images) {
        if (await images.serve(url, res, () => !!auth.authorized(req))) return;
        if (!auth.authorized(req))
          return json(res, 401, { error: "phone_not_authorized" });
      }
      if (path === "/phone-api/health") return json(res, 200, await health());
      if (path === "/phone-api/inbox" || path === "/phone-api/inbox/respond") {
        const writing = path.endsWith("/respond");
        if (req.method !== (writing ? "POST" : "GET"))
          return json(res, 405, { error: "method_not_allowed" });
        if (!writing && !deviceQuery(url))
          return json(res, 409, { error: "wrong_computer" });
        if (
          writing &&
          (url.search ||
            !/^application\/json(?:;|$)/i.test(
              req.headers["content-type"] || "",
            ))
        )
          return json(res, 415, { error: "json_required" });
        let submission;
        if (writing) {
          try {
            submission = await bodyJSON(req, 65536);
          } catch (e) {
            return json(res, e.status || 422, { error: "invalid_response" });
          }
        }
        const result = await inbox(
          phone.phoneId,
          () => auth.authorized(req)?.phoneId === phone.phoneId,
          submission,
        );
        return json(res, result.status, result.body);
      }
      if (path === "/phone-api/activity") {
        if (req.method !== "GET")
          return json(res, 405, { error: "method_not_allowed" });
        const query = parseActivityQuery(url.searchParams, config.deviceId);
        if (query.error) return json(res, query.status, { error: query.error });
        // Avoid a native thread/list read after a phone was revoked while the request was starting.
        if (!auth.authorized(req))
          return json(res, 401, { error: "phone_not_authorized" });
        const feed = await loadActivityFeed(nativeRPC, query.cursor).catch(
          () => null,
        );
        if (!auth.authorized(req))
          return json(res, 401, { error: "phone_not_authorized" });
        if (!feed) return json(res, 503, { error: "activity_unavailable" });
        const etag = etagFor(feed);
        res.setHeader("ETag", etag);
        if (matchesETag(req.headers["if-none-match"], etag)) {
          res.writeHead(304, {
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            ETag: etag,
          });
          return res.end();
        }
        return json(res, 200, feed, { ETag: etag });
      }
      if (path === "/phone-api/thread-diff") {
        if (req.method !== "POST")
          return json(res, 405, { error: "method_not_allowed" });
        if (
          url.search ||
          !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")
        )
          return json(res, 415, { error: "json_required" });
        let body;
        try {
          body = await bodyJSON(req, 65536);
        } catch (error) {
          return json(res, error.status || 400, { error: "invalid_thread_diff" });
        }
        const requestedTurns = body?.turns;
        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          body.deviceId !== config.deviceId ||
          !validThreadId(body.threadId) ||
          !Number.isSafeInteger(body.baseTurnStartIndex) ||
          body.baseTurnStartIndex < 0 ||
          !Array.isArray(requestedTurns) ||
          requestedTurns.length > turnLimit ||
          requestedTurns.some(
            (turn) =>
              !turn ||
              typeof turn !== "object" ||
              !validThreadId(turn.id) ||
              !/^[a-f0-9]{64}$/.test(turn.digest || ""),
          )
        )
          return json(res, 400, { error: "invalid_thread_diff" });
        if (!auth.authorized(req))
          return json(res, 401, { error: "phone_not_authorized" });
        if (!reads) return json(res, 503, { error: "native_history_unavailable" });
        const current = await readThread(body.threadId).catch(() => null);
        if (!auth.authorized(req))
          return json(res, 401, { error: "phone_not_authorized" });
        const window = trimThreadWindow(current);
        if (!window || window.thread.id !== body.threadId)
          return json(res, 503, { error: "native_history_unavailable" });
        const known = new Map(requestedTurns.map((turn) => [turn.id, turn.digest]));
        const changedTurns = [],
          unchangedTurnIds = [],
          windowTurnIds = [];
        for (const [index, turn] of window.turns.entries()) {
          const id = typeof turn?.id === "string" ? turn.id : "";
          windowTurnIds.push(id);
          const changed =
            !validThreadId(id) ||
            known.get(id) !== turnDigest(turn) ||
            (index === window.turns.length - 1 && inProgressTurn(turn));
          if (changed) changedTurns.push({ index, id, turn });
          else unchangedTurnIds.push(id);
        }
        const thread = { ...window.thread, turns: [] };
        return json(res, 200, {
          deviceId: config.deviceId,
          threadId: body.threadId,
          result: {
            ...window.record,
            thread,
            threadTurnStartIndex: window.start,
          },
          threadTurnStartIndex: window.start,
          windowTurnIds,
          unchangedTurnIds,
          changedTurns,
          hasMoreOlder: window.start > 0,
        });
      }
      if (path === "/phone-api/recovery" && req.method === "GET") {
        if (!recovery)
          return json(res, 503, { ok: false, error: "recovery_unavailable" });
        const result = await recovery(
          url.searchParams.get("threadId") || null,
          { probe: url.searchParams.get("probe") === "1" },
        );
        if (!auth.authorized(req))
          return json(res, 401, { error: "phone_not_authorized" });
        const pageId = validPage(url.searchParams.get("pageId"));
        const sequence = pageEpoch(phone.phoneId, pageId);
        // The pinned UI restores its own data after a verified recovery.
        // New clients need the verdict, not a second copy of all messages.
        const body =
          url.searchParams.get("summary") === "1"
            ? { ...result, thread: undefined, pendingApprovals: undefined }
            : result;
        return json(res, result.ok ? 200 : 503, {
          ...body,
          ...(pageId ? { epoch: `${result.epoch}:page:${sequence}` } : {}),
        });
      }
      if (path === "/phone-api/recovery/ack" && req.method === "POST") {
        if (!acknowledgeOperation)
          return json(res, 503, { error: "recovery_unavailable" });
        const body = await bodyJSON(req);
        return json(res, 200, await acknowledgeOperation(body.operationId));
      }
      if (path === "/codex-api/meta/methods")
        return json(res, 200, {
          data: [
            "thread/list",
            "thread/read",
            "thread/resume",
            "thread/start",
            "thread/archive",
            "thread/name/set",
            "turn/start",
            "turn/interrupt",
            "model/list",
            "account/read",
            "account/rateLimits/read",
            "config/read",
            "skills/list",
          ],
        });
      if (path === "/codex-api/meta/notifications")
        return json(res, 200, {
          data: [
            "turn/started",
            "turn/completed",
            "item/started",
            "item/completed",
            "item/agentMessage/delta",
            "server/request",
            "server/request/resolved",
          ],
        });
      if (nativeRPC && path === "/codex-api/desktop-bridge/status") {
        const status = await health();
        return json(res, 200, {
          ...status,
          state: status.state || (status.ok ? "ready" : "disconnected"),
          enabled: true,
          mode: "agent",
          devices: [
            {
              deviceId: config.deviceId,
              deviceName: config.deviceName,
              connected: status.ok === true,
            },
          ],
        });
      }
      // These upstream auxiliary routes otherwise read through its standalone AppServer.
      // Serve them from the same native manager, without spawning a second conversation.
      if (
        nativeRPC &&
        [
          "/codex-api/thread-live-state",
          "/codex-api/thread-turn-page",
          "/codex-api/thread-file-change-fallback",
          "/codex-api/thread-stream-events",
        ].includes(path)
      ) {
        const threadId = url.searchParams.get("threadId");
        if (!threadId) return json(res, 400, { error: "thread_id_required" });
        if (
          !/^[A-Za-z0-9._:-]{1,128}$/.test(threadId) ||
          url.searchParams.getAll("threadId").length !== 1 ||
          (url.searchParams.has("deviceId") &&
            (url.searchParams.get("deviceId") !== config.deviceId ||
              url.searchParams.getAll("deviceId").length !== 1))
        )
          return json(res, 400, { error: "invalid_history_request" });
        if (path.endsWith("/thread-stream-events"))
          return json(res, 200, { events: [] });
        if (path.endsWith("/thread-file-change-fallback"))
          return json(res, 200, { data: [] });
        const before = url.searchParams.get("beforeTurnId");
        const compact =
          path.endsWith("/thread-turn-page") &&
          url.searchParams.get("imagesOnly") === "1";
        const result = compact
          ? {
              thread: {
                id: threadId,
                turns: await images.gallery(threadId, before, phone.phoneId),
              },
            }
          : path.endsWith("/thread-live-state")
            ? await readThread(threadId)
            : await pages.read(threadId, before, phone.phoneId);
        if (!auth.authorized(req))
          return json(res, 401, { error: "phone_not_authorized" });
        if (
          result?.thread?.id !== threadId ||
          !Array.isArray(result.thread.turns)
        )
          return json(res, 503, { error: "native_history_unavailable" });
        const turns = result.thread.turns;
        if (!compact) images.remember(result.thread);
        if (path.endsWith("/thread-live-state"))
          {
            const window = trimThreadWindow(result);
            if (!window)
              return json(res, 503, { error: "native_history_unavailable" });
            return json(res, 200, {
              threadId,
              conversationState: { turns: window.turns },
              threadTurnStartIndex: window.start,
              ownerClientId: null,
              liveStateError: null,
              isInProgress: inProgressTurn(window.turns.at(-1)),
            });
          }
        const limit = Math.max(
          1,
          Math.min(50, Number(url.searchParams.get("limit")) || 10),
        );
        const indexed = before
          ? compact
            ? images.cursorIndex(threadId, before, phone.phoneId)
            : pages.cursorIndex(threadId, before, phone.phoneId)
          : undefined;
        const index = before
          ? indexed === undefined
            ? turns.findIndex((t) => t.id === before)
            : indexed
          : turns.length;
        if (index < 0)
          return json(res, 409, {
            error: compact
              ? "gallery_cursor_changed"
              : "history_cursor_changed",
          });
        const end = Math.max(0, index);
        const start = Math.max(0, end - limit);
        return json(res, 200, {
          result: {
            ...result,
            thread: { ...result.thread, turns: turns.slice(start, end) },
          },
          startTurnIndex: start,
          hasMoreOlder: start > 0,
        });
      }
      // Public Agent/admin access is forbidden even after phone authentication.
      if (
        path.startsWith("/_") ||
        path.startsWith("/phone-api/") ||
        path === "/codex-api/agent/ws"
      )
        return json(res, 404, { error: "not_found" });
      if (path.startsWith("/codex-api/") && !allowedAPI.has(path.slice(11)))
        return json(res, 403, {
          error: "feature_not_available",
          message:
            "This feature is outside the native Desktop companion scope.",
        });
      // Only upstream static assets, native RPC and explicitly allowed local preferences.
      if (
        !path.startsWith("/codex-api/") &&
        !["GET", "HEAD"].includes(req.method)
      )
        return json(res, 405, { error: "method_not_allowed" });
      upstream.app(req, res);
    } catch (e) {
      if (!res.headersSent)
        json(res, e.status || 400, {
          error: e.code || e.message || "invalid_request",
        });
      else res.destroy();
    }
  });
  const onRevoke = (id) => {
    pages?.revoke(id);
    reads?.invalidate?.();
    for (const [socket, entry] of sockets)
      if (entry.phoneId === id) socket.destroy();
    for (const [response, entry] of streams)
      if (entry.phoneId === id) response.destroy();
  };
  auth.listeners.add(onRevoke);
  server.on("upgrade", (req, socket, head) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname;
      const isLive = path === "/phone-api/live" && deviceQuery(url);
      const phone = auth.authorized(req);
      if (
        !phone ||
        (!isLive && path !== "/codex-api/ws") ||
        (req.headers.origin && req.headers.origin !== config.relay.endpoint)
      )
        return reject(socket);
      sockets.set(socket, { phoneId: phone.phoneId, req });
      if (isLive) {
        socket.once("close", () => sockets.delete(socket));
        return live.upgrade(req, socket, head);
      }
      const pageId = validPage(
        /(?:^|;\s*)codex_phone_page=([^;]+)/.exec(
          req.headers.cookie || "",
        )?.[1],
      );
      pageEpoch(phone.phoneId, pageId);
      socket.once("close", () => {
        sockets.delete(socket);
        pageEpoch(phone.phoneId, pageId, true);
      });
      virtual.emit("upgrade", req, socket, head);
    } catch {
      socket.end(
        "HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
    }
  });
  server.on("close", () => {
    live.close();
    pages?.close();
    auth.listeners.delete(onRevoke);
    clearInterval(authorizationTimer);
    ownedThreadReadCache?.close();
  });
  return {
    server,
    virtual,
    close() {
      live.close();
      pages?.close();
      clearInterval(authorizationTimer);
      ownedThreadReadCache?.close();
      auth.listeners.delete(onRevoke);
      for (const socket of sockets.keys()) socket.destroy();
      for (const response of streams.keys()) response.destroy();
      server.closeAllConnections();
      return server.listening
        ? new Promise((resolve) => server.close(resolve))
        : Promise.resolve();
    },
  };
}
export function createControl({ config, upstream, actions }) {
  const virtual = http.createServer();
  upstream.attachWebSocket(virtual);
  const seen = new Map();
  const upgrades = new Set();
  const server = http.createServer(async (req, res) => {
    const reply = (status, value) => {
      const response = controlResponse(
        config,
        req.headers["x-codex-control-nonce"],
        status,
        value,
      );
      res.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
        ...response.headers,
      });
      res.end(response.text);
    };
    try {
      const text = await bodyText(req);
      if (!verifyControlRequest(config, req, text, seen))
        return reply(401, { error: "local_administrator_required" });
      const name = new URL(req.url, "http://localhost").pathname.slice(1);
      if (
        !["status", "doctor", "pair", "phones", "revoke", "stop"].includes(name)
      )
        return reply(404, { error: "not_found" });
      if (
        !["status", "doctor", "phones"].includes(name) &&
        req.method !== "POST"
      )
        return reply(405, { error: "method_not_allowed" });
      reply(
        200,
        await actions(
          name,
          req.method === "POST" ? JSON.parse(text || "{}") : {},
        ),
      );
    } catch (e) {
      if (!res.headersSent) reply(400, { error: e.code || e.message });
      else res.destroy();
    }
  });
  server.on("upgrade", (req, socket, head) => {
    if (
      req.url !== "/codex-api/agent/ws" ||
      !equal(req.headers.authorization, "Bearer " + config.agentSecret)
    ) {
      socket.destroy();
      return;
    }
    upgrades.add(socket);
    socket.once("close", () => upgrades.delete(socket));
    virtual.emit("upgrade", req, socket, head);
  });
  server.closeOwnedSockets = () => {
    for (const socket of upgrades) socket.destroy();
  };
  return server;
}
