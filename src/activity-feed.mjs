const pageSize = 40;
const validId = (id) =>
  typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id);
const validCursor = (cursor) =>
  typeof cursor === "string" &&
  cursor.length > 0 &&
  cursor.length <= 2048 &&
  !/[\u0000-\u001f\u007f\ufffd]/.test(cursor) &&
  cursor.trim().length > 0;

export function parseActivityQuery(params, deviceId) {
  const invalid = { status: 400, error: "invalid_activity_query" };
  for (const key of params.keys())
    if (key !== "deviceId" && key !== "cursor") return invalid;
  if (
    params.getAll("deviceId").length > 1 ||
    params.getAll("cursor").length > 1
  )
    return invalid;
  if (params.has("deviceId") && params.get("deviceId") !== deviceId)
    return { status: 409, error: "wrong_computer" };
  const cursor = params.get("cursor");
  return cursor === null || validCursor(cursor) ? { cursor } : invalid;
}

function hiddenThread(thread) {
  const source = thread.source;
  const kinds =
    typeof source === "object" && source
      ? [...Object.keys(source), source.type, source.kind]
      : [source];
  return (
    thread.ephemeral === true ||
    thread.archived === true ||
    [...kinds, thread.sourceKind].some(
      (value) => typeof value === "string" && /^sub[_-]?agent/i.test(value),
    )
  );
}

function title(thread) {
  for (const field of ["name", "title", "preview"]) {
    if (typeof thread[field] !== "string") continue;
    const first = thread[field].trim().split(/[\r\n]/, 1)[0];
    if (first)
      return Array.from(first.slice(0, 320))
        .slice(0, field === "preview" ? 72 : 160)
        .join("");
  }
  return "";
}

function projectName(cwd) {
  if (typeof cwd !== "string") return "";
  const name = cwd
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .at(-1);
  return /^[A-Za-z]:$/.test(name) ? "" : name;
}

function compactStatus(status) {
  const type = typeof status === "string" ? status : status?.type;
  if (typeof type !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/i.test(type))
    return null;
  if (typeof status === "string") return type;
  const activeFlags = Array.isArray(status.activeFlags)
    ? status.activeFlags.filter(
        (flag) => flag === "waitingOnApproval" || flag === "waitingOnUserInput",
      )
    : [];
  return { type, activeFlags };
}

function compactThread(thread) {
  const status = compactStatus(thread.status);
  const timestamp = thread.updatedAt ?? thread.createdAt;
  const lastTurn = Array.isArray(thread.turns) ? thread.turns.at(-1) : null;
  return {
    id: thread.id,
    name: title(thread),
    project: projectName(thread.cwd),
    updatedAt:
      Number.isFinite(timestamp) && timestamp > 0
        ? Math.floor(timestamp >= 1e12 ? timestamp / 1000 : timestamp)
        : 0,
    status,
    inProgress:
      thread.inProgress === true ||
      [status?.type ?? status, thread.turnStatus, lastTurn?.status].some(
        (value) =>
          value === "active" ||
          value === "inProgress" ||
          value === "in_progress",
      ),
    hasUnreadTurn: thread.hasUnreadTurn === true,
  };
}

// Only the first page carries the global pending-request snapshot. Keep it
// when appending pages, as a request can refer to an older conversation.
export function compactActivityPage(list, requests, paginated = false) {
  if (!Array.isArray(list?.data)) throw Error("activity_unavailable");
  const data = [],
    hidden = new Set(),
    pending = [];
  for (const thread of list.data.slice(0, pageSize)) {
    if (!validId(thread?.id)) continue;
    if (hiddenThread(thread)) hidden.add(thread.id);
    else data.push(compactThread(thread));
  }
  const rows = Array.isArray(requests) ? requests : requests?.data;
  if (!paginated && Array.isArray(rows)) {
    for (const row of rows) {
      const params = row?.params;
      const conversationId =
        row?.conversationId ??
        row?.conversation_id ??
        params?.threadId ??
        params?.thread_id ??
        params?.conversationId ??
        params?.conversation_id;
      if (
        validId(conversationId) &&
        !hidden.has(conversationId) &&
        typeof row.method === "string" &&
        /^[A-Za-z][A-Za-z0-9_/-]{0,127}$/.test(row.method)
      )
        pending.push({ conversationId, method: row.method });
    }
  }
  return {
    data,
    nextCursor: validCursor(list.nextCursor) ? list.nextCursor : null,
    pending,
    pendingUnavailable: !paginated && !Array.isArray(rows),
  };
}

export async function loadActivityFeed(nativeRPC, cursor = null) {
  const rpc = async (method, params) => nativeRPC(method, params);
  const [list, requests] = await Promise.allSettled([
    rpc("thread/list", {
      archived: false,
      limit: pageSize,
      sortKey: "updated_at",
      modelProviders: [],
      cursor,
    }),
    cursor === null
      ? rpc("codex-web/local/server-requests/pending", null)
      : null,
  ]);
  return compactActivityPage(list.value, requests.value, cursor !== null);
}
