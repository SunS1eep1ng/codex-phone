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
  { ttlMs = defaultTtlMs, maxEntries = 32, now = Date.now } = {},
) {
  if (typeof readNative !== "function") throw Error("thread_read_function_required");
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1)
    throw Error("thread_read_cache_size_invalid");
  const values = new Map();
  const pending = new Map();
  let closed = false;
  let revision = 0;
  const revisions = new Map();

  const currentRevision = (threadId) =>
    `${revision}:${revisions.get(threadId) || 0}`;
  const remember = (threadId, value) => {
    values.delete(threadId);
    values.set(threadId, { value, until: now() + ttlMs });
    while (values.size > maxEntries)
      values.delete(values.keys().next().value);
  };

  const read = (threadId) => {
    if (!validThreadId(threadId))
      return Promise.reject(Object.assign(Error("thread_id_invalid"), { status: 400 }));
    if (closed)
      return Promise.reject(Object.assign(Error("gateway_closed"), { status: 503 }));
    const hit = values.get(threadId);
    if (hit && hit.until > now()) {
      values.delete(threadId);
      values.set(threadId, hit);
      return Promise.resolve(hit.value);
    }
    if (hit) values.delete(threadId);
    const token = currentRevision(threadId);
    const active = pending.get(threadId);
    if (active?.token === token) return active.promise;
    const task = Promise.resolve()
      .then(() => readNative(threadId))
      .then((value) => {
        if (!closed && token === currentRevision(threadId))
          remember(threadId, value);
        return value;
      })
      .finally(() => {
        if (pending.get(threadId)?.promise === task) pending.delete(threadId);
      });
    pending.set(threadId, { token, promise: task });
    return task;
  };

  return {
    read,
    invalidate(threadId) {
      if (threadId === undefined) {
        revision++;
        values.clear();
      } else {
        revisions.set(threadId, (revisions.get(threadId) || 0) + 1);
        values.delete(threadId);
        if (revisions.size > maxEntries * 4)
          for (const key of revisions.keys()) {
            if (pending.has(key) || values.has(key)) continue;
            revisions.delete(key);
            if (revisions.size <= maxEntries * 2) break;
          }
      }
    },
    close() {
      closed = true;
      revision++;
      values.clear();
    },
    get size() {
      return values.size;
    },
  };
}
