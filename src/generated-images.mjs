import { lstat, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const historyMethods = new Set([
  "thread/read",
  "thread/resume",
  "thread/rollback",
]);
const defaultDirectory = join(homedir(), ".codex", "generated_images");

// Resolve only Desktop's own per-thread PNGs. Never take a directory or
// filename from user messages, query parameters or a model-generated path.
export async function generatedImageIndex(
  method,
  params,
  directory = defaultDirectory,
) {
  const threadId = params?.threadId;
  if (
    !historyMethods.has(method) ||
    (method === "thread/read" && params?.includeTurns === false) ||
    typeof threadId !== "string" ||
    !uuid.test(threadId)
  )
    return null;
  const folder = join(directory, threadId);
  try {
    if (
      !(await lstat(folder)).isDirectory() ||
      !(await lstat(directory)).isDirectory()
    )
      return null;
    const names = (await readdir(folder, { withFileTypes: true })).filter(
      (entry) =>
        entry.isFile() &&
        entry.name.startsWith("exec-") &&
        entry.name.endsWith(".png") &&
        uuid.test(entry.name.slice(5, -4)),
    );
    const files = {};
    for (let offset = 0; offset < names.length; offset += 16) {
      await Promise.all(
        names.slice(offset, offset + 16).map(async ({ name }) => {
          const file = join(folder, name);
          const info = await lstat(file).catch(() => null);
          if (!info?.isFile() || info.size < 8 || info.nlink !== 1) return;
          const url =
            "/codex-local-image?source=server&path=" + encodeURIComponent(file);
          files[name.slice(0, -4)] = { url, size: info.size };
        }),
      );
    }
    return Object.keys(files).length ? { threadId, files } : null;
  } catch {
    // A different storage layout must keep its original inline data.
    return null;
  }
}

// Runs in the renderer, before CDP serializes a single large WebSocket frame.
// Preserve every turn and the native result. Only the phone copy gets links.
export function linkGeneratedImages(result, index) {
  const thread = result?.thread;
  if (!index || thread?.id !== index.threadId || !Array.isArray(thread.turns))
    return result;
  const turns = thread.turns.map((turn) => {
    if (!Array.isArray(turn?.items)) return turn;
    const items = turn.items.map((item) => {
      if (item?.type !== "imageGeneration" && item?.type !== "image_generation")
        return item;
      const text = item.result;
      if (typeof text !== "string" || !Object.hasOwn(index.files, item.id))
        return item;
      const file = index.files[item.id];
      const offset = text.startsWith("data:image/png;base64,") ? 22 : 0;
      if (!text.startsWith("iVBORw0KGgo", offset)) return item;
      const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
      if (((text.length - offset) * 3) / 4 - padding !== file.size) return item;
      return { ...item, result: file.url };
    });
    return { ...turn, items };
  });
  return { ...result, thread: { ...thread, turns } };
}

export function imageHistorySource(expression, index) {
  if (!index) return expression;
  return (
    "(" +
    expression +
    ").then(result => (" +
    linkGeneratedImages.toString() +
    ")(result," +
    JSON.stringify(index) +
    "))"
  );
}
