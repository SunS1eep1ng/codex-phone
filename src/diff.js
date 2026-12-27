// Transparent incremental thread/read and thread/resume fetch adapter.
// It is intentionally a document-local cache. No thread content is persisted.
(() => {
  if (typeof window === "undefined" || typeof window.fetch !== "function") return;
  if (window.codexPhoneThreadDiff) return;

  const originalFetch = window.fetch.bind(window);
  const entries = new Map();
  const maxEntries = 8;
  const timeoutMs = 2500;
  let disabled = false;

  const validId = (value) =>
    typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
  const touch = (key, value) => {
    entries.delete(key);
    entries.set(key, value);
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
  };
  const hash = async (value) => {
    if (!window.crypto?.subtle || typeof TextEncoder !== "function") return null;
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const digest = await window.crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  };
  const deviceId = () => {
    try {
      const stored = window.localStorage?.getItem("codexapp.activeDeviceId");
      if (validId(stored)) return stored;
    } catch {
      /* Storage is optional in a WebView. */
    }
    const match = String(window.location?.hash || "").match(
      /^#\/device\/([^/?#]+)/,
    );
    try {
      const decoded = match && decodeURIComponent(match[1]);
      return validId(decoded) ? decoded : "";
    } catch {
      return "";
    }
  };
  const rpcRequest = async (input, init) => {
    try {
      const request = new Request(input, init);
      if (request.method.toUpperCase() !== "POST") return null;
      const url = new URL(request.url, window.location?.href || location.href);
      if (url.pathname !== "/codex-api/rpc") return null;
      const body = JSON.parse(await request.clone().text());
      if (!["thread/read", "thread/resume"].includes(body?.method)) return null;
      const threadId = body?.params?.threadId;
      if (!validId(threadId)) return null;
      return { request, body, threadId };
    } catch {
      return null;
    }
  };
  const remember = async (threadId, response) => {
    if (!response?.ok) return;
    try {
      const body = await response.clone().json();
      const result = body?.result && typeof body.result === "object" ? body.result : body;
      const thread = result?.thread;
      if (thread?.id !== threadId || !Array.isArray(thread.turns)) return;
      const turns = [];
      for (const turn of thread.turns) {
        const digest = await hash(turn);
        if (!digest) return;
        turns.push({ id: turn?.id, digest, turn });
      }
      touch(threadId, {
        result,
        start: Number.isSafeInteger(result.threadTurnStartIndex)
          ? result.threadTurnStartIndex
          : 0,
        turns,
      });
    } catch {
      /* A non-JSON or malformed response remains an ordinary fetch result. */
    }
  };
  const fallback = async (input, init, info = null) => {
    const response = await originalFetch(input, init);
    if (info) await remember(info.threadId, response);
    return response;
  };
  const merge = (entry, payload) => {
    const result = payload?.result;
    const thread = result?.thread;
    const ids = payload?.windowTurnIds;
    const changed = payload?.changedTurns;
    if (
      !result ||
      !thread ||
      !Array.isArray(ids) ||
      !Array.isArray(changed) ||
      !Number.isSafeInteger(payload.threadTurnStartIndex)
    )
      return null;
    const changedByIndex = new Map(
      changed.map((item) => [item?.index, item?.turn]),
    );
    const oldById = new Map(entry.turns.map((item) => [item.id, item.turn]));
    const turns = [];
    for (let index = 0; index < ids.length; index++) {
      const id = ids[index];
      const turn = changedByIndex.has(index)
        ? changedByIndex.get(index)
        : oldById.get(id);
      if (!turn || turn.id !== id) return null;
      turns.push(turn);
    }
    return {
      ...result,
      thread: { ...thread, turns },
      threadTurnStartIndex: payload.threadTurnStartIndex,
    };
  };
  const diff = async (info, entry) => {
    const id = deviceId();
    if (!id || !entry.turns.length) return null;
    const turns = entry.turns.map(({ id: turnId, digest }) => ({ id: turnId, digest }));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const abort = () => controller.abort();
    info.request.signal?.addEventListener("abort", abort, { once: true });
    try {
      const response = await originalFetch("/phone-api/thread-diff", {
        method: "POST",
        credentials: info.request.credentials || "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          deviceId: id,
          threadId: info.threadId,
          baseTurnStartIndex: entry.start,
          turns,
        }),
        signal: controller.signal,
      });
      if (response.status === 404) {
        disabled = true;
        return null;
      }
      if (!response.ok) return null;
      const payload = await response.json();
      const result = merge(entry, payload);
      if (!result) return null;
      touch(info.threadId, {
        result,
        start: result.threadTurnStartIndex || 0,
        turns: await Promise.all(
          result.thread.turns.map(async (turn) => ({
            id: turn.id,
            digest: await hash(turn),
            turn,
          })),
        ),
      });
      return new Response(JSON.stringify({ result }), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      info.request.signal?.removeEventListener("abort", abort);
    }
  };
  window.fetch = async function patchedThreadFetch(input, init) {
    const info = await rpcRequest(input, init);
    if (!info) return originalFetch(input, init);
    if (disabled) return fallback(input, init, info);
    const entry = entries.get(info.threadId);
    if (!entry) return fallback(input, init, info);
    const response = await diff(info, entry);
    return response || fallback(input, init, info);
  };
  window.codexPhoneThreadDiff = {
    get disabled() {
      return disabled;
    },
    clear() {
      entries.clear();
      disabled = false;
    },
    size() {
      return entries.size;
    },
  };
})();
