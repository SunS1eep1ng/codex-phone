// Android also injects this module into earlier authenticated WebViews.
(() => {
  if (window.codexPhoneActivity || !document.getElementById("app")) return;
  const narrow = matchMedia("(max-width: 767px)");
  const zh = () =>
    (document.documentElement.lang || navigator.language)
      .toLowerCase()
      .startsWith("zh");
  const t = (cn, en) => (zh() ? cn : en);
  const validId = (value) =>
    typeof value === "string" && /^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(value);
  function route() {
    const parts = location.hash.split("?")[0].split("/");
    let device = "";
    try {
      device =
        parts[1] === "device"
          ? decodeURIComponent(parts[2])
          : localStorage.getItem("codexapp.activeDeviceId");
    } catch {
      /* Local storage can be unavailable. */
    }
    const index = parts[1] === "device" ? 3 : 1;
    return {
      device: validId(device) ? device : "",
      thread: parts[index] === "thread" ? parts[index + 1] : "",
    };
  }

  // Keep a short-lived projection in this document only. Never persist messages
  // or full thread/list responses, and never fetch histories to build the list.
  const feed = new Map();
  let device = "",
    cursor = null,
    updated = 0,
    duration = 0;
  let pending = new Map(),
    partial = false,
    paged = false,
    request,
    poll,
    ui,
    tab = "all";
  const clean = (value, limit) =>
    typeof value === "string"
      ? value
          .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, limit)
      : "";
  const states = {
    approval: () => t("等待审批", "Approval"),
    response: () => t("等你回复", "Reply needed"),
    running: () => t("进行中", "Running"),
    unread: () => t("未读", "Unread"),
    failed: () => t("出错", "Error"),
    recent: () => t("最近更新", "Recent"),
  };
  function rowOf(raw) {
    if (
      !validId(raw?.id) ||
      raw.ephemeral ||
      raw.source?.subAgent ||
      raw.source === "subAgent"
    )
      return;
    const type = raw.status?.type || raw.status;
    const flags = Array.isArray(raw.status?.activeFlags)
      ? raw.status.activeFlags
      : [];
    const state = flags.includes("waitingOnApproval")
      ? "approval"
      : flags.includes("waitingOnUserInput")
        ? "response"
        : raw.inProgress === true || type === "active" || type === "inProgress"
          ? "running"
          : type === "systemError" || type === "failed"
            ? "failed"
            : raw.hasUnreadTurn === true
              ? "unread"
              : "recent";
    const project = clean(raw.project || raw.cwd, 4096)
      .split(/[\\/]/)
      .filter(Boolean)
      .pop();
    const time = Number(raw.updatedAt || raw.createdAt);
    return {
      id: raw.id,
      name:
        clean(raw.name, 140) ||
        clean(raw.preview, 100) ||
        t("未命名会话", "Untitled thread"),
      project: clean(project, 52),
      state,
      date:
        Number.isFinite(time) && time > 0 ? time * (time < 1e12 ? 1000 : 1) : 0,
    };
  }
  function pendingOf(items) {
    const tasks = new Map();
    for (const item of items) {
      const p = item?.params;
      const id =
        p?.threadId ||
        p?.thread_id ||
        p?.conversationId ||
        p?.conversation_id ||
        item?.conversationId ||
        item?.threadId;
      if (!validId(id)) continue;
      const approval = /approval|permissions/i.test(item.method || "");
      if (approval || !tasks.has(id))
        tasks.set(id, approval ? "approval" : "response");
    }
    return tasks;
  }

  async function json(path, signal, body) {
    const response = await fetch(path, {
      signal,
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      ...(body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (!response.ok)
      throw Object.assign(Error("activity_request"), {
        status: response.status,
      });
    return response.json();
  }
  async function load(signal, after) {
    const query = new URLSearchParams();
    if (device) query.set("deviceId", device);
    if (after) query.set("cursor", after);
    if (
      document.querySelector('meta[name="codex-phone-activity"][content="1"]')
    ) {
      return json("/phone-api/activity?" + query, signal);
    }
    // Earlier gateways have two authenticated endpoints. Start both in parallel.
    const list = json("/codex-api/rpc", signal, {
      method: "thread/list",
      params: {
        limit: 20,
        sortKey: "updated_at",
        modelProviders: [],
        archived: false,
        cursor: after,
      },
      ...(device ? { deviceId: device } : {}),
    });
    const requests = after
      ? null
      : json("/codex-api/server-requests/pending?" + query, signal).catch(
          (error) => {
            if (error.status === 401 || error.status === 403) throw error;
            return null;
          },
        );
    const [response, approvals] = await Promise.all([list, requests]);
    return {
      ...response?.result,
      pending: approvals?.data,
      pendingUnavailable: !after && !Array.isArray(approvals?.data),
    };
  }
  function reset() {
    feed.clear();
    pending.clear();
    cursor = null;
    updated = 0;
    partial = paged = false;
  }
  function showSync() {
    const time = new Date(updated).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const elapsed =
      duration < 1000
        ? Math.round(duration) + " ms"
        : (duration / 1000).toFixed(1) + " s";
    ui.sync.textContent = t("更新于 ", "Updated ") + time + " · " + elapsed;
  }
  async function refresh(more = false) {
    if (!ui || request || document.hidden || device !== route().device) return;
    const after = more ? cursor : null;
    const ctrl = (request = new AbortController());
    const timeout = setTimeout(() => ctrl.abort(), 15000);
    const started = performance.now();
    ui.refresh.disabled = true;
    ui.refresh.classList.add("busy");
    ui.more.disabled = true;
    ui.notice.hidden = true;
    ui.sync.textContent = updated
      ? t("正在更新…", "Refreshing…")
      : t("正在读取电脑会话…", "Loading conversations…");
    if (!updated) render();
    try {
      const page = await load(ctrl.signal, after);
      if (request !== ctrl || !ui || device !== route().device) return;
      if (!Array.isArray(page?.data)) throw Error("invalid_activity");
      const rows = page.data.map(rowOf).filter(Boolean);
      if (!after) {
        pending = pendingOf(Array.isArray(page.pending) ? page.pending : []);
        partial = !!page.pendingUnavailable;
        feed.clear();
      }
      for (const row of rows) if (!feed.has(row.id)) feed.set(row.id, row);
      cursor =
        typeof page.nextCursor === "string" &&
        page.nextCursor !== after &&
        page.nextCursor
          ? page.nextCursor
          : null;
      paged = !!after;
      if (!after) {
        duration = performance.now() - started;
        updated = Date.now();
      }
      if (partial)
        warn(
          t(
            "未能同步待处理请求，稍后可重试。",
            "Some pending requests could not be synced.",
          ),
        );
      render();
      showSync();
    } catch (e) {
      if (request !== ctrl || !ui) return;
      const auth = [401, 403, 409].includes(e.status);
      if (auth) reset();
      ui.sync.textContent = updated
        ? t("显示上次结果", "Showing previous results")
        : t("暂时无法同步", "Sync unavailable");
      warn(
        auth
          ? t("请重新连接这台电脑。", "Reconnect to this computer.")
          : t(
              "连接超时或中断，请点右上角重试。",
              "Connection interrupted. Tap refresh to retry.",
            ),
      );
      render();
    } finally {
      clearTimeout(timeout);
      if (request === ctrl) {
        request = null;
        ui.refresh.disabled = ui.more.disabled = false;
        ui.refresh.classList.remove("busy");
      }
    }
  }

  const glyphs = {
    activity: "M2 12h5l3-8 4 16 3-8h5",
    back: "M20 12H4m7-7-7 7 7 7",
    refresh: "M20 10a8.2 8.2 0 1 0-.5 6M20 4v6h-6",
    search: "M16.5 16.5 21 21M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0",
    project: "M3 7v12h18V7H11L9 4H3v3Zm0 2h18",
    arrow: "M9 6l6 6-6 6",
    approval: "M12 7v6m0 3v.3M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0",
    response: "M3 5h18v12H9l-6 4V5Zm4 5h10",
    recent: "M12 6v6l4 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0",
  };
  function icon(key) {
    const ns = "http://www.w3.org/2000/svg",
      svg = document.createElementNS(ns, "svg"),
      path = document.createElementNS(ns, "path");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "cp-pulse-icon");
    path.setAttribute("d", glyphs[key]);
    svg.append(path);
    return svg;
  }
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  function button(cls, name, handler, glyph) {
    const b = el("button", cls);
    b.type = "button";
    b.setAttribute("aria-label", name);
    if (glyph) b.append(icon(glyph));
    b.addEventListener("click", handler);
    return b;
  }
  function warn(text) {
    ui.notice.textContent = text;
    ui.notice.hidden = false;
  }
  function relativeTime(ms) {
    if (!ms) return "";
    const delta = Math.max(0, Math.floor((Date.now() - ms) / 60000));
    if (delta < 1) return t("刚刚", "now");
    if (delta < 60) return delta + t(" 分钟前", "m");
    if (delta < 1440) return Math.floor(delta / 60) + t(" 小时前", "h");
    if (delta < 10080) return Math.floor(delta / 1440) + t(" 天前", "d");
    const d = new Date(ms);
    return d.getMonth() + 1 + "/" + d.getDate();
  }
  function choose(id) {
    const current = route();
    if (!ui || device !== current.device || !validId(id)) return;
    if (current.thread === id) {
      close();
      return;
    }
    const composer = document.querySelector(".thread-composer");
    if (
      composer?.querySelector(
        ".thread-composer-attachment,.thread-composer-file-chip,.thread-composer-folder-chip,.thread-composer-skill-chip",
      ) ||
      composer?.querySelector(".thread-composer-input")?.value?.length ||
      composer?.querySelector('[contenteditable="true"]')?.textContent?.trim()
    ) {
      warn(
        t(
          "当前会话有未发送的草稿或附件，请返回处理后再切换。",
          "Return to the current thread to handle your draft or attachments first.",
        ),
      );
      return;
    }
    const prefix = device ? "/device/" + encodeURIComponent(device) : "";
    close();
    location.hash = "#" + prefix + "/thread/" + encodeURIComponent(id);
  }
  function item(row) {
    const { id, name, state, date, project } = row;
    const b = button("cp-act-row", name + " · " + states[state](), () =>
      choose(id),
    );
    b.dataset.state = state;
    if (id === route().thread) b.setAttribute("aria-current", "page");
    const indicator = el("span", "cp-act-mark");
    indicator.append(
      icon(
        state === "running"
          ? "activity"
          : state === "response"
            ? "response"
            : ["approval", "failed"].includes(state)
              ? "approval"
              : "recent",
      ),
    );
    const main = el("span", "cp-act-body");
    const sub = el("span", "cp-act-sub");
    if (project) {
      const folder = el("span", "cp-act-project");
      folder.append(icon("project"), el("span", "", project));
      sub.append(folder);
    }
    if (state !== "recent")
      sub.append(el("span", "cp-act-state", states[state]()));
    if (id === route().thread)
      sub.append(el("span", "cp-act-current", t("当前", "Current")));
    main.append(el("span", "cp-act-title", name), sub);
    const stamp = el("span", "cp-act-time", relativeTime(date));
    b.append(indicator, main, stamp, icon("arrow"));
    return b;
  }
  function render() {
    const scroll = ui.list.scrollTop;
    const query = ui.search.value.trim().toLowerCase();
    const result = { waiting: [], running: [], recent: [] };
    const all = new Map(feed);
    for (const [id, state] of pending) {
      const row = all.get(id) || {
        id,
        name:
          t("待处理的会话", "Thread awaiting attention") + " · " + id.slice(-6),
        date: 0,
      };
      all.set(id, { ...row, state });
    }
    for (const row of [...all.values()].sort((a, b) => b.date - a.date)) {
      if (
        query &&
        !(row.name + " " + (row.project || "")).toLowerCase().includes(query)
      )
        continue;
      const group = ["approval", "response"].includes(row.state)
        ? "waiting"
        : row.state === "running"
          ? "running"
          : "recent";
      result[group].push(row);
    }
    for (const filter of ui.filters.children) {
      const key = filter.dataset.tab;
      filter.setAttribute("aria-pressed", String(tab === key));
      if (key !== "all")
        filter.lastChild.textContent = String(result[key].length);
    }
    const fragment = document.createDocumentFragment();
    const titles = {
      waiting: t("待处理", "Needs attention"),
      running: t("进行中", "Running"),
      recent: t("最近更新", "Recent"),
    };
    for (const [key, rows] of Object.entries(result)) {
      if (!rows.length || (tab !== "all" && tab !== key)) continue;
      fragment.append(el("h3", "cp-act-heading", titles[key]));
      for (const row of rows) fragment.append(item(row));
    }
    if (!fragment.childElementCount) {
      if (!updated && request && ui.notice.hidden) {
        for (let i = 0; i < 5; i++)
          fragment.append(el("div", "cp-act-skeleton"));
      } else {
        const message = query
          ? t("没有匹配的会话", "No matches")
          : tab === "running"
            ? t("当前列表没有进行中的任务", "No running tasks in this list")
            : tab === "waiting"
              ? t(
                  "当前列表没有待处理的请求",
                  "No pending requests in this list",
                )
              : t("暂无活动", "No activity yet");
        if (updated) fragment.append(el("div", "cp-act-empty", message));
      }
    }
    ui.more.hidden = !cursor;
    const focused = document.activeElement;
    if (focused?.classList.contains("cp-act-row")) {
      const match = [...fragment.querySelectorAll(".cp-act-row")].find(
        (b) =>
          b.getAttribute("aria-label") === focused.getAttribute("aria-label"),
      );
      ui.rows.replaceChildren(fragment);
      match?.focus({ preventScroll: true });
    } else ui.rows.replaceChildren(fragment);
    ui.list.scrollTop = scroll;
  }
  function close() {
    if (!ui) return false;
    const { panel } = ui;
    ui = null;
    request?.abort();
    request = null;
    clearInterval(poll);
    panel.close();
    panel.remove();
    return true;
  }
  function show() {
    if (ui || !narrow.matches) return;
    const target = route().device;
    if (device !== target) {
      reset();
      device = target;
    }
    document.querySelector(".mobile-drawer-backdrop")?.click();
    const panel = el("dialog", "cp-act");
    const heading = t("活动", "Activity");
    panel.setAttribute("aria-label", heading);
    const top = el("div", "cp-act-top");
    const retry = button(
      "cp-act-icon",
      t("刷新活动", "Refresh activity"),
      () => refresh(),
      "refresh",
    );
    const back = button("cp-act-icon", t("返回", "Back"), close, "back");
    top.append(back, el("h2", "", heading), retry);
    const searchBar = el("label", "cp-act-search");
    const search = el("input", "");
    search.type = "search";
    search.autocomplete = "off";
    search.placeholder = t("搜索会话或项目", "Search threads or projects");
    search.setAttribute("aria-label", search.placeholder);
    searchBar.append(icon("search"), search);
    const filters = el("div", "cp-act-filters");
    tab = "all";
    for (const [key, text] of [
      ["all", t("全部", "All")],
      ["running", t("进行中", "Running")],
      ["waiting", t("待处理", "Waiting")],
    ]) {
      const filter = button("cp-act-filter", text, () => {
        tab = key;
        list.scrollTop = 0;
        render();
      });
      filter.dataset.tab = key;
      filter.append(text);
      if (key !== "all") filter.append(el("span", "", "0"));
      filters.append(filter);
    }
    const notice = el("div", "cp-act-notice");
    notice.hidden = true;
    notice.setAttribute("role", "status");
    const list = el("div", "cp-act-list");
    const rows = el("div", "cp-act-rows");
    const more = button(
      "cp-act-more",
      t("加载更早的会话", "Load older conversations"),
      () => refresh(true),
    );
    more.textContent = more.getAttribute("aria-label");
    const sync = el("div", "cp-act-sync");
    sync.title = t("更新时间和本次请求耗时", "Last update and request time");
    list.append(rows, more);
    panel.append(top, searchBar, filters, notice, list, sync);
    ui = {
      panel,
      list,
      rows,
      filters,
      notice,
      search,
      more,
      sync,
      refresh: retry,
    };
    search.addEventListener("input", () => {
      list.scrollTop = 0;
      render();
    });
    panel.addEventListener("cancel", (e) => {
      e.preventDefault();
      close();
    });
    document.body.append(panel);
    panel.showModal();
    if (updated) {
      render();
      showSync();
      if (partial) warn(t("待处理请求未同步", "Pending requests unavailable"));
    }
    if (Date.now() - updated > 8000) refresh();
    // Pause while the user is searching or paging through older work.
    poll = setInterval(() => {
      if (
        ui &&
        !paged &&
        !document.hidden &&
        !ui.search.value &&
        ui.list.scrollTop < 12 &&
        Date.now() - updated > 16000
      )
        refresh();
    }, 20000);
  }
  function attach() {
    if (!narrow.matches) return;
    const title = t("活动", "Activity");
    for (const parent of document.querySelectorAll(
      ".thread-composer-controls, .mobile-drawer .sidebar-scrollable",
    )) {
      if (parent.querySelector(".cp-act-trigger")) continue;
      const drawer = parent.classList.contains("sidebar-scrollable");
      const anchor = parent.querySelector(
        drawer ? ".sidebar-skills-link" : ".thread-composer-actions",
      );
      if (!anchor) continue;
      const b = button(
        "cp-act-trigger " + (drawer ? "cp-act-drawer" : "cp-act-inline"),
        title,
        show,
        "activity",
      );
      b.append(el("span", "", title));
      anchor.before(b);
      if (!drawer) parent.classList.add("cp-has-activity");
    }
  }
  const targets =
    ".thread-composer-controls,.thread-composer-actions,.mobile-drawer,.sidebar-scrollable,.sidebar-skills-link";
  const observe = new MutationObserver((records) => {
    if (!narrow.matches) return;
    for (const { addedNodes } of records)
      for (const node of addedNodes) {
        if (
          node.nodeType === 1 &&
          (node.matches(targets) ||
            (node.firstElementChild && node.querySelector(targets)))
        )
          return attach();
      }
  });
  function resize() {
    observe.disconnect();
    if (!narrow.matches) {
      close();
      return;
    }
    attach();
    observe.observe(document.body, { childList: true, subtree: true });
  }
  window.addEventListener("hashchange", () => {
    close();
    if (route().device !== device) reset();
  });
  window.addEventListener("pagehide", () => {
    close();
    reset();
  });
  document.addEventListener("visibilitychange", () => {
    if (
      ui &&
      !document.hidden &&
      !paged &&
      !ui.search.value &&
      Date.now() - updated > 8000
    )
      refresh();
  });
  narrow.addEventListener("change", resize);
  window.codexPhoneActivity = { back: close };
  resize();
})();
