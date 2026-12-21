// Injected into the authenticated conversation only. Image bytes are read by
// WebView through ImageSession. Never put chat data in localStorage or Cache API.
(() => {
  if (window.codexPhonePictures) return;
  const t = (cn, en) =>
    (document.documentElement.lang || navigator.language).startsWith("zh")
      ? cn
      : en;
  const el = (tag, text = "") => {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  };
  const style = el(
    "style",
    `
    .cp-pictures {margin:auto; padding:0; border:0; width:min(100%,680px); max-width:100%; height:100%; max-height:100%; background:var(--cp-page,#fff); color:var(--cp-ink,#222); font:14px system-ui; overscroll-behavior:contain}
    .cp-pictures[open] {display:flex; flex-direction:column}
    .cp-pictures::backdrop {background:#0009}
    .cp-pictures header {display:flex;align-items:center;gap:8px;padding:10px 14px}
    .cp-pictures header span {flex:1;font-size:12px;opacity:.78}
    .cp-pictures button {font:inherit; color:inherit; border:0; border-radius:14px; padding:9px; background:var(--cp-tint,#8882)}
    .cp-pictures [hidden] {display:none!important}
    .cp-pictures section {min-height:0; align-content:start; overflow:auto; display:flex; flex-wrap:wrap; gap:5px; padding:0 10px 18px}
    .cp-pictures section button {position:relative;flex:0 0 calc((100% - 10px) / 3); aspect-ratio:1; padding:0; overflow:hidden; background:#8882}
    .cp-pictures canvas {position:absolute; inset:0; display:block; width:100%; height:100%;object-fit:contain}
    .cp-pictures aside {position:absolute; inset:0; color:white; background:#131313; display:flex; flex-direction:column}
    .cp-pictures aside button {background:#ffffff20;margin:10px; align-self:flex-start}
    .cp-pictures aside div {min-height:0; flex:1;overflow:auto}
    .cp-pictures aside img {width:100%;height:100%; object-fit:contain; max-width:none}
    .cp-pictures aside img.zoom {width:200%;height:auto}
    .message-image-preview[data-cp-retry] {min-height:54px;min-width:80px; font-size:12px;color:#505050}
  `,
  );
  document.head.append(style);
  let gallery,
    revision = 0;
  const valid = (id) =>
    typeof id === "string" && /^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(id);
  function route() {
    try {
      const parts = location.hash
        .split("?")[0]
        .slice(2)
        .split("/")
        .map(decodeURIComponent);
      const deviceId =
        parts[0] === "device"
          ? parts.splice(0, 2)[1]
          : localStorage.getItem("codexapp.activeDeviceId");
      if (parts[0] === "thread" && valid(parts[1]) && valid(deviceId))
        return { deviceId, threadId: parts[1] };
    } catch {}
  }
  const local = (url) =>
    typeof url === "string" && url.startsWith("/codex-local-image?");
  function collect(turns, ids) {
    const urls = [];
    for (const turn of turns) {
      for (const item of turn.items || []) {
        if (
          item.type === "imageGeneration" ||
          item.type === "image_generation"
        ) {
          const result = item.result;
          if (local(result)) urls.push(result);
          else if (
            typeof result === "string" &&
            /^(?:data:image\/(?:png|jpeg|gif|webp);base64,|iVBORw0KGgo)/i.test(
              result,
            )
          )
            urls.push(
              result.startsWith("data:")
                ? result
                : "data:image/png;base64," + result,
            );
        } else if (item.type === "userMessage") {
          for (const part of item.content || []) {
            if (part.type === "localImage" && part.path)
              urls.push(
                "/codex-local-image?" +
                  new URLSearchParams({
                    path: part.path,
                    source: "desktop",
                    ...ids,
                  }),
              );
            if (
              part.type === "image" &&
              (local(part.url) ||
                /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(part.url))
            )
              urls.push(part.url);
          }
        }
      }
    }
    return urls.reverse();
  }
  function close() {
    if (!gallery) return false;
    const old = gallery;
    gallery = null;
    old.abort.abort();
    stopTransfers(old);
    clearTimeout(old.pageRetry);
    old.panel.close();
    old.panel.remove();
    window.codexPhoneRecovery?.check?.();
    return true;
  }
  function back() {
    if (!gallery) return false;
    if (!gallery.viewer.hidden) {
      gallery.viewer.hidden = true;
      gallery.viewer.replaceChildren();
      return true;
    }
    return close();
  }
  function view(ui, url) {
    const img = el("img");
    const exit = el("button", t("返回", "Back"));
    exit.onclick = back;
    const pane = el("div");
    pane.append(img);
    img.onclick = () => img.classList.toggle("zoom");
    img.alt = t("正在加载原图…", "Opening original…");
    img.onerror = () => {
      img.alt = t("点按重试", "Tap to retry");
      img.onclick = () => view(ui, url);
    };
    img.src = url;
    ui.viewer.replaceChildren(exit, pane);
    ui.viewer.hidden = false;
  }
  function progress(ui) {
    ui.status.textContent = ui.pageError
      ? t("历史读取中断", "History interrupted")
      : ui.restart
        ? t("正在更新图库…", "Refreshing images…")
        : !ui.total
          ? ui.more
            ? t("读取中…", "Reading…")
            : t("没有图片", "No images")
          : ui.done +
            " / " +
            ui.total +
            (ui.more ? "…" : "") +
            (ui.failed ? " · " + ui.failed + t(" 张失败", " failed") : "");
    ui.retry.hidden = !(ui.failed || ui.pageError);
  }
  function stopTransfers(ui) {
    ui.observer?.disconnect();
    ui.visible.clear();
    for (const entry of ui.entries.values()) {
      clearTimeout(entry.retry);
      if (entry.img) {
        entry.img.onload = entry.img.onerror = null;
        entry.img.removeAttribute("src");
      }
    }
    ui.busy = 0;
    ui.priority = null;
    ui.waiting.clear();
  }
  // The old page stays on screen until a replacement first page succeeds.
  // Reuse only thumbnails whose URLs occur in the refreshed history.
  function replaceScan(ui) {
    stopTransfers(ui);
    for (const [url, entry] of ui.entries)
      if (entry.canvas) {
        entry.canvas.remove();
        ui.previews.set(url, entry.canvas);
      }
    ui.grid.replaceChildren();
    ui.entries.clear();
    ui.seen.clear();
    ui.total = ui.done = ui.failed = 0;
    ui.restart = false;
  }
  function display(ui, button, canvas) {
    if (canvas.parentNode) {
      const copy = el("canvas");
      copy.width = canvas.width;
      copy.height = canvas.height;
      copy.getContext("2d").drawImage(canvas, 0, 0);
      canvas = copy;
    }
    button.replaceChildren(canvas);
    ui.observer?.unobserve(button);
    ui.visible.delete(button);
    ui.done++;
  }
  // Each occurrence keeps its place in history. Repeated references to the
  // same original share one transfer, decode and retry schedule in this scan.
  function enqueue(ui, url) {
    const button = el("button", "…");
    let entry = ui.entries.get(url);
    if (!entry) {
      const canvas = ui.previews.get(url);
      ui.previews.delete(url);
      entry = {
        url,
        canvas,
        buttons: [],
        state: canvas ? "ready" : "waiting",
        attempt: 0,
      };
      ui.entries.set(url, entry);
      if (!canvas) ui.waiting.add(entry);
    }
    button.setAttribute("aria-label", t("图片 ", "Image ") + ++ui.total);
    entry.buttons.push(button);
    ui.byButton.set(button, entry);
    ui.grid.append(button);
    if (entry.canvas) display(ui, button, entry.canvas);
    else {
      ui.observer?.observe(button);
      if (entry.state === "failed") {
        ui.failed++;
        button.textContent = t("点按重试", "Retry");
      }
    }
    button.onclick = () => {
      if (entry.state === "ready") return view(ui, url);
      if (entry.state === "failed" || entry.state === "delay") retry(ui, entry);
      if (entry.state === "waiting") {
        ui.priority = entry;
        pump(ui);
      }
    };
  }
  function retry(ui, entry) {
    clearTimeout(entry.retry);
    if (entry.state === "failed") ui.failed -= entry.buttons.length;
    entry.state = "waiting";
    entry.attempt = 0;
    for (const button of entry.buttons) button.textContent = "…";
    ui.waiting.add(entry);
    progress(ui);
  }
  // Two transfers at a time, with small canvas previews instead of retaining
  // dozens of full-resolution decoded bitmaps. Originals remain in ImageStore.
  function pump(ui) {
    if (gallery !== ui || document.hidden) return;
    while (ui.busy < 2 && ui.waiting.size) {
      // Keep a tap queued even when both network slots are occupied.
      let entry = ui.priority;
      ui.priority = null;
      if (!entry) {
        for (const button of ui.visible) {
          const candidate = ui.byButton.get(button);
          if (ui.waiting.has(candidate)) {
            entry = candidate;
            break;
          }
        }
      }
      entry ??= ui.waiting.values().next().value;
      ui.waiting.delete(entry);
      entry.state = "loading";
      ui.busy++;
      const img = (entry.img = new Image());
      const settle = (ok) => {
        img.onload = img.onerror = null;
        entry.img = null;
        if (gallery !== ui || ui.entries.get(entry.url) !== entry) return;
        ui.busy--;
        if (ok) {
          try {
            const canvas = el("canvas");
            const scale = Math.min(
              1,
              240 / Math.max(img.naturalWidth, img.naturalHeight),
            );
            canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
            canvas
              .getContext("2d")
              .drawImage(img, 0, 0, canvas.width, canvas.height);
            for (const button of entry.buttons) display(ui, button, canvas);
            entry.canvas = canvas;
            entry.state = "ready";
          } catch {
            ok = false;
          }
        }
        if (!ok) {
          if (++entry.attempt <= 2) {
            entry.state = "delay";
            entry.retry = setTimeout(() => {
              if (gallery !== ui) return;
              entry.state = "waiting";
              ui.waiting.add(entry);
              pump(ui);
            }, entry.attempt * 1500);
          } else {
            entry.state = "failed";
            ui.failed += entry.buttons.length;
            for (const button of entry.buttons)
              button.textContent = t("点按重试", "Retry");
          }
        }
        progress(ui);
        pump(ui);
      };
      img.onload = () => settle(true);
      img.onerror = () => settle(false);
      img.src = entry.url;
    }
  }
  async function pages(ui) {
    if (ui.reading || gallery !== ui || document.hidden) return;
    clearTimeout(ui.pageRetry);
    ui.reading = true;
    ui.pageError = false;
    progress(ui);
    try {
      while (ui.more && gallery === ui && !document.hidden) {
        const q = new URLSearchParams({
          ...ui.ids,
          limit: "50",
          imagesOnly: "1",
        });
        if (!ui.restart && ui.before) q.set("beforeTurnId", ui.before);
        const task = new AbortController();
        const stop = () => task.abort();
        ui.abort.signal.addEventListener("abort", stop, { once: true });
        const timeout = setTimeout(stop, 30000);
        let data;
        try {
          const response = await fetch("/codex-api/thread-turn-page?" + q, {
            signal: task.signal,
            cache: "no-store",
            redirect: "error",
          });
          // After Desktop rolls back a turn, the previous cursor can no
          // longer be replayed. Reconcile once, then require an explicit retry
          // if the history is still changing under us.
          if (
            response.status === 409 &&
            q.has("beforeTurnId") &&
            (await response.json()).error === "gallery_cursor_changed"
          ) {
            if (gallery !== ui) return;
            ui.restart = true;
            if (ui.restarted) {
              ui.pageError = true;
              progress(ui);
              return;
            }
            ui.restarted = true;
            progress(ui);
            continue;
          }
          if (!response.ok) throw Error();
          data = await response.json();
        } finally {
          clearTimeout(timeout);
          ui.abort.signal.removeEventListener("abort", stop);
        }
        const thread = data.result?.thread;
        if (gallery !== ui) return;
        if (thread?.id !== ui.ids.threadId || !Array.isArray(thread.turns))
          throw Error();
        const before = thread.turns[0]?.id;
        if (
          data.hasMoreOlder &&
          (!before || (!ui.restart && ui.seen.has(before)))
        )
          throw Error();
        const urls = collect(thread.turns, ui.ids);
        if (ui.restart) replaceScan(ui);
        ui.seen.add(before);
        ui.before = before;
        ui.more = !!data.hasMoreOlder;
        ui.pageAttempts = 0;
        for (const url of urls) enqueue(ui, url);
        if (!ui.more) ui.previews.clear();
        progress(ui);
        pump(ui);
      }
    } catch {
      if (gallery === ui) {
        ui.pageError = true;
        progress(ui);
        if (++ui.pageAttempts <= 2)
          ui.pageRetry = setTimeout(() => {
            if (gallery === ui && ui.pageError) pages(ui);
          }, 1500 * ui.pageAttempts);
      }
    } finally {
      ui.reading = false;
    }
  }
  function open() {
    const ids = route();
    if (!ids) return false;
    if (gallery) return true;
    const panel = el("dialog"),
      header = el("header"),
      grid = el("section"),
      viewer = el("aside");
    panel.className = "cp-pictures";
    viewer.hidden = true;
    const leave = el("button", t("关闭", "Close")),
      retryButton = el("button", t("重试", "Retry")),
      status = el("span");
    const ui = (gallery = {
      ids,
      panel,
      grid,
      viewer,
      retry: retryButton,
      status,
      entries: new Map(),
      waiting: new Set(),
      previews: new Map(),
      visible: new Set(),
      byButton: new WeakMap(),
      pageAttempts: 0,
      more: true,
      seen: new Set(),
      abort: new AbortController(),
      busy: 0,
      total: 0,
      failed: 0,
      done: 0,
    });
    if (typeof IntersectionObserver !== "undefined")
      ui.observer = new IntersectionObserver(
        (changes) => {
          for (const { target, isIntersecting } of changes) {
            if (isIntersecting && target.isConnected) ui.visible.add(target);
            else ui.visible.delete(target);
          }
        },
        { root: grid, rootMargin: "60px" },
      );
    header.append(el("b", t("全部图片", "Images")), status, retryButton, leave);
    panel.append(header, grid, viewer);
    document.body.append(panel);
    panel.showModal();
    leave.onclick = close;
    retryButton.onclick = () => {
      if (ui.pageError) {
        ui.pageAttempts = 0;
        ui.restarted = false;
        pages(ui);
      }
      for (const entry of ui.entries.values())
        if (entry.state === "failed") retry(ui, entry);
      pump(ui);
    };
    panel.oncancel = (e) => {
      e.preventDefault();
      back();
    };
    pages(ui);
    return true;
  }
  // The conversation uses lazy <img> tags, independent of the gallery.
  const failures = new WeakMap();
  function recover(img) {
    if (
      !img.matches?.(".message-image-preview,.image-modal-image") ||
      !local(img.getAttribute("src"))
    )
      return;
    const attempt = (failures.get(img) || 0) + 1;
    failures.set(img, attempt);
    const url = img.src,
      version = revision;
    if (attempt > 2) {
      img.alt = t("点按重试", "Tap to retry");
      img.dataset.cpRetry = "1";
      return;
    }
    setTimeout(() => {
      if (
        version === revision &&
        img.isConnected &&
        img.src === url &&
        !img.naturalWidth
      )
        img.src = url;
    }, attempt * 1500);
  }
  document.addEventListener("error", (e) => recover(e.target), true);
  document.addEventListener(
    "load",
    (e) => {
      const img = e.target;
      if (failures.delete(img)) delete img.dataset.cpRetry;
    },
    true,
  );
  document.addEventListener(
    "click",
    (e) => {
      const img = e.target.closest?.("img[data-cp-retry]");
      if (!img) return;
      e.stopPropagation();
      e.preventDefault();
      failures.delete(img);
      delete img.dataset.cpRetry;
      img.src = img.src;
    },
    true,
  );
  for (const img of document.querySelectorAll(".message-image-preview"))
    if (img.complete && !img.naturalWidth) recover(img);
  const pause = () => {
    revision++;
    close();
  };
  addEventListener("hashchange", pause);
  addEventListener("pagehide", pause);
  const resume = () => {
    const ui = gallery;
    if (!ui || document.hidden) return;
    if (ui.more) pages(ui);
    for (const entry of ui.entries.values())
      if (entry.state === "failed") retry(ui, entry);
    pump(ui);
  };
  document.addEventListener("visibilitychange", resume);
  addEventListener("online", resume);
  window.codexPhonePictures = { open, back, pause };
})();
