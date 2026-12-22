// A small companion to the pinned UI. It never sends or replays a write RPC.
export function createPageIdentity(window, document) {
  const crypto = window.crypto;
  const pageId =
    typeof crypto?.randomUUID === "function"
      ? crypto.randomUUID()
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
  // This cookie is only an event-stream correlation label, never authentication.
  // Set it before the upstream UI opens its WebSocket. Each new document gets a new ID.
  // Same-origin tabs share cookies; full multi-tab isolation needs explicit WS page IDs.
  document.cookie = `codex_phone_page=${pageId}; Path=/; SameSite=Strict${window.location.protocol === "https:" ? "; Secure" : ""}`;
  return pageId;
}

export async function acknowledgeUncertainOperations(
  operations,
  sendAcknowledgement,
) {
  const acknowledged = new Set();
  for (const operation of operations || []) {
    if (
      operation?.state !== "uncertain" ||
      typeof operation.id !== "string" ||
      !operation.id ||
      acknowledged.has(operation.id)
    )
      continue;
    // Explicit user acknowledgement records only a review, not native success.
    await sendAcknowledgement({ operationId: operation.id });
    acknowledged.add(operation.id);
  }
  return acknowledged.size;
}

export function parseThreadId(hash = "") {
  const path = String(hash).replace(/^#/, "").split("?")[0];
  const parts = path.split("/").filter(Boolean);
  const value =
    parts.length === 4 && parts[0] === "device" && parts[2] === "thread"
      ? parts[3]
      : parts.length === 2 && parts[0] === "thread"
        ? parts[1]
        : "";
  try {
    const decoded = decodeURIComponent(value);
    return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(decoded) ? decoded : "";
  } catch {
    return "";
  }
}

export function hasUnsentDraft(document) {
  // The Vue composer resets the file input once it has made a preview.
  if (
    document.querySelector?.(
      ".thread-composer-attachment, .thread-composer-file-chip, .thread-composer-folder-chip, .thread-composer-skill-chip",
    )
  )
    return true;
  if (
    [...document.querySelectorAll("textarea")].some(
      (node) => String(node.value || "").length,
    )
  )
    return true;
  if (
    [
      ...document.querySelectorAll(
        '[contenteditable]:not([contenteditable="false"])',
      ),
    ].some((node) => String(node.textContent || "").trim())
  )
    return true;
  return [...document.querySelectorAll('input[type="file"]')].some(
    (node) => node.files?.length,
  );
}

function nativeReady(snapshot) {
  const connection = snapshot?.connection;
  if (!snapshot?.ok || !snapshot.epoch) return false;
  if (snapshot.httpStatus != null && snapshot.httpStatus !== 200) return false;
  if (typeof connection === "string") return connection === "ready";
  return connection?.state === "ready" && connection.nativeReady !== false;
}

export function createRecoveryController({
  fetchSnapshot,
  getThreadId,
  hasDraft,
  deferReload = () => false,
  reload,
  notify,
}) {
  let initialized = false,
    epoch = "",
    disconnected = false,
    disconnectVersion = 0,
    outage = 0;
  let pending = null,
    stopped = false,
    inFlight = null,
    queued = false;
  let latest = null;
  const handled = new Set();

  function markDisconnected(reason = "network") {
    if (stopped) return;
    disconnectVersion++;
    if (!disconnected) outage++;
    disconnected = true;
    notify({ kind: "waiting", reason, snapshot: latest });
  }
  function tryReload() {
    if (!pending || stopped || deferReload()) return false;
    if (hasDraft()) {
      notify({ kind: "draft", snapshot: pending.snapshot });
      return false;
    }
    if (handled.has(pending.key)) return false;
    const item = pending;
    pending = null;
    handled.add(item.key);
    // The page reload obtains real upstream stores/history/approvals at this hash.
    reload(item.snapshot);
    return true;
  }
  async function refresh({ join = false } = {}) {
    if (stopped) return;
    if (inFlight) {
      // Android onResume and visibilitychange can announce the same foreground
      // transition. A real disconnect, route change or retry still queues work.
      if (!join) queued = true;
      return inFlight;
    }
    const requestedThread = getThreadId();
    const version = disconnectVersion;
    inFlight = (async () => {
      let result;
      try {
        result = await fetchSnapshot(requestedThread, { probe: true });
      } catch {
        markDisconnected("network");
        return;
      }
      if (stopped || version !== disconnectVersion) return;
      if (requestedThread !== getThreadId()) {
        queued = true;
        return;
      }
      latest = result;
      if (result?.httpStatus === 401) {
        markDisconnected("authorization");
        notify({ kind: "authorization", snapshot: result });
        return;
      }
      if (!nativeReady(result)) {
        markDisconnected(waitReason(result));
        return;
      }
      const changed = initialized && epoch !== String(result.epoch);
      const recovered = disconnected;
      const switched = pending && pending.thread !== requestedThread;
      if (changed || recovered || switched) {
        const probeEpoch = String(result.epoch);
        try {
          result = await fetchSnapshot(requestedThread, { probe: false });
        } catch {
          markDisconnected("network");
          return;
        }
        if (stopped || version !== disconnectVersion) return;
        if (requestedThread !== getThreadId()) {
          queued = true;
          return;
        }
        latest = result;
        if (result?.httpStatus === 401) {
          markDisconnected("authorization");
          notify({ kind: "authorization", snapshot: result });
          return;
        }
        if (!nativeReady(result) || String(result.epoch) !== probeEpoch) {
          markDisconnected(waitReason(result));
          return;
        }
      }
      initialized = true;
      epoch = String(result.epoch);
      disconnected = false;
      if (changed || recovered || switched) {
        const key = `${epoch}\n${requestedThread}\n${outage}`;
        if (!handled.has(key))
          pending = { key, snapshot: result, thread: requestedThread };
      }
      if (pending) {
        pending.snapshot = {
          ...pending.snapshot,
          uncertainOperations: result.uncertainOperations || [],
        };
        if (!tryReload() && deferReload()) notify(null);
      } else
        notify(
          result.uncertainOperations?.length
            ? {
                kind: result.uncertainOperations.every(
                  (op) => op.state === "pending",
                )
                  ? "pending"
                  : "uncertain",
                snapshot: result,
              }
            : null,
        );
    })();
    try {
      return await inFlight;
    } finally {
      inFlight = null;
      if (queued && !stopped) {
        queued = false;
        queueMicrotask(() => void refresh());
      }
    }
  }
  return {
    refresh,
    markDisconnected,
    tryReload,
    stop() {
      stopped = true;
      pending = null;
      queued = false;
    },
    get state() {
      return { initialized, epoch, disconnected, pending: !!pending };
    },
    get snapshot() {
      return latest;
    },
  };
}

function waitReason(result) {
  if (["desktop_not_registered", "desktop_unreachable"].includes(result?.error))
    return result.error;
  return result?.connection ? "desktop" : "network";
}

export function installBrowserRecovery({
  window,
  document,
  pollIntervalMs = 15000,
} = {}) {
  window ||= globalThis.window;
  document ||= window?.document;
  if (!window || !document) return null;
  if (window.codexPhoneRecovery) return window.codexPhoneRecovery;
  const pageId = createPageIdentity(window, document);
  const zh = String(window.navigator.language || "")
    .toLowerCase()
    .startsWith("zh");
  const text = (cn, en) => (zh ? cn : en);
  let banner = null,
    timer = null,
    retryTimer = null,
    retryDelay = 1500,
    controller,
    acknowledging = false,
    disposed = false;
  function notify(notice) {
    if (disposed) return;
    if (retryTimer !== null) window.clearTimeout(retryTimer);
    retryTimer = null;
    if (
      notice?.kind === "waiting" &&
      notice.reason !== "offline" &&
      notice.reason !== "authorization" &&
      document.visibilityState !== "hidden" &&
      window.navigator.onLine !== false
    ) {
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        if (
          !disposed &&
          document.visibilityState !== "hidden" &&
          window.navigator.onLine !== false
        )
          void controller.refresh({ join: true });
      }, retryDelay);
      retryDelay = Math.min(12000, retryDelay * 2);
    } else retryDelay = 1500;
    if (!notice) {
      banner?.remove();
      banner = null;
      return;
    }
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "codex-phone-recovery-notice";
      banner.setAttribute("role", "status");
      banner.setAttribute("aria-live", "polite");
      banner.style.cssText =
        "position:fixed;left:12px;right:12px;top:calc(54px + env(safe-area-inset-top));margin:auto;max-width:540px;z-index:2147483647;padding:12px 14px;border-radius:16px;background:#242529;color:#fff;font:14px/1.55 system-ui;box-shadow:0 5px 18px #0003;overflow-wrap:anywhere";
      (document.body || document.documentElement).append(banner);
    }
    const count = notice.snapshot?.uncertainOperations?.length || 0;
    const messages = {
      offline: text(
        "手机离线，联网后自动恢复。",
        "Offline. Reconnecting when the network returns.",
      ),
      desktop_not_registered: text(
        "中继尚未收到电脑地址。请检查电脑端的连接状态。",
        "Waiting for your PC to register its address with the relay.",
      ),
      desktop_unreachable: text(
        "中继在线，电脑暂时不可达。正在重试。",
        "The relay is online. Retrying the connection to your PC.",
      ),
      waiting: text(
        notice.reason === "network" || notice.reason === "offline"
          ? "手机暂时无法访问入口，正在重连。请检查网络和 VPN 分流。"
          : "正在恢复电脑会话…",
        notice.reason === "network" || notice.reason === "offline"
          ? "Reconnecting. Check your network and VPN app list."
          : "Restoring your conversation…",
      ),
      authorization: text(
        "手机授权需要更新。请在应用菜单中重新连接；若授权已撤销，请重新配对。",
        "Phone authorization needs renewal. Reconnect from the app menu, or pair again if revoked.",
      ),
      draft: text(
        "连接已恢复，但检测到未发送的草稿或附件，已暂停刷新。请先发送、复制保存或清空草稿，再点“刷新会话”。",
        "Connection recovered. Refresh is paused to protect your unsent draft or attachment. Send, copy/save or clear it before refreshing.",
      ),
      uncertain: text(
        "有操作仍在等待结果或尚未确认，请先核对会话记录，避免重复发送。",
        "Some operation results are pending or unconfirmed. Check conversation history before sending again.",
      ),
      pending: text(
        "正在等待电脑确认操作，请勿重复发送。",
        "Waiting for your PC to confirm. Avoid sending again.",
      ),
      "ack-error": text(
        "暂未确认核对结果是否已保存。请重新检查，不要因此重复发送任务。",
        "The review acknowledgement could not be confirmed. Check again; do not resend the task because of this error.",
      ),
    };
    const message = document.createElement("span");
    message.textContent =
      (messages[notice.reason] || messages[notice.kind] || messages.waiting) +
      (count && !["uncertain", "pending"].includes(notice.kind)
        ? text(
            ` 另有 ${count} 项操作结果未确认，请先核对记录，勿重复发送。`,
            ` ${count} operation result(s) are unconfirmed; check history before sending again.`,
          )
        : "");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent =
      notice.kind === "draft"
        ? text("刷新会话", "Refresh conversation")
        : text("重新检查", "Check again");
    button.style.cssText =
      "margin:4px 0 0 8px;padding:7px 12px;border:none;border-radius:20px;background:#fff;color:#18191b;font:inherit;cursor:pointer";
    button.addEventListener("click", () => void controller.refresh());
    banner.replaceChildren(message, button);
    const uncertain = (notice.snapshot?.uncertainOperations || []).filter(
      (operation) => operation?.state === "uncertain",
    );
    if (uncertain.length) {
      const acknowledge = document.createElement("button");
      acknowledge.type = "button";
      acknowledge.setAttribute("data-codex-ack", "1");
      acknowledge.textContent = text(
        "已核对电脑记录",
        "I checked the computer history",
      );
      acknowledge.style.cssText = button.style.cssText;
      acknowledge.disabled = acknowledging;
      acknowledge.addEventListener("click", async () => {
        if (acknowledging) return;
        acknowledging = true;
        acknowledge.disabled = true;
        let failure = null;
        try {
          await acknowledgeUncertainOperations(uncertain, sendAcknowledgement);
        } catch (error) {
          failure = error;
        } finally {
          acknowledging = false;
          await controller.refresh();
          if (failure)
            notify({
              kind: "ack-error",
              snapshot: controller.snapshot || notice.snapshot,
            });
        }
      });
      banner.append(acknowledge);
    }
  }
  async function sendAcknowledgement(body) {
    const abort = new AbortController();
    const timeout = window.setTimeout(() => abort.abort(), 10000);
    try {
      const response = await window.fetch("/phone-api/recovery/ack", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: abort.signal,
      });
      const result = await response.json();
      if (!response.ok || result.ok !== true)
        throw new Error("acknowledgement_unconfirmed");
    } finally {
      window.clearTimeout(timeout);
    }
  }
  async function fetchSnapshot(threadId, { probe = false } = {}) {
    const abort = new AbortController();
    const timeout = window.setTimeout(() => abort.abort(), 10000);
    try {
      const params = new URLSearchParams();
      params.set("pageId", pageId);
      if (threadId) params.set("threadId", threadId);
      if (probe) params.set("probe", "1");
      else params.set("summary", "1");
      const query = params.size ? "?" + params : "";
      const response = await window.fetch("/phone-api/recovery" + query, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: abort.signal,
      });
      const result = await response.json();
      return { ...result, httpStatus: response.status };
    } finally {
      window.clearTimeout(timeout);
    }
  }
  controller = createRecoveryController({
    fetchSnapshot,
    getThreadId: () => parseThreadId(window.location.hash),
    hasDraft: () =>
      window.codexPhoneInbox?.hasDraft?.() || hasUnsentDraft(document),
    deferReload: () =>
      document.visibilityState === "hidden" ||
      !!document.querySelector?.(
        ".cp-pictures[open], .cp-act[open], .cp-inbox[open], .diff-viewer-backdrop, .image-modal-backdrop",
      ),
    reload: () => window.location.reload(),
    notify,
  });
  const check = () => void controller.refresh();
  // A pause alone says nothing about the WebSocket. Its close advances the
  // gateway's page epoch, so a healthy resume needs only a lightweight probe.
  const resume = () => controller.refresh({ join: true });
  const offline = () => controller.markDisconnected("offline");
  const online = () => check();
  const visibility = () => {
    if (document.visibilityState === "hidden") {
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      retryTimer = null;
      retryDelay = 1500;
      return;
    }
    if (window.navigator.onLine !== false) void resume();
  };
  const pageshow = (event) => {
    // A fresh page already probed on install. A restored page needs a resync.
    if (event.persisted) void resume();
  };
  window.addEventListener("offline", offline);
  window.addEventListener("online", online);
  window.addEventListener("pageshow", pageshow);
  window.addEventListener("hashchange", check);
  window.addEventListener("codex-phone-activity-closed", resume);
  window.addEventListener("codex-phone-inbox-closed", resume);
  document.addEventListener("visibilitychange", visibility);
  timer = window.setInterval(
    () => {
      if (
        document.visibilityState !== "hidden" &&
        window.navigator.onLine !== false &&
        retryTimer === null
      )
        void resume();
    },
    Math.max(5000, pollIntervalMs),
  );
  const api = {
    pageId,
    check: () => controller.refresh({ join: true }),
    resume,
    stop() {
      disposed = true;
      controller.stop();
      window.clearInterval(timer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
      window.removeEventListener("pageshow", pageshow);
      window.removeEventListener("hashchange", check);
      window.removeEventListener("codex-phone-activity-closed", resume);
      window.removeEventListener("codex-phone-inbox-closed", resume);
      document.removeEventListener("visibilitychange", visibility);
      banner?.remove();
      banner = null;
      if (window.codexPhoneRecovery === api) delete window.codexPhoneRecovery;
    },
  };
  window.codexPhoneRecovery = api;
  check();
  return api;
}

if (typeof window !== "undefined" && window.document)
  installBrowserRecovery({ window });
