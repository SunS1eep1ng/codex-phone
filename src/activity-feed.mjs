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

const terminal = (status) => status === "completed" || status === "failed";
const activityResultAt = Symbol("activityResultAt");
const active = (status) =>
  ["active", "inProgress", "in_progress"].includes(status?.type ?? status);
const millis = (time) =>
  Number.isFinite(time) && time > 0 ? (time >= 1e12 ? time : time * 1000) : 0;

// thread/list usually omits turns. Remember only explicit native outcomes for
// this driver session. Silence, disappearing rows and active -> idle transitions
// are not evidence of success. Never retain turn items or fetch histories here.
export function trackActivityTurns(driver, now = Date.now) {
  const turns = new Map();
  const reset = () => turns.clear();
  function observe(event) {
    const notification = event?.kind === "notification";
    const method = notification ? event.payload?.method : null;
    const params = notification ? event.payload?.params : event?.payload;
    const id = params?.threadId;
    if (!validId(id)) return;
    const previous = turns.get(id);
    if (
      (method === "thread/status/changed" && active(params.status)) ||
      (event.kind === "conversationState" &&
        (params.active === true ||
          active(params.runtimeStatus) ||
          millis(params.updatedAt) > previous?.at))
    ) {
      if (previous?.status) turns.delete(id);
      return;
    }
    if (method !== "turn/started" && method !== "turn/completed") return;
    const turn = params.turn;
    const pending = method === "turn/started";
    if (!pending && previous?.pending && previous.turnId !== turn?.id) return;
    if (
      !pending &&
      previous?.status &&
      previous.turnId === turn?.id &&
      previous.status === turn.status
    )
      return;
    turns.delete(id);
    if (!validId(turn?.id)) return;
    if (!pending && !terminal(turn.status)) return;
    turns.set(id, {
      turnId: turn.id,
      pending,
      status: pending ? null : turn.status,
      at: now(),
    });
    if (turns.size > 128) turns.delete(turns.keys().next().value);
  }
  driver.on?.("event", observe);
  driver.on?.("disconnect", reset);
  return {
    async rpc(method, params) {
      const result = await driver.rpc(method, params);
      if (method !== "thread/list" || !Array.isArray(result?.data))
        return result;
      const data = result.data.map((thread) => {
        const entry = turns.get(thread?.id);
        if (!entry?.status) return thread;
        const updated = millis(thread.updatedAt);
        if (
          !updated ||
          updated > entry.at ||
          now() - entry.at > 86400000 ||
          thread.inProgress ||
          active(thread.status) ||
          thread.turnStatus ||
          thread.turns?.length
        ) {
          turns.delete(thread.id);
          return thread;
        }
        return {
          ...thread,
          turnStatus: entry.status,
          [activityResultAt]: entry.at,
        };
      });
      return { ...result, data };
    },
    close() {
      driver.off?.("event", observe);
      driver.off?.("disconnect", reset);
      reset();
    },
  };
}

function compactThread(thread) {
  const status = compactStatus(thread.status);
  const timestamp = thread.updatedAt ?? thread.createdAt;
  const lastTurn = Array.isArray(thread.turns) ? thread.turns.at(-1) : null;
  const turnStatus = thread.turnStatus ?? lastTurn?.status;
  const inProgress =
    thread.inProgress === true ||
    [status, thread.turnStatus, lastTurn?.status].some(active);
  return {
    id: thread.id,
    name: title(thread),
    project: projectName(thread.cwd),
    updatedAt: Math.floor(millis(timestamp) / 1000),
    status,
    inProgress,
    ...(!inProgress && terminal(turnStatus) ? { turnStatus } : {}),
    ...(thread[activityResultAt] ? { resultAt: thread[activityResultAt] } : {}),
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
