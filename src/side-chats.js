// Navigation only. History, messages and approvals stay on the native thread route.
(() => {
  const activity = window.codexPhoneActivity;
  if (!activity || window.codexPhoneSideChats) return;
  const { route, choose, validId, el, button, icon, t } = activity;
  const narrow = matchMedia("(max-width: 767px)");
  const app = document.getElementById("app");
  const title = () => t("侧边聊天", "Side chats");
  const nameOf = (row) =>
    row.name ||
    t("未命名侧聊", "Untitled side chat") + " · " + row.id.slice(-6);
  let view, trigger, backButton, sheet;

  function active(v) {
    const current = route();
    return (
      v === view && v.device === current.device && v.thread === current.thread
    );
  }
  function close() {
    if (!sheet) return false;
    sheet.dialog.close();
    sheet.dialog.remove();
    sheet = null;
    return true;
  }
  function navigate(v, id) {
    if (!active(v)) return;
    if (
      choose(id, v.device, (warning) => {
        if (!sheet) show();
        sheet.warning = warning;
        render();
      })
    )
      close();
  }
  function mount() {
    const header = document.querySelector(".content-header");
    const original = header?.querySelector(".content-title");
    if (!view || !original) return;
    const v = view;
    if (!trigger || !header.contains(trigger)) {
      trigger = button("cp-side-trigger", title(), show);
      trigger.setAttribute("aria-haspopup", "dialog");
      original.after(trigger);
    }
    const count = v.rows.size;
    const label =
      t("侧聊", "Side") + (count ? " " + count + (v.cursor ? "+" : "") : "");
    if (trigger.textContent !== label) trigger.textContent = label;
    const child = !!v.parent && v.thread !== v.parent;
    header.classList.toggle("cp-in-side", child);
    if (!child) {
      backButton?.remove();
      backButton = null;
      return;
    }
    if (!backButton || !header.contains(backButton)) {
      const back = t("返回主会话", "Back to main chat");
      backButton = button(
        "cp-side-return",
        back,
        () => navigate(v, v.parent),
        "back",
      );
      backButton.append(
        el("span", "", t("主会话", "Main")),
        el("strong", "cp-side-title"),
      );
      original.after(backButton);
    }
    const heading = backButton.querySelector(".cp-side-title");
    const text =
      (v.current.canAcceptDirectInput === false
        ? t("仅查看 · ", "Read only · ")
        : "") + nameOf(v.current);
    if (heading.textContent !== text) heading.textContent = text;
  }
  function render() {
    if (!sheet || !view) return;
    const v = view,
      { refresh, note, list, more } = sheet;
    refresh.disabled = more.disabled = !!v.request;
    more.hidden = !v.cursor;
    note.textContent =
      v.error ||
      sheet.warning ||
      (v.request
        ? t("正在读取侧聊…", "Loading side chats…")
        : !v.rows.size
          ? t(
              "这个会话还没有侧聊。在电脑上用 /side 开始后，点刷新即可查看。",
              "Start a side chat with /side on Desktop, then refresh.",
            )
          : "");
    if (v.request) return;
    const scroll = list.scrollTop;
    list.replaceChildren();
    if (v.parent && v.thread !== v.parent) {
      const back = t("返回主会话", "Back to main chat");
      const item = button(
        "cp-side-parent",
        back,
        () => navigate(v, v.parent),
        "back",
      );
      item.append(back);
      list.append(item);
    }
    for (const row of v.rows.values()) {
      const here = row.id === v.thread;
      const item = button("cp-side-row", nameOf(row), () =>
        navigate(v, row.id),
      );
      item.dataset.id = row.id;
      if (here) item.setAttribute("aria-current", "page");
      const text = el("span", "cp-side-info");
      const hints = [];
      if (here) hints.push(t("当前侧聊", "Current"));
      if (row.inProgress) hints.push(t("进行中", "Running"));
      if (row.canAcceptDirectInput === false)
        hints.push(t("仅查看", "Read only"));
      if (row.updatedAt)
        hints.push(
          new Date(row.updatedAt * 1000).toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          }),
        );
      text.append(
        el("strong", "", nameOf(row)),
        el("small", "", hints.join(" · ")),
      );
      item.append(text, icon(here ? "completed" : "arrow"));
      list.append(item);
    }
    list.scrollTop = scroll;
  }
  async function load(v, cursor = null) {
    if (v.request || !active(v)) return;
    const ctrl = (v.request = new AbortController());
    const timeout = setTimeout(() => ctrl.abort(), 18000);
    v.error = "";
    render();
    try {
      const query = new URLSearchParams({
        deviceId: v.device,
        threadId: v.thread,
      });
      if (cursor) query.set("cursor", cursor);
      const response = await fetch("/phone-api/side-chats?" + query, {
        signal: ctrl.signal,
        credentials: "same-origin",
        cache: "no-store",
      });
      const page = await response.json();
      if (!active(v)) return;
      if (!response.ok)
        throw Object.assign(Error(page?.error), { status: response.status });
      if (
        page.current?.id !== v.thread ||
        !validId(page.parentId) ||
        (cursor && v.parent !== page.parentId) ||
        !Array.isArray(page.data)
      )
        throw Error("side_chats_unavailable");
      if (!cursor) v.rows.clear();
      v.parent = page.parentId;
      v.current = page.current;
      for (const row of page.data)
        if (validId(row?.id) && row.id !== v.parent) v.rows.set(row.id, row);
      v.cursor =
        page.nextCursor && page.nextCursor !== cursor ? page.nextCursor : null;
      v.updated = Date.now();
    } catch (error) {
      if (!active(v)) return;
      if ([401, 403, 409].includes(error.status)) {
        v.rows.clear();
        v.parent = v.cursor = null;
        v.error = t("请重新连接这台电脑。", "Reconnect to this computer.");
      } else
        v.error =
          error.message === "side_chats_unsupported"
            ? t(
                "当前桌面版本未提供侧聊关联信息。",
                "Desktop did not report side chat links.",
              )
            : t(
                "暂时无法读取侧聊，请点刷新重试。",
                "Could not load side chats. Tap refresh to retry.",
              );
    } finally {
      clearTimeout(timeout);
      v.request = null;
      if (active(v)) {
        mount();
        render();
      }
    }
  }
  function show() {
    const v = view;
    if (sheet || !v || !active(v)) return;
    const dialog = el("dialog", "cp-side-sheet");
    dialog.setAttribute("aria-label", title());
    const top = el("div", "cp-side-top");
    const refresh = button(
      "",
      t("刷新侧聊", "Refresh side chats"),
      () => load(v),
      "refresh",
    );
    const cancel = button("", t("关闭", "Close"), close, "close");
    top.append(el("h2", "", title()), refresh, cancel);
    const note = el("p", "cp-side-note");
    note.setAttribute("role", "status");
    const list = el("div", "cp-side-list");
    const more = button(
      "cp-side-more",
      t("加载更早的侧聊", "Load more side chats"),
      () => load(v, v.cursor),
    );
    more.textContent = more.getAttribute("aria-label");
    dialog.append(top, note, list, more);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close();
    });
    dialog.addEventListener("click", (event) => {
      if (
        event.target === dialog &&
        event.clientY < dialog.getBoundingClientRect().top
      )
        close();
    });
    sheet = { dialog, refresh, note, list, more };
    document.body.append(dialog);
    dialog.showModal();
    render();
    if (!v.updated || Date.now() - v.updated > 15000) void load(v);
  }
  function reset() {
    view?.request?.abort();
    close();
    trigger?.closest(".content-header")?.classList.remove("cp-in-side");
    trigger?.remove();
    backButton?.remove();
    view = trigger = backButton = null;
  }
  function sync() {
    const { device, thread } = route();
    if (!narrow.matches || !device || !thread) return reset();
    if (view && active(view)) return mount();
    reset();
    view = { device, thread, rows: new Map() };
    mount();
    void load(view);
  }
  const observer = new MutationObserver(() => {
    if (narrow.matches && (!trigger?.isConnected || (view && !active(view))))
      sync();
  });
  function start() {
    observer.observe(app, { subtree: true, childList: true });
    sync();
  }
  window.codexPhoneSideChats = { back: close };
  window.addEventListener("hashchange", sync);
  window.addEventListener("storage", sync);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) start();
  });
  window.addEventListener("pagehide", () => {
    observer.disconnect();
    reset();
  });
  narrow.addEventListener("change", sync);
  start();
})();
