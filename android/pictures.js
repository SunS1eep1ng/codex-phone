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
  function view(ui, index) {
    const img = el("img");
    const exit = el("button", t("返回", "Back"));
    exit.onclick = back;
    const pane = el("div");
    pane.append(img);
    img.onclick = () => img.classList.toggle("zoom");
    img.alt = t("正在加载原图…", "Opening original…");
    img.onerror = () => {
      img.alt = t("点按重试", "Tap to retry");
      img.onclick = () => view(ui, index);
    };
    img.src = ui.entries[index].url;
    ui.viewer.replaceChildren(exit, pane);
    ui.viewer.hidden = false;
  }
  function progress(ui) {
    const failed = ui.entries.filter((x) => x.state === "failed").length;
    ui.status.textContent = ui.pageError
      ? t("历史读取中断", "History interrupted")
      : !ui.entries.length
        ? ui.more
          ? t("读取中…", "Reading…")
          : t("没有图片", "No images")
        : ui.done +
          " / " +
          ui.entries.length +
          (ui.more ? "…" : "") +
          (failed ? " · " + failed + t(" 张失败", " failed") : "");
    ui.retry.hidden = !(failed || ui.pageError);
  }
  function enqueue(ui, url) {
    const button = el("button", "…");
    const index = ui.entries.length;
    const entry = { url, button, state: "waiting", attempt: 0 };
    button.setAttribute("aria-label", t("图片 ", "Image ") + (index + 1));
    ui.entries.push(entry);
    ui.grid.append(button);
    button.onclick = () => {
      if (entry.state === "ready") return view(ui, index);
      if (entry.state === "failed") retry(ui, entry);
      else if (entry.state === "waiting") pump(ui, entry);
    };
  }
  function retry(ui, entry) {
    entry.state = "waiting";
    entry.attempt = 0;
    entry.button.textContent = "…";
    progress(ui);
    pump(ui, entry);
  }
  // Two transfers at a time, with small canvas previews instead of retaining
  // dozens of full-resolution decoded bitmaps. Originals remain in ImageStore.
  function pump(ui, priority) {
    if (gallery !== ui || document.hidden) return;
    while (ui.busy < 2) {
      const entry = priority || ui.entries.find((e) => e.state === "waiting");
      priority = null;
      if (!entry) return;
      entry.state = "loading";
      ui.busy++;
      const img = new Image();
      const settle = (ok) => {
        img.onload = img.onerror = null;
        if (gallery !== ui) return;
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
            entry.button.replaceChildren(canvas);
            entry.state = "ready";
            ui.done++;
          } catch {
            ok = false;
          }
        }
        if (!ok) {
          if (++entry.attempt <= 2) {
            entry.state = "delay";
            setTimeout(() => {
              if (gallery !== ui) return;
              entry.state = "waiting";
              pump(ui, entry);
            }, entry.attempt * 1500);
          } else {
            entry.state = "failed";
            entry.button.textContent = t("点按重试", "Retry");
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
        if (ui.before) q.set("beforeTurnId", ui.before);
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
        if (data.hasMoreOlder && (!before || ui.seen.has(before)))
          throw Error();
        ui.seen.add(before);
        ui.before = before;
        ui.more = !!data.hasMoreOlder;
        ui.pageAttempts = 0;
        for (const url of collect(thread.turns, ui.ids)) enqueue(ui, url);
        progress(ui);
        pump(ui);
      }
    } catch {
      if (gallery === ui) {
        ui.pageError = true;
        progress(ui);
        if (++ui.pageAttempts <= 2)
          setTimeout(() => {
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
      entries: [],
      pageAttempts: 0,
      more: true,
      seen: new Set(),
      abort: new AbortController(),
      busy: 0,
      done: 0,
    });
    header.append(el("b", t("全部图片", "Images")), status, retryButton, leave);
    panel.append(header, grid, viewer);
    document.body.append(panel);
    panel.showModal();
    leave.onclick = close;
    retryButton.onclick = () => {
      if (ui.pageError) {
        ui.pageAttempts = 0;
        pages(ui);
      }
      for (const entry of ui.entries)
        if (entry.state === "failed") retry(ui, entry);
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
    for (const entry of ui.entries)
      if (entry.state === "failed") retry(ui, entry);
    pump(ui);
  };
  document.addEventListener("visibilitychange", resume);
  addEventListener("online", resume);
  window.codexPhonePictures = { open, back, pause };
})();
