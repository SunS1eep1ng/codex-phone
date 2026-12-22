import { createHmac, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const pendingMethod = "codex-web/local/server-requests/pending";
export const respondMethod = "codex-web/local/server-requests/respond";
export const questionMethod = "item/tool/requestUserInput";
const decisions = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
]);
const permissions = "item/permissions/requestApproval";
const record = (o) => !!o && typeof o === "object" && !Array.isArray(o);
const only = (o, key) =>
  record(o) && Object.keys(o).length === 1 && Object.hasOwn(o, key);
const failure = (status, error) => ({ status, body: { error } });
const stale = () => failure(409, "request_stale");
const unavailable = () => failure(503, "inbox_unavailable");
const unauthorized = () => failure(401, "phone_not_authorized");

function validResult(row, result) {
  if (decisions.has(row.method))
    return (
      only(result, "decision") &&
      ["accept", "decline"].includes(result.decision) &&
      (row.params?.availableDecisions == null ||
        (Array.isArray(row.params.availableDecisions) &&
          row.params.availableDecisions.includes(result.decision)))
    );
  if (row.method === permissions)
    return (
      record(result) &&
      Object.keys(result).length === 2 &&
      result.scope === "turn" &&
      record(result.permissions) &&
      (!Object.keys(result.permissions).length ||
        isDeepStrictEqual(result.permissions, row.params?.permissions))
    );
  if (
    row.method !== questionMethod ||
    !only(result, "answers") ||
    !record(result.answers)
  )
    return false;
  const questions = row.params?.questions;
  if (
    !Array.isArray(questions) ||
    !questions.length ||
    questions.length !== Object.keys(result.answers).length ||
    new Set(questions.map((q) => q?.id)).size !== questions.length
  )
    return false;
  return questions.every((q) => {
    if (
      typeof q?.id !== "string" ||
      !q.id ||
      !Object.hasOwn(result.answers, q.id)
    )
      return false;
    const answer = result.answers[q.id];
    return (
      only(answer, "answers") &&
      Array.isArray(answer.answers) &&
      answer.answers.length === 1 &&
      typeof answer.answers[0] === "string" &&
      !!answer.answers[0].trim() &&
      (!q.options?.length ||
        q.isOther === true ||
        (Array.isArray(q.options) &&
          q.options.some((o) => o?.label === answer.answers[0])))
    );
  });
}

// Tokens bind a phone to exactly the snapshot it saw. Native IDs can be
// recycled after reconnects. No questions or answers are persisted here.
export function createInbox({ deviceId, nativeRPC, nativeEvents }) {
  const key = randomBytes(32);
  const digest = (parts) =>
    createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
  const active = new Set();
  return async function inbox(phoneId, authorized, submission) {
    const writing = submission !== undefined;
    if (writing) {
      if (
        !record(submission) ||
        typeof submission.token !== "string" ||
        !/^[a-f0-9]{64}$/.test(submission.token)
      )
        return failure(422, "invalid_response");
      if (submission.deviceId !== deviceId)
        return failure(409, "wrong_computer");
    }
    let rows;
    try {
      const pending = await nativeRPC(pendingMethod, null);
      rows = Array.isArray(pending) ? pending : pending?.data;
    } catch {
      return unavailable();
    }
    if (!authorized()) return unauthorized();
    if (!Array.isArray(rows)) return unavailable();
    const epoch = nativeEvents?.epoch;
    const data = [];
    for (const row of rows) {
      if (
        !Number.isSafeInteger(row?.id) ||
        typeof row.conversationId !== "string" ||
        !row.conversationId ||
        !row.receivedAtIso ||
        !(
          decisions.has(row.method) ||
          row.method === permissions ||
          row.method === questionMethod
        )
      )
        continue;
      const { id, conversationId, receivedAtIso, method, params } = row;
      const entry = { id, conversationId, receivedAtIso, method, params };
      data.push({ ...entry, token: digest([deviceId, phoneId, epoch, entry]) });
    }
    if (!writing) return { status: 200, body: { deviceId, data } };
    const matches = data.filter((r) => r.token === submission.token);
    if (matches.length !== 1) return stale();
    const row = matches[0];
    if (!validResult(row, submission.result))
      return failure(422, "invalid_response");
    const requestId =
      "inbox-" +
      digest([
        deviceId,
        epoch,
        row.conversationId,
        row.id,
        row.method,
        row.receivedAtIso,
      ]);
    if (active.has(requestId)) return stale();
    active.add(requestId);
    try {
      await nativeRPC(
        respondMethod,
        {
          id: row.id,
          threadId: row.conversationId,
          expectedMethod: row.method,
          expectedReceivedAtIso: row.receivedAtIso,
          result: submission.result,
        },
        { requestId, authorized, epoch, retry: submission.retry === true },
      );
      return authorized()
        ? { status: 200, body: { ok: true } }
        : unauthorized();
    } catch (e) {
      if (!authorized()) return unauthorized();
      if (
        /request_stale|operation_already_completed|operation_id_conflict|No pending Desktop/.test(
          String(e.code) + " " + e.message,
        )
      )
        return stale();
      return failure(503, "response_unconfirmed");
    } finally {
      active.delete(requestId);
    }
  };
}
