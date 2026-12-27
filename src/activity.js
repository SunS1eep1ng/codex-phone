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
    const index = parts[1] === "device" ? 3 : 1;
    let device = "",
      thread = "";
    try {
      device =
        parts[1] === "device"
          ? decodeURIComponent(parts[2] || "")
          : localStorage.getItem("codexapp.activeDeviceId");
      if (parts[index] === "thread")
        thread = decodeURIComponent(parts[index + 1] || "");
    } catch {
      /* Local storage can be unavailable. */
    }
    return {
      device: validId(device) ? device : "",
      thread: validId(thread) ? thread : "",
    };
  }

  // Keep a short-lived projection in this document only. Never persist messages
  // or full thread/list responses, and never fetch histories to build the list.
  const feed = new Map(),
    older = new Map();
  const compact = () =>
    !!document.querySelector('meta[name="codex-phone-activity"][content="1"]');
  const preference = "codexPhone.activity.reminders";
  let reminders = true;
  try {
    reminders = localStorage.getItem(preference) !== "off";
  } catch {
    /* Use in-memory preferences when storage is disabled. */
  }
  let device = "",
    cursor = null,
    updated = 0,
    duration = 0;
  const activityEtags = new Map();
  let pending = new Map(),
    partial = false,
    blocked = false,
    request,
    liveTimer,
    liveConnected = false,
    refreshAgain = false,
    poll,
    toast,
    dismissTimer,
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
    completed: () => t("已完成", "Completed"),
    recent: () => t("最近更新", "Recent"),
  };
  const sections = {
    waiting: () => t("待处理", "Waiting"),
    failed: states.failed,
    running: states.running,
    unread: states.unread,
    completed: states.completed,
    recent: states.recent,
  };
  const group = (row) =>
    ["approval", "response"].includes(row.state) ? "waiting" : row.state;
  function classify(raw) {
    const type = raw.status?.type ?? raw.status;
    const turn = raw.turnStatus ?? raw.turns?.[raw.turns.length - 1]?.status;
    const flags = Array.isArray(raw.status?.activeFlags)
      ? raw.status.activeFlags
      : [];
    if (flags.includes("waitingOnApproval")) return "approval";
    if (flags.includes("waitingOnUserInput")) return "response";
    if (
      raw.inProgress === true ||
      [type, turn].some((s) =>
        ["active", "inProgress", "in_progress"].includes(s),
      )
    )
      return "running";
    if (type === "systemError" || type === "failed" || turn === "failed")
      return "failed";
    if (turn === "completed" || type === "completed") return "completed";
    return raw.hasUnreadTurn === true ? "unread" : "recent";
  }
  function rowOf(raw) {
    if (
      !validId(raw?.id) ||
      raw.ephemeral ||
      raw.archived ||
      raw.source?.subAgent ||
      raw.source === "subAgent"
    )
      return;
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
      state: classify(raw),
      resultAt: Number.isFinite(raw.resultAt) ? raw.resultAt : 0,
      unread: raw.hasUnreadTurn === true,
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
    const etag = path.startsWith("/phone-api/activity")
      ? activityEtags.get(path)
      : null;
    const response = await fetch(path, {
      signal,
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      ...(etag ? { headers: { "If-None-Match": etag } } : {}),
      ...(body
        ? {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(etag ? { "If-None-Match": etag } : {}),
            },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (response.status === 304) return { __notModified: true };
    if (!response.ok)
      throw Object.assign(Error("activity_request"), {
        status: response.status,
      });
    if (path.startsWith("/phone-api/activity")) {
      const next = response.headers?.get?.("etag");
      if (next) activityEtags.set(path, next);
    }
    return response.json();
  }
  async function load(signal, after) {
    const query = new URLSearchParams();
    if (device) query.set("deviceId", device);
    if (after) query.set("cursor", after);
    if (compact()) {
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
  function dismiss() {
    clearTimeout(dismissTimer);
    toast?.remove();
    toast = null;
  }
  function reset() {
    liveConnected = false;
    clearTimeout(poll);
    clearTimeout(liveTimer);
    liveTimer = null;
    refreshAgain = false;
    request?.abort();
    request = null;
    dismiss();
    feed.clear();
    older.clear();
    activityEtags.clear();
    pending.clear();
    cursor = null;
    updated = 0;
    partial = blocked = false;
    badge();
  }
  function projection(includeOlder = false) {
    const all = new Map(feed);
    if (includeOlder)
      for (const [id, row] of older) if (!all.has(id)) all.set(id, row);
    for (const [id, state] of pending) {
      const row = all.get(id) ||
        older.get(id) || {
          id,
          name:
            t("待处理的会话", "Thread awaiting attention") +
            " · " +
            id.slice(-6),
          date: 0,
        };
      all.set(id, { ...row, state });
    }
    return all;
  }
  function badge() {
    const inbox = window.codexPhoneInbox;
    const count = inbox?.count() || 0;
    if (ui?.inbox) {
      const label = t("待办", "Inbox") + (count ? " " + count : "");
      ui.inbox.textContent = label;
      ui.inbox.setAttribute("aria-label", label);
      ui.inbox.classList.toggle("cp-act-waiting", count > 0);
    }
    const attention =
      reminders &&
      (count > 0 ||
        [...projection().values()].some(
          (row) => row.unread || ["waiting", "failed"].includes(group(row)),
        ));
    for (const node of document.querySelectorAll(".cp-act-trigger")) {
      node.classList.toggle("cp-act-attention", attention);
      node.setAttribute(
        "aria-label",
        attention
          ? t("活动，有新进展", "Activity, updates available")
          : t("活动", "Activity"),
      );
    }
  }
  function remind(previous, since) {
    if (
      ui ||
      !reminders ||
      !since ||
      document.hidden ||
      navigator.onLine === false ||
      document.querySelector(
        "dialog[open],#codex-phone-recovery-notice,.mobile-drawer,.diff-viewer-backdrop,.image-modal-backdrop",
      )
    )
      return;
    const current = route();
    const priority = ["approval", "response", "failed", "completed", "unread"];
    const changes = [...projection().values()]
      .filter((row) => {
        // The inbox already surfaces these, including the active conversation.
        if (window.codexPhoneInbox && group(row) === "waiting") return false;
        if (!priority.includes(row.state) || row.id === current.thread)
          return false;
        const last = previous.get(row.id);
        if (!last) return group(row) === "waiting" || row.date >= since - 1000;
        if (row.state === last.state)
          return (
            ["failed", "completed"].includes(row.state) &&
            row.resultAt > last.resultAt
          );
        // A resolved request and an unchanged old result can share the same row.
        return (
          group(row) === "waiting" ||
          last.state === "running" ||
          row.date > last.date ||
          row.resultAt > last.resultAt ||
          row.state === "unread"
        );
      })
      .sort(
        (a, b) =>
          priority.indexOf(a.state) - priority.indexOf(b.state) ||
          b.date - a.date,
      );
    if (!changes.length) return;
    dismiss();
    const row = changes[0];
    toast = el("div", "cp-act-toast");
    toast.setAttribute("role", "status");
    const open = button(
      "cp-act-jump",
      states[row.state]() + " · " + row.name,
      () => {
        dismiss();
        if (
          !device ||
          current.device !== route().device ||
          current.device !== device
        )
          return;
        show();
        choose(row.id);
      },
    );
    open.append(
      el("strong", "", states[row.state]()),
      el("span", "", row.name),
    );
    toast.append(
      open,
      button("cp-act-dismiss", t("关闭提醒", "Dismiss"), dismiss, "close"),
    );
    document.body.append(toast);
    dismissTimer = setTimeout(dismiss, 8000);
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
  // One read at a time. Older gateways are only queried on demand; their
  // unfiltered thread/list is too expensive to use for foreground reminders.
  function schedule(delay) {
    clearTimeout(poll);
    if (
      !narrow.matches ||
      document.hidden ||
      navigator.onLine === false ||
      blocked ||
      !device ||
      (!ui && (!reminders || !compact()))
    )
      return;
    const busy = [...feed.values()].some((row) => row.state === "running");
    poll = setTimeout(
      () => {
        if (device !== route().device) return syncRoute();
        if (
          ui
            ? ui.search.value || ui.list.scrollTop > 12
            : !document.querySelector(".cp-act-trigger") ||
              document.querySelector(
                "dialog[open],.diff-viewer-backdrop,.image-modal-backdrop",
              )
        )
          return schedule();
        void refresh();
      },
      // With a live socket this is just a safety check for missed events.
      delay ?? (liveConnected ? 120000 : ui || busy ? 20000 : 45000),
    );
  }
  function syncRoute() {
    const target = route().device;
    if (device !== target) {
      reset();
      device = target;
    }
    schedule(updated ? undefined : 8000);
  }
  function loading() {
    ui.refresh.disabled = true;
    ui.refresh.classList.add("busy");
    ui.more.disabled = true;
    ui.notice.hidden = true;
    ui.sync.textContent = updated
      ? t("正在更新…", "Refreshing…")
      : t("正在读取电脑会话…", "Loading conversations…");
    if (!updated) render();
  }
  // Coalesce bursts, with one trailing read when a change races a snapshot.
  function refreshSoon() {
    if (
      liveTimer ||
      !narrow.matches ||
      document.hidden ||
      !device ||
      blocked ||
      (!ui && !reminders) ||
      navigator.onLine === false
    )
      return;
    clearTimeout(poll);
    liveTimer = setTimeout(() => {
      liveTimer = null;
      if (device !== route().device) return syncRoute();
      if (request) refreshAgain = true;
      else void refresh();
    }, 300);
  }
  async function refresh(more = false) {
    if (
      request ||
      document.hidden ||
      device !== route().device ||
      !narrow.matches
    )
      return;
    if (!device) {
      if (ui) warn(t("请先连接电脑。", "Connect to a computer first."));
      return;
    }
    clearTimeout(poll);
    const after = more ? cursor : null;
    const ctrl = (request = new AbortController());
    const timeout = setTimeout(() => ctrl.abort(), 15000);
    const started = performance.now();
    if (ui) loading();
    try {
      const page = await load(ctrl.signal, after);
      if (request !== ctrl || device !== route().device) return;
      if (page?.__notModified) {
        duration = performance.now() - started;
        updated = Date.now();
        if (ui) showSync();
        return;
      }
      if (!Array.isArray(page?.data)) throw Error("invalid_activity");
      const rows = page.data.map(rowOf).filter(Boolean);
      const next =
        typeof page.nextCursor === "string" &&
        page.nextCursor !== after &&
        page.nextCursor
          ? page.nextCursor
          : null;
      blocked = false;
      if (after) {
        for (const row of rows)
          if (!feed.has(row.id) && !older.has(row.id)) older.set(row.id, row);
        cursor = next;
      } else {
        const previous = projection();
        const since = partial ? 0 : updated;
        partial = !!page.pendingUnavailable;
        pending = pendingOf(Array.isArray(page.pending) ? page.pending : []);
        if (!next) older.clear();
        if (!older.size) cursor = next;
        feed.clear();
        for (const row of rows) {
          older.delete(row.id);
          feed.set(row.id, row);
        }
        duration = performance.now() - started;
        updated = Date.now();
        window.codexPhoneInbox?.activityUpdated();
        if (!partial) remind(previous, since);
        badge();
      }
      if (ui) {
        if (partial)
          warn(
            t(
              "未能同步待处理请求，稍后可重试。",
              "Some pending requests could not be synced.",
            ),
          );
        render();
        showSync();
      }
    } catch (e) {
      if (request !== ctrl || device !== route().device) return;
      const auth = [401, 403, 409].includes(e.status);
      if (auth) {
        reset();
        request = ctrl;
        blocked = true;
      }
      if (ui) {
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
      }
    } finally {
      clearTimeout(timeout);
      if (request === ctrl) {
        request = null;
        if (ui) {
          ui.refresh.disabled = ui.more.disabled = false;
          ui.refresh.classList.remove("busy");
        }
        if (refreshAgain) {
          refreshAgain = false;
          refreshSoon();
        } else schedule();
      }
    }
  }

  const glyphs = {
    close: "M6 6l12 12M18 6 6 18",
    completed: "m4 13 5 5L20 6",
    bell: "M5 10a7 7 0 0 1 14 0v3l2 4H3l2-4v-3m5 10a3 3 0 0 0 4 0",
    muted: "M3 3l18 18M9 4a7 7 0 0 1 10 6v3M5 7v6l-2 4h14m-7 3a3 3 0 0 0 4 0",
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
  function hasComposerDraft() {
    const composer = document.querySelector(".thread-composer");
    return !!(
      composer?.querySelector(
        ".thread-composer-attachment,.thread-composer-file-chip,.thread-composer-folder-chip,.thread-composer-skill-chip",
      ) ||
      composer?.querySelector(".thread-composer-input")?.value?.length ||
      composer
        ?.querySelector('[contenteditable="true"]')
        ?.textContent?.trim() ||
      [...document.querySelectorAll('input[type="file"]')].some(
        (n) => n.files?.length,
      )
    );
  }
  function choose(id, target = device, warning = warn) {
    const current = route();
    if (!target || target !== current.device || !validId(id)) return false;
    if (current.thread === id) {
      close();
      return true;
    }
    if (hasComposerDraft()) {
      warning(
        t(
          "当前会话有未发送的草稿或附件，请返回处理后再切换。",
          "Return to the current thread to handle your draft or attachments first.",
        ),
      );
      return false;
    }
    const prefix = "/device/" + encodeURIComponent(target);
    close();
    location.hash = "#" + prefix + "/thread/" + encodeURIComponent(id);
    return true;
  }
  function item(row, current) {
    const { id, name, state, date, project } = row;
    const b = button("cp-act-row", name + " · " + states[state](), () => {
      if (group(row) === "waiting" && window.codexPhoneInbox?.openThread(id))
        return;
      choose(id);
    });
    b.dataset.state = state;
    b.dataset.id = id;
    if (row.unread) b.classList.add("cp-act-unread");
    if (id === current) b.setAttribute("aria-current", "page");
    const indicator = el("span", "cp-act-mark");
    indicator.append(
      icon(
        state === "running"
          ? "activity"
          : ["response", "completed"].includes(state)
            ? state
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
    if (id === current)
      sub.append(el("span", "cp-act-current", t("当前", "Current")));
    main.append(el("span", "cp-act-title", name), sub);
    const stamp = el("span", "cp-act-time", relativeTime(date));
    b.append(indicator, main, stamp, icon("arrow"));
    return b;
  }
  function render() {
    const scroll = ui.list.scrollTop;
    const top = ui.list.getBoundingClientRect().top;
    const anchor =
      scroll &&
      [...ui.rows.querySelectorAll(".cp-act-row")].find(
        (b) => b.getBoundingClientRect().bottom > top,
      );
    const oldTop = anchor && anchor.getBoundingClientRect().top;
    const query = ui.search.value.trim().toLowerCase();
    const result = Object.fromEntries(
      Object.keys(sections).map((key) => [key, []]),
    );
    const unread = [];
    for (const row of [...projection(true).values()].sort(
      (a, b) => b.date - a.date,
    )) {
      if (
        query &&
        !(row.name + " " + (row.project || "")).toLowerCase().includes(query)
      )
        continue;
      result[group(row)].push(row);
      if (row.unread) unread.push(row);
    }
    for (const filter of ui.filters.children) {
      const key = filter.dataset.tab;
      filter.setAttribute("aria-pressed", String(tab === key));
      if (key !== "all") {
        const count = key === "unread" ? unread.length : result[key].length;
        filter.lastChild.textContent = String(count);
        filter.setAttribute("aria-label", sections[key]() + " " + count);
      }
    }
    if (tab === "unread") result.unread = unread;
    const current = route().thread;
    const fragment = document.createDocumentFragment();
    for (const [key, rows] of Object.entries(result)) {
      if (!rows.length || (tab !== "all" && tab !== key)) continue;
      fragment.append(el("h3", "cp-act-heading", sections[key]()));
      for (const row of rows) fragment.append(item(row, current));
    }
    if (!fragment.childElementCount) {
      if (!updated && request && ui.notice.hidden) {
        for (let i = 0; i < 5; i++)
          fragment.append(el("div", "cp-act-skeleton"));
      } else if (updated) {
        const message = query
          ? t("没有匹配的会话", "No matches")
          : tab === "all"
            ? t("暂无活动", "No activity yet")
            : t("当前列表没有此类会话", "No threads in this category");
        fragment.append(el("div", "cp-act-empty", message));
      }
    }
    ui.more.hidden = !cursor;
    const focused = document.activeElement;
    const byId = (id) =>
      [...ui.rows.querySelectorAll(".cp-act-row")].find(
        (b) => b.dataset.id === id,
      );
    ui.rows.replaceChildren(fragment);
    if (focused?.classList.contains("cp-act-row"))
      byId(focused.dataset.id)?.focus({ preventScroll: true });
    const restored = anchor && byId(anchor.dataset.id);
    if (restored)
      ui.list.scrollTop += restored.getBoundingClientRect().top - oldTop;
    else ui.list.scrollTop = scroll;
  }
  function close() {
    if (!ui) return false;
    const { panel } = ui;
    ui = null;
    request?.abort();
    request = null;
    panel.close();
    panel.remove();
    schedule();
    queueMicrotask(() =>
      window.dispatchEvent(new Event("codex-phone-activity-closed")),
    );
    return true;
  }
  function show() {
    if (ui || !narrow.matches) return;
    dismiss();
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
    top.append(back, el("h2", "", heading));
    const inbox =
      window.codexPhoneInbox &&
      button("cp-act-inbox", "", () => window.codexPhoneInbox.open());
    if (inbox) top.append(inbox);
    if (compact()) {
      const toggle = button("cp-act-icon", "", () => {
        reminders = !reminders;
        badge();
        window.codexPhoneInbox?.activityUpdated();
        try {
          localStorage.setItem(preference, reminders ? "on" : "off");
        } catch {
          /* Prefer in-memory settings when storage is unavailable. */
        }
        setLabel();
        warn(
          reminders
            ? t(
                "已开启应用内提醒，离开应用后暂停。",
                "In-app alerts are on while you're here.",
              )
            : t("已关闭应用内提醒。", "In-app alerts are off."),
        );
      });
      function setLabel() {
        const label = t("应用内提醒", "In-app alerts");
        toggle.setAttribute("aria-label", label);
        toggle.setAttribute("aria-pressed", String(reminders));
        toggle.title = label;
        toggle.replaceChildren(icon(reminders ? "bell" : "muted"));
      }
      setLabel();
      top.append(toggle);
    }
    top.append(retry);
    const searchBar = el("label", "cp-act-search");
    const search = el("input", "");
    search.type = "search";
    search.autocomplete = "off";
    search.placeholder = t("搜索会话或项目", "Search threads or projects");
    search.setAttribute("aria-label", search.placeholder);
    searchBar.append(icon("search"), search);
    const filters = el("div", "cp-act-filters");
    tab = "all";
    for (const key of [
      "all",
      "waiting",
      "running",
      "unread",
      "completed",
      "failed",
    ]) {
      const text = key === "all" ? t("全部", "All") : sections[key]();
      const filter = button("cp-act-filter", text, () => {
        tab = key;
        list.scrollTop = 0;
        filter.scrollIntoView({ inline: "nearest", block: "nearest" });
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
      inbox,
      list,
      rows,
      filters,
      notice,
      search,
      more,
      sync,
      refresh: retry,
    };
    badge();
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
    if (request) loading();
    else if (Date.now() - updated > 8000) refresh();
    else schedule();
  }
  function attach() {
    if (!narrow.matches) return;
    if (!device && route().device) syncRoute();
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
    badge();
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
      reset();
      return;
    }
    syncRoute();
    attach();
    observe.observe(document.body, { childList: true, subtree: true });
  }
  window.addEventListener("hashchange", () => {
    close();
    dismiss();
    syncRoute();
  });
  window.addEventListener("pagehide", () => {
    close();
    reset();
  });
  function resume() {
    if (device !== route().device) {
      close();
      syncRoute();
    } else if (updated && Date.now() - updated > 8000) schedule(500);
    else schedule(updated ? undefined : 8000);
  }
  function suspend() {
    liveConnected = false;
    clearTimeout(poll);
    clearTimeout(liveTimer);
    liveTimer = null;
    refreshAgain = false;
    dismiss();
  }
  window.addEventListener("offline", suspend);
  window.addEventListener("online", resume);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) syncRoute();
  });
  document.addEventListener("visibilitychange", () =>
    document.hidden ? suspend() : resume(),
  );
  narrow.addEventListener("change", resize);
  window.addEventListener("codex-phone-live", ({ detail }) => {
    if (!window.codexPhoneInbox || !device || detail?.deviceId !== device)
      return;
    if (detail.type === "sync") liveConnected = true;
    if (detail.type === "offline" && liveConnected) {
      liveConnected = false;
      schedule(1000);
    }
    if (["sync", "activity", "pending", "resolved"].includes(detail.type))
      refreshSoon();
  });
  window.codexPhoneActivity = {
    back: close,
    route,
    choose,
    validId,
    t,
    icon,
    el,
    button,
    reminders: () => reminders,
    title: (id) => feed.get(id)?.name || older.get(id)?.name,
    inboxChanged(items) {
      pending = pendingOf(items);
      badge();
      if (ui) render();
      refreshSoon();
    },
  };
  resize();
})();
