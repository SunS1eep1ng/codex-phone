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
  const cacheTurn = async (turn) => {
    if (!window.crypto?.subtle || typeof TextEncoder !== "function") return null;
    const bytes = new TextEncoder().encode(JSON.stringify(turn));
    const buffer = await window.crypto.subtle.digest("SHA-256", bytes);
    const digest = [...new Uint8Array(buffer)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    return { id: turn.id, digest, turn };
  };
  const deviceId = () => {
    try {
      const parts = (window.location?.hash || "").split("?")[0].split("/");
      const id =
        parts[1] === "device"
          ? decodeURIComponent(parts[2] || "")
          : window.localStorage?.getItem("codexapp.activeDeviceId");
      return validId(id) && /^[a-z0-9]/i.test(id) ? id : "";
    } catch {
      // A malformed route or unavailable storage leaves the original RPC intact.
      return "";
    }
  };
  const rpcRequest = async (input, init) => {
    try {
      const request = new Request(input, init);
      if (request.method.toUpperCase() !== "POST") return null;
      const url = new URL(request.url, window.location?.href || location.href);
      if (url.pathname !== "/codex-api/rpc") return null;
      // Capture the route before reading the body yields to a device switch.
      const device = deviceId();
      if (!device) return null;
      const body = JSON.parse(await request.clone().text());
      if (!["thread/read", "thread/resume"].includes(body?.method)) return null;
      if (body.deviceId !== undefined && body.deviceId !== device) return null;
      const threadId = body?.params?.threadId;
      if (!validId(threadId)) return null;
      const key = JSON.stringify([device, threadId]);
      return { request, device, threadId, key };
    } catch {
      return null;
    }
  };
  const remember = async ({ key, threadId }, response) => {
    if (!response?.ok) return;
    try {
      const body = await response.clone().json();
      const result = body?.result && typeof body.result === "object" ? body.result : body;
      const thread = result?.thread;
      if (thread?.id !== threadId || !Array.isArray(thread.turns)) return;
      const turns = [];
      for (const turn of thread.turns) {
        const item = await cacheTurn(turn);
        if (!item) return;
        turns.push(item);
      }
      touch(key, {
        start: Number.isSafeInteger(result.threadTurnStartIndex)
          ? result.threadTurnStartIndex
          : 0,
        turns,
      });
    } catch {
      /* A non-JSON or malformed response remains an ordinary fetch result. */
    }
  };
  const fallback = async (input, init, info) => {
    const response = await originalFetch(input, init);
    if (!disabled) await remember(info, response);
    return response;
  };
  const merge = async (entry, payload) => {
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
    const oldById = new Map(entry.turns.map((item) => [item.id, item]));
    const turns = await Promise.all(
      ids.map((id, index) => {
        // Only an omitted turn is unchanged. Edits can keep the same ID.
        if (!changedByIndex.has(index)) return oldById.get(id);
        const turn = changedByIndex.get(index);
        return turn && turn.id === id ? cacheTurn(turn) : null;
      }),
    );
    if (turns.some((item) => !item)) return null;
    return {
      turns,
      result: {
        ...result,
        thread: { ...thread, turns: turns.map((item) => item.turn) },
        threadTurnStartIndex: payload.threadTurnStartIndex,
      },
    };
  };
  const diff = async (info, entry) => {
    if (!entry.turns.length) return null;
    const turns = entry.turns.map(({ id, digest }) => ({ id, digest }));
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
          deviceId: info.device,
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
      if (
        (payload.deviceId !== undefined && payload.deviceId !== info.device) ||
        (payload.threadId !== undefined && payload.threadId !== info.threadId) ||
        payload.result?.thread?.id !== info.threadId
      )
        return null;
      const merged = await merge(entry, payload);
      if (!merged) return null;
      const { result } = merged;
      touch(info.key, { start: result.threadTurnStartIndex, turns: merged.turns });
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
    if (!info || disabled) return originalFetch(input, init);
    const entry = entries.get(info.key);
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
