// Native reads return the whole thread. Reuse a snapshot only for a known
// cursor of the same phone and conversation. Head and live reads stay fresh.
const ttl = 20000;
const maxSnapshots = 4;

// Estimate the retained JSON data without serializing another full copy of a
// long history. Stop counting as soon as a large inline attachment exceeds it.
function fits(result) {
  let remaining = 8 * 1024 * 1024;
  function visit(value, depth) {
    remaining -= 32;
    if (remaining < 0 || depth > 64) return false;
    if (typeof value === "string") return (remaining -= value.length * 2) >= 0;
    if (!value || typeof value !== "object") return true;
    if (Array.isArray(value)) {
      for (const item of value) if (!visit(item, depth + 1)) return false;
      return true;
    }
    for (const key in value) {
      remaining -= key.length * 2;
      if (!visit(value[key], depth + 1)) return false;
    }
    return true;
  }
  return visit(result, 0);
}

export function createHistoryPages(readThread, events) {
  const snapshots = new Map();
  let closed = false;
  function drop(key) {
    clearTimeout(snapshots.get(key)?.timer);
    snapshots.delete(key);
  }
  function reset() {
    for (const key of snapshots.keys()) drop(key);
    readThread.invalidate?.();
  }
  function observe(event) {
    const payload = event?.payload;
    const p = event?.kind === "notification" ? payload?.params : payload;
    const method = event?.kind === "notification" ? payload?.method : event?.kind;
    // Item deltas and status updates do not alter the turn list used by the
    // pagination snapshot. Invalidate only events that can add, remove, or
    // complete a turn. A conversation-state callback is a full native
    // snapshot signal and remains conservative for older Desktop builds.
    const structural =
      method === "turn/started" ||
      method === "turn/completed" ||
      method === "turn/failed" ||
      event?.kind === "turnCompleted" ||
      event?.kind === "conversationState";
    if (!structural) return;
    const id =
      p?.threadId ?? p?.conversationId ?? p?.thread?.id ?? p?.params?.threadId;
    for (const [key, entry] of snapshots)
      if (!id || entry.threadId === id) drop(key);
    readThread.invalidate?.(id);
  }
  events?.on("event", observe);
  events?.on("disconnect", reset);
  events?.on("ready", reset);
  return {
    async read(threadId, beforeTurnId, phoneId) {
      if (closed) throw Object.assign(Error("gateway_closed"), { status: 503 });
      const key = JSON.stringify([phoneId, threadId]);
      const hit = snapshots.get(key);
      if (beforeTurnId && hit?.until > Date.now() && hit.turnIds?.has(beforeTurnId))
        return hit.result;
      drop(key);
      // A head request starts a new pagination scan. If the caller exposes the
      // shared read-cache invalidator, bypass its short TTL so a newly added
      // turn is visible immediately. Cursor pages continue to reuse the scan.
      if (!beforeTurnId || hit) readThread.invalidate?.(threadId);
      // Reserve before awaiting Desktop. A later head read, invalidation or
      // revocation removes this exact slot, so a late RPC cannot refill it.
      const entry = { threadId, phoneId };
      if (phoneId) {
        if (snapshots.size >= maxSnapshots) drop(snapshots.keys().next().value);
        snapshots.set(key, entry);
      }
      try {
        const result = await readThread(threadId);
        if (
          result?.thread?.id !== threadId ||
          !Array.isArray(result.thread.turns)
        )
          throw Object.assign(Error("native_history_unavailable"), {
            status: 503,
          });
        if (snapshots.get(key) === entry && fits(result)) {
          entry.result = result;
          // Cursor membership is checked on every page request. Keep an index
          // alongside the snapshot so that a page hit stays O(1) for long
          // histories and malformed/duplicate ids remain harmless.
          entry.turnIndex = new Map();
          for (const [index, turn] of result.thread.turns.entries()) {
            const id = turn?.id;
            if (typeof id === "string" && !entry.turnIndex.has(id))
              entry.turnIndex.set(id, index);
          }
          entry.turnIds = entry.turnIndex;
          entry.until = Date.now() + ttl;
          entry.timer = setTimeout(() => drop(key), ttl).unref();
        }
        return result;
      } finally {
        if (!entry.result && snapshots.get(key) === entry) drop(key);
      }
    },
    cursorIndex(threadId, beforeTurnId, phoneId) {
      const key = JSON.stringify([phoneId, threadId]);
      const entry = snapshots.get(key);
      if (!entry || entry.until <= Date.now() || !entry.turnIndex) return;
      return entry.turnIndex.has(beforeTurnId)
        ? entry.turnIndex.get(beforeTurnId)
        : -1;
    },
    revoke(phoneId) {
      for (const [key, entry] of snapshots)
        if (entry.phoneId === phoneId) drop(key);
    },
    close() {
      closed = true;
      events?.off("event", observe);
      events?.off("disconnect", reset);
      events?.off("ready", reset);
      reset();
    },
  };
}
