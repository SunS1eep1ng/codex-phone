import { createHash } from "node:crypto";

export const THREAD_RESPONSE_TURN_LIMIT = 10;

export const validThreadId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value);

export const digestTurn = (turn) =>
  createHash("sha256").update(JSON.stringify(turn)).digest("hex");

const inProgress = (turn) =>
  [turn?.status, turn?.status?.type].some((value) =>
    ["inProgress", "in_progress", "active"].includes(value),
  );

export function trimThreadWindow(record, limit = THREAD_RESPONSE_TURN_LIMIT) {
  const value = record && typeof record === "object" ? record : null;
  const thread = value?.thread;
  const turns = Array.isArray(thread?.turns) ? thread.turns : null;
  if (!value || !thread || !turns) return null;
  const start = Math.max(0, turns.length - limit);
  const previous = Number.isSafeInteger(value.threadTurnStartIndex)
    ? Math.max(0, value.threadTurnStartIndex)
    : 0;
  return {
    record: value,
    thread,
    turns: turns.slice(start),
    start: previous + start,
  };
}

/**
 * Build the gateway-side response for a client's cached turn window.
 * The caller performs authentication and request validation before invoking
 * this helper. Changed turns are indexed relative to the returned window.
 */
export function createThreadDiff(
  current,
  { threadId, baseTurnStartIndex, turns: requestedTurns },
  limit = THREAD_RESPONSE_TURN_LIMIT,
) {
  const window = trimThreadWindow(current, limit);
  if (!window || window.thread.id !== threadId)
    return { error: "native_history_unavailable" };
  const known = new Map(
    (Array.isArray(requestedTurns) ? requestedTurns : []).map((turn) => [
      turn.id,
      turn.digest,
    ]),
  );
  const changedTurns = [],
    unchangedTurnIds = [],
    windowTurnIds = [];
  for (const [index, turn] of window.turns.entries()) {
    const id = typeof turn?.id === "string" ? turn.id : "";
    windowTurnIds.push(id);
    const changed =
      !validThreadId(id) ||
      known.get(id) !== digestTurn(turn) ||
      (index === window.turns.length - 1 && inProgress(turn));
    if (changed) changedTurns.push({ index, id, turn });
    else unchangedTurnIds.push(id);
  }
  const thread = { ...window.thread, turns: [] };
  return {
    deviceId: undefined,
    threadId,
    baseTurnStartIndex,
    result: {
      ...window.record,
      thread,
      threadTurnStartIndex: window.start,
    },
    threadTurnStartIndex: window.start,
    windowTurnIds,
    unchangedTurnIds,
    changedTurns,
    hasMoreOlder: window.start > 0,
  };
}
