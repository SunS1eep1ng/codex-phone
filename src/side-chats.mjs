import { compactActivityPage } from "./activity-feed.mjs";

const validId = (id) =>
  typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id);
const validCursor = (value) =>
  typeof value === "string" &&
  value.length <= 2048 &&
  value.trim().length > 0 &&
  !/[\u0000-\u001f\u007f\ufffd]/.test(value);

export function parseSideChatQuery(params, deviceId) {
  const invalid = { status: 400, error: "invalid_side_chat_query" };
  for (const key of params.keys())
    if (!["deviceId", "threadId", "cursor"].includes(key)) return invalid;
  const device = params.get("deviceId"),
    threadId = params.get("threadId"),
    cursor = params.get("cursor");
  if (
    params.getAll("deviceId").length !== 1 ||
    params.getAll("threadId").length !== 1 ||
    params.getAll("cursor").length > 1 ||
    !validId(device) ||
    !validId(threadId) ||
    (cursor !== null && !validCursor(cursor))
  )
    return invalid;
  if (device !== deviceId) return { status: 409, error: "wrong_computer" };
  return { threadId, cursor };
}

function summary(thread) {
  if (
    /^sub[_-]?agent/i.test(thread.threadSource) ||
    thread.parentThreadId != null
  )
    return null;
  // Reuse the activity view's title limits, visibility rules and time units.
  const [row] = compactActivityPage({ data: [thread] }, []).data;
  if (!row) return null;
  const { id, name, updatedAt, inProgress } = row;
  const canAcceptDirectInput =
    typeof thread.canAcceptDirectInput === "boolean"
      ? thread.canAcceptDirectInput
      : null;
  return { id, name, canAcceptDirectInput, updatedAt, inProgress };
}

function attachment(thread) {
  if (!validId(thread?.id)) throw Error("side_chats_unavailable");
  // Older servers can ignore unknown list filters. Never infer ownership from
  // forkedFromId, a subagent's parentThreadId, titles or matching directories.
  if (thread.attachedToThreadId === undefined)
    throw Error("side_chats_unsupported");
  return thread.attachedToThreadId;
}

export async function loadSideChats(nativeRPC, threadId, cursor = null) {
  if (!validId(threadId) || (cursor !== null && !validCursor(cursor)))
    throw Error("side_chats_unavailable");
  const rpc = async (method, params) => {
    try {
      return await nativeRPC(method, params);
    } catch (err) {
      if (err?.code === -32601 || err?.code === -32602)
        throw Error("side_chats_unsupported");
      throw Error("side_chats_unavailable");
    }
  };
  const read = await rpc("thread/read", { threadId, includeTurns: false });
  if (read?.thread?.id !== threadId) throw Error("side_chats_unavailable");
  const owner = attachment(read.thread);
  const current = summary(read.thread);
  if (!current || owner === threadId || (owner !== null && !validId(owner)))
    throw Error("side_chats_unavailable");
  const parentId = owner ?? threadId;
  const list = await rpc("thread/list", {
    attachedToThreadId: parentId,
    // Match visible Desktop history, including chats attached before a login change.
    currentAccountOnly: false,
    archived: false,
    modelProviders: [],
    sortKey: "updated_at",
    limit: 40,
    cursor,
  });
  if (!Array.isArray(list?.data) || list.data.length > 40)
    throw Error("side_chats_unavailable");
  const nextCursor = list.nextCursor ?? null;
  if (
    nextCursor !== null &&
    (!validCursor(nextCursor) || nextCursor === cursor)
  )
    throw Error("side_chats_unavailable");
  const rows = new Map();
  for (const thread of list.data) {
    const attached = attachment(thread);
    if (attached === null) throw Error("side_chats_unsupported");
    if (attached !== parentId || thread.id === parentId)
      throw Error("side_chats_unavailable");
    const row = summary(thread);
    if (row && !rows.has(row.id)) rows.set(row.id, row);
  }
  const { id, name, canAcceptDirectInput } = current;
  return {
    parentId,
    current: { id, name, canAcceptDirectInput },
    data: [...rows.values()],
    nextCursor,
  };
}
