// Optional foreground hints. Neither the native response stream nor the
// inbox's recovery reads depend on this connection being available.
(() => {
  const app = document.getElementById("app");
  if (
    !app ||
    !window.codexPhoneActivity ||
    window.codexPhoneLive ||
    !document.querySelector(
      'meta[name="codex-phone-interactions"][content="1"]',
    )
  )
    return;
  window.codexPhoneLive = true;
  const { route, validId, t } = window.codexPhoneActivity;
  const labels = new Map([
    ["working", ["正在处理", "Working"]],
    ["read", ["正在读取文件", "Reading a file"]],
    ["files", ["正在查看目录", "Listing files"]],
    ["search", ["正在搜索项目", "Searching the project"]],
    ["command", ["正在运行命令", "Running a command"]],
    ["edit", ["正在修改文件", "Editing files"]],
    ["plan", ["正在更新计划", "Updating the plan"]],
    ["reply", ["正在回复", "Writing a reply"]],
    ["web", ["正在搜索网页", "Searching the web"]],
    ["image", ["正在查看图片", "Viewing an image"]],
    ["generate", ["正在生成图片", "Generating an image"]],
    ["agents", ["正在协调子任务", "Coordinating agents"]],
    ["review", ["正在审查", "Reviewing"]],
    ["compact", ["正在整理上下文", "Compacting context"]],
    ["tool", ["正在使用工具", "Using a tool"]],
  ]);
  const hints = new Map();
  const row = document.createElement("div");
  row.className = "cp-live-progress";
  row.setAttribute("role", "status");
  let device = "",
    hash,
    socket,
    retry,
    timeout,
    expires,
    attempts = 0;

  function render() {
    clearTimeout(expires);
    expires = null;
    const { thread } = route();
    const hint = hints.get(thread);
    if (!hint || hint.until <= Date.now()) {
      row.remove();
      return;
    }
    const text = t(...labels.get(hint.stage));
    if (row.textContent !== text) row.textContent = text;
    if (!row.isConnected)
      document
        .querySelector(".content-thread + .composer-with-queue")
        ?.prepend(row);
    expires = setTimeout(render, hint.until - Date.now());
  }
  function notify(detail) {
    window.dispatchEvent(new CustomEvent("codex-phone-live", { detail }));
  }
  function clear() {
    clearTimeout(expires);
    expires = null;
    hints.clear();
    row.remove();
  }
  function receive(frame) {
    if (!frame || frame.deviceId !== device) return;
    if (frame.type === "progress") {
      if (!validId(frame.threadId)) return;
      hints.delete(frame.threadId);
      if (labels.has(frame.stage)) {
        if (hints.size >= 48) hints.delete(hints.keys().next().value);
        const ttl = Number.isFinite(frame.ttl)
          ? Math.min(frame.ttl, 45000)
          : 45000;
        hints.set(frame.threadId, {
          stage: frame.stage,
          until: Date.now() + ttl,
        });
      }
      if (frame.threadId === route().thread) render();
      return;
    }
    if (frame.type === "sync" || frame.type === "offline") clear();
    if (
      ["sync", "offline", "activity", "pending", "resolved"].includes(
        frame.type,
      )
    )
      notify(frame);
  }
  function stop() {
    clearTimeout(retry);
    clearTimeout(timeout);
    retry = null;
    const old = socket;
    socket = null;
    old?.close();
    clear();
  }
  const visible = () => !document.hidden && navigator.onLine !== false;
  function retryLater() {
    stop();
    if (!device || !visible()) return;
    notify({ type: "offline", deviceId: device });
    const delay = Math.min(15000, 750 * 2 ** Math.min(attempts++, 5));
    retry = setTimeout(() => {
      retry = null;
      refresh();
    }, delay);
  }
  function open() {
    const url = new URL("/phone-api/live", location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("deviceId", device);
    try {
      socket = new WebSocket(url.href);
    } catch {
      return retryLater();
    }
    const current = socket;
    timeout = setTimeout(retryLater, 12000);
    current.onerror = current.onclose = () => {
      if (socket === current) retryLater();
    };
    current.onmessage = ({ data }) => {
      if (socket !== current) return;
      if (route().device !== device || !visible()) return refresh();
      let frame;
      try {
        frame = JSON.parse(data);
      } catch {
        return;
      }
      if (frame?.deviceId !== device) return;
      attempts = 0;
      clearTimeout(timeout);
      timeout = setTimeout(retryLater, 40000);
      receive(frame);
    };
  }
  function refresh() {
    hash = location.hash;
    const next = visible() ? route().device : "";
    if (next !== device) {
      stop();
      attempts = 0;
      device = next;
    }
    if (!device) return;
    if (!socket && !retry) open();
    render();
  }
  // The pinned router may use replaceState, and Vue can replace its composer.
  // On normal token updates avoid any DOM queries or text rewrites.
  new MutationObserver(() => {
    if (hash !== location.hash) refresh();
    else if (expires && !row.isConnected) render();
  }).observe(app, { childList: true, subtree: true });
  for (const name of ["online", "offline", "pageshow", "hashchange", "storage"])
    window.addEventListener(name, refresh);
  window.addEventListener("pagehide", stop);
  document.addEventListener("visibilitychange", refresh);
  refresh();
})();
