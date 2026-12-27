import { lstat, open } from "node:fs/promises";
import { isAbsolute, extname } from "node:path";
import { pipeline } from "node:stream/promises";

const types = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
]);

// Keep the turn IDs so older Android builds and the full-history pagination
// contract use the same cursor. Omit all text, tool calls and model metadata.
export function galleryTurns(turns) {
  return turns.map(({ id, items }) => {
    const media = [];
    for (const item of items || []) {
      if (
        ["imageGeneration", "image_generation"].includes(item?.type) &&
        typeof item.result === "string"
      ) {
        media.push({ type: item.type, result: item.result });
      } else if (item?.type === "userMessage" && Array.isArray(item.content)) {
        const content = [];
        for (const part of item.content) {
          if (part?.type === "localImage" && typeof part.path === "string")
            content.push({ type: part.type, path: part.path });
          if (part?.type === "image" && typeof part.url === "string")
            content.push({ type: part.type, url: part.url });
        }
        if (content.length) media.push({ type: item.type, content });
      }
    }
    return { id, items: media };
  });
}
const matches = (b, type) => {
  if (type === "image/png")
    return b.toString("hex", 0, 8) === "89504e470d0a1a0a";
  if (type === "image/jpeg")
    return b[0] === 255 && b[1] === 216 && b[2] === 255;
  if (type === "image/gif") return /^GIF8[79]a/.test(b.toString("latin1"));
  return (
    b.toString("latin1", 0, 4) === "RIFF" &&
    b.toString("latin1", 8, 12) === "WEBP"
  );
};

// The upstream agent only accepts 8 MiB and checks the most recent ten turns.
// The gateway runs on the same PC. Keep only a short-lived set of actual user
// attachments from the complete native thread, never the messages or pixels.
export function createThreadImages(deviceId, readThread) {
  const recent = new Map();
  const pending = new Map();
  // A message thumbnail can arrive while the gallery is opening. Both need
  // the same native snapshot, but neither needs to keep the full history.
  function readOnce(threadId) {
    if (!pending.has(threadId))
      pending.set(
        threadId,
        Promise.resolve()
          .then(() => readThread(threadId))
          .then(({ thread }) => {
            if (thread?.id !== threadId || !Array.isArray(thread.turns))
              throw Error("wrong_history");
            const paths = remember(thread);
            return { thread, paths };
          })
          .finally(() => pending.delete(threadId)),
      );
    return pending.get(threadId);
  }
  // Opening the gallery always reads the latest Desktop history. Only subsequent
  // pages of the same scan can reuse this small in-memory index.
  const scans = new Map();
  async function gallery(threadId, before, phoneId) {
    const key = JSON.stringify([phoneId, threadId]);
    const cache = scans.get(key);
    if (
      before &&
      cache?.until > Date.now() &&
      cache.turnIds?.has(before)
    )
      return cache.turns;
    scans.delete(key);
    // Reopening the gallery begins a new scan. Use the shared cache for the
    // first scan, then explicitly refresh later head scans so new uploads are
    // shown without waiting for the read-cache TTL.
    if (cache && (!before || !cache.turnIds?.has(before)))
      readThread.invalidate?.(threadId);
    const { thread } = await readOnce(threadId);
    const turns = galleryTurns(thread.turns);
    // Only keep an index of small references between pages.
    if (
      turns.length <= 20000 &&
      !turns.some((t) =>
        t.items.some(
          (i) =>
            (i.result && !i.result.startsWith("/codex-local-image?")) ||
            i.content?.some(
              (p) => p.url && !p.url.startsWith("/codex-local-image?"),
            ),
        ),
      ) &&
      Buffer.byteLength(JSON.stringify(turns)) <= 1024 * 1024
    ) {
      const record = {
        turns,
        // Keep cursor membership separate from the compact rows. This avoids
        // rescanning every retained turn for each gallery page request.
        turnIndex: new Map(),
        until: Date.now() + 60000,
      };
      for (const [index, turn] of turns.entries()) {
        const id = turn?.id;
        if (typeof id === "string" && !record.turnIndex.has(id))
          record.turnIndex.set(id, index);
      }
      record.turnIds = record.turnIndex;
      scans.set(key, record);
      if (scans.size > 4) scans.delete(scans.keys().next().value);
      setTimeout(() => {
        if (scans.get(key) === record) scans.delete(key);
      }, 60000).unref();
    }
    return turns;
  }
  function cursorIndex(threadId, before, phoneId) {
    const record = scans.get(JSON.stringify([phoneId, threadId]));
    if (!record || record.until <= Date.now() || !record.turnIndex) return;
    return record.turnIndex.has(before) ? record.turnIndex.get(before) : -1;
  }
  function remember(thread) {
    if (!thread?.id || !Array.isArray(thread.turns)) return;
    const paths = new Set();
    for (const turn of thread.turns) {
      for (const item of turn.items || []) {
        if (item?.type !== "userMessage" || !Array.isArray(item.content))
          continue;
        for (const part of item.content)
          if (part?.type === "localImage" && typeof part.path === "string")
            paths.add(part.path);
      }
    }
    recent.delete(thread.id);
    recent.set(thread.id, { paths, expires: Date.now() + 60000 });
    if (recent.size > 16) recent.delete(recent.keys().next().value);
    return paths;
  }
  async function known(threadId, path) {
    const hit = recent.get(threadId);
    if (hit?.expires > Date.now() && hit.paths.has(path)) return true;
    return (await readOnce(threadId)).paths.has(path);
  }
  async function serve(url, res, authorized) {
    const q = url.searchParams;
    if (url.pathname !== "/codex-local-image" || q.get("source") !== "desktop")
      return false;
    const fail = (status) => {
      if (!res.destroyed && !res.headersSent)
        res.writeHead(status, { "Cache-Control": "no-store" }).end();
      return true;
    };
    const threadId = q.get("threadId"),
      path = q.get("path");
    if (
      !threadId ||
      !/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(threadId) ||
      q.get("deviceId") !== deviceId ||
      !path ||
      path.length > 8192 ||
      ["path", "deviceId", "threadId", "source"].some(
        (k) => q.getAll(k).length !== 1,
      )
    )
      return fail(400);
    const type = types.get(extname(path).toLowerCase());
    if (!type) return false;
    if (!isAbsolute(path) || /^(?:\\\\|\/\/)|[\x00-\x1f]/.test(path))
      return fail(403);
    let file;
    try {
      // Leave non-attachment markdown images to the existing upstream verifier.
      if (!(await known(threadId, path))) return false;
      if (res.destroyed || !authorized()) return fail(401);
      const stat = await lstat(path);
      if (!stat.isFile() || stat.nlink !== 1) return fail(403);
      file = await open(path, "r");
      const current = await file.stat();
      if (
        !current.isFile() ||
        current.dev !== stat.dev ||
        current.ino !== stat.ino
      )
        return fail(403);
      if (current.size > 16 * 1024 * 1024) return fail(413);
      const header = Buffer.alloc(12);
      if (
        (await file.read(header, 0, 12, 0)).bytesRead !== 12 ||
        !matches(header, type)
      )
        return fail(415);
      if (res.destroyed || !authorized()) return fail(401);
      res.writeHead(200, {
        "Content-Type": type,
        "Content-Length": current.size,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
      });
      await pipeline(
        file.createReadStream({ start: 0, end: current.size - 1 }),
        res,
      );
      return true;
    } catch (error) {
      if (res.headersSent) res.destroy();
      return fail(error.code === "ENOENT" ? 404 : 503);
    } finally {
      await file?.close().catch(() => {});
    }
  }
  return { remember, serve, gallery, cursorIndex };
}
