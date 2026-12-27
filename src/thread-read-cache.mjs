const defaultTtlMs = 3000;

function validThreadId(threadId) {
  return typeof threadId === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(threadId);
}

/**
 * Short-lived, process-local cache for the expensive canonical thread/read.
 * A pending read is shared even when the TTL cache has not been populated yet.
 */
export function createThreadReadCache(
  readNative,
  { ttlMs = defaultTtlMs, now = Date.now } = {},
) {
  if (typeof readNative !== "function") throw Error("thread_read_function_required");
  const values = new Map();
  const pending = new Map();
  let closed = false;

  const read = (threadId) => {
    if (!validThreadId(threadId))
      return Promise.reject(Object.assign(Error("thread_id_invalid"), { status: 400 }));
    if (closed)
      return Promise.reject(Object.assign(Error("gateway_closed"), { status: 503 }));
    const hit = values.get(threadId);
    if (hit && hit.until > now()) return Promise.resolve(hit.value);
    if (hit) values.delete(threadId);
    const active = pending.get(threadId);
    if (active) return active;
    const task = Promise.resolve()
      .then(() => readNative(threadId))
      .then((value) => {
        if (!closed) values.set(threadId, { value, until: now() + ttlMs });
        return value;
      })
      .finally(() => pending.delete(threadId));
    pending.set(threadId, task);
    return task;
  };

  return {
    read,
    invalidate(threadId) {
      if (threadId === undefined) values.clear();
      else values.delete(threadId);
    },
    close() {
      closed = true;
      values.clear();
    },
    get size() {
      return values.size;
    },
  };
}
