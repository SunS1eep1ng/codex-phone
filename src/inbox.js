/* One queue for all conversations. Live messages invalidate snapshots only.
 * Never send answers from a timer, a reconnect or the normal chat composer. */
(() => {
  const activity = window.codexPhoneActivity;
  if (
    !activity?.route ||
    window.codexPhoneInbox ||
    !document.querySelector(
      'meta[name="codex-phone-interactions"][content="1"]',
    )
  )
    return;

  const { route, t, validId, el, button, icon } = activity;
  const question = "item/tool/requestUserInput";
  const command = "item/commandExecution/requestApproval";
  const file = "item/fileChange/requestApproval";
  const permission = "item/permissions/requestApproval";
  const kinds = {
    [question]: () => t("等你回答", "Question"),
    [command]: () => t("运行命令", "Run command"),
    [file]: () => t("修改文件", "Edit files"),
    [permission]: () => t("权限申请", "Permissions"),
  };
  const text = (value) => (typeof value === "string" ? value : "");
  const kind = (item) =>
    Object.hasOwn(kinds, item.method)
      ? kinds[item.method]()
      : t("需要处理", "Action needed");
  const title = (item) =>
    activity.title(item.conversationId) ||
    (item.conversationId === route().thread
      ? t("当前会话", "Current thread")
      : t("会话 ", "Thread ") + item.conversationId.slice(-6));
  function preview(item) {
    const p = item.params;
    return (
      text(p.questions?.[0]?.question) ||
      text(p.reason) ||
      text(p.command) ||
      title(item)
    );
  }
  function action(label, handler, cls = "") {
    const node = button(cls, label, handler);
    node.textContent = label;
    return node;
  }

  let device = "",
    items = new Map(),
    ui,
    current,
    banner,
    loading,
    retry,
    next,
    trailing = false,
    synced = false,
    connected = false,
    submitting;
  const drafts = new Map();
  // A successful answer can race an older GET. An uncertain result must be
  // checked by the user even if a later snapshot still contains the request.
  const uncertain = new Set(),
    reviewed = new Set();
  const eligible = () =>
    device &&
    device === route().device &&
    !document.hidden &&
    navigator.onLine !== false;

  function placeBanner() {
    if (!banner) return;
    const header = document.querySelector(".content-root .content-header");
    if (header) {
      if (header.nextElementSibling !== banner) header.after(banner);
    } else if (banner.parentElement !== document.body)
      document.body.append(banner);
  }
  // The upstream Vue router may change the selected device with replaceState.
  let hash;
  const observer = new MutationObserver(() => {
    if (hash !== location.hash) resume();
    else if (
      banner &&
      (!banner.isConnected || banner.parentElement === document.body)
    )
      placeBanner();
  });
  function updateBanner() {
    const all = [...items.values()];
    const here = all.find((item) => item.conversationId === route().thread);
    const item =
      here ||
      (activity.reminders() || !matchMedia("(max-width: 767px)").matches
        ? all[0]
        : null);
    if (!item) {
      banner?.remove();
      banner = null;
      return;
    }
    if (!banner) {
      banner = button("cp-inbox-banner", "", () => {
        const rows = [...items.values()];
        const local = rows.filter(
          (row) => row.conversationId === route().thread,
        );
        open(
          (local.length === 1 ? local[0] : rows.length === 1 ? rows[0] : null)
            ?.token,
        );
      });
      const label = el("strong", ""),
        body = el("span", "");
      body.setAttribute("aria-live", "polite");
      banner.append(label, body, icon("arrow"));
      placeBanner();
    }
    const label = kind(item) + (all.length > 1 ? " · " + all.length : "");
    const body = preview(item).slice(0, 160);
    if (banner.children[0].textContent !== label)
      banner.children[0].textContent = label;
    if (banner.children[1].textContent !== body)
      banner.children[1].textContent = body;
    banner.setAttribute("aria-label", label + " · " + body);
  }
  function notify(message = "") {
    if (!ui) return;
    ui.notice.textContent = message;
    ui.notice.hidden = !message;
  }
  function updateControls() {
    if (!ui) return;
    ui.refresh.disabled = !!loading;
    ui.refresh.classList.toggle("busy", !!loading);
    ui.heading.textContent = current
      ? kind(items.get(current))
      : t("待办", "Inbox") + (items.size ? " · " + items.size : "");
    for (const button of ui.footer.children)
      button.disabled =
        !!submitting || !synced || !eligible() || uncertain.has(current);
    for (const fieldset of ui.body.querySelectorAll("fieldset"))
      fieldset.disabled = !!submitting;
  }
  function renderList(message = "") {
    if (!ui) return;
    current = null;
    notify(message);
    const rows = [];
    for (const item of items.values()) {
      const row = button(
        "cp-inbox-row",
        kind(item) + " · " + preview(item),
        () => detail(item),
      );
      const sub = el("span", "cp-inbox-meta");
      sub.append(el("strong", "", kind(item)), el("span", "", title(item)));
      if (drafts.has(item.token))
        sub.append(el("strong", "", t("草稿", "Draft")));
      row.append(
        sub,
        el("span", "cp-inbox-preview", preview(item)),
        icon("arrow"),
      );
      rows.push(row);
    }
    if (!rows.length)
      rows.push(
        el(
          "div",
          "cp-inbox-empty",
          synced
            ? t("全部处理完了", "All caught up")
            : loading
              ? t("正在读取待办…", "Loading inbox…")
              : t("暂时无法同步", "Sync unavailable"),
        ),
      );
    ui.body.replaceChildren(...rows);
    ui.footer.replaceChildren();
    updateControls();
  }
  function validQuestions(questions) {
    const ids = new Set();
    return (
      Array.isArray(questions) &&
      questions.length > 0 &&
      questions.every((q) => {
        if (!text(q?.id) || !text(q.question) || ids.has(q.id)) return false;
        ids.add(q.id);
        return (
          q.options == null ||
          (Array.isArray(q.options) &&
            q.options.every((o) => text(o?.label).trim()))
        );
      })
    );
  }
  function renderQuestions(item) {
    const {
      token,
      params: { questions },
    } = item;
    const answers = drafts.get(token) || new Map();
    function save(id, value) {
      if (value) answers.set(id, value);
      else answers.delete(id);
      if (answers.size) drafts.set(token, answers);
      else drafts.delete(token);
    }
    const fields = questions.map((q, index) => {
      const group = el("fieldset", "cp-inbox-question");
      const legend = el("legend", "");
      const number =
        questions.length > 1 ? index + 1 + " / " + questions.length : "";
      const heading = [number, text(q.header)].filter(Boolean).join(" · ");
      if (heading) legend.append(el("span", "cp-inbox-label", heading));
      legend.append(el("span", "", q.question));
      group.append(legend);
      const choices = [];
      const value = answers.get(q.id);
      let input;
      for (const option of q.options || []) {
        const pick = button("cp-inbox-choice", option.label, () => {
          save(q.id, option.label);
          choices.forEach((b) =>
            b.setAttribute("aria-pressed", String(b === pick)),
          );
          if (input) input.value = "";
          notify();
        });
        pick.setAttribute("aria-pressed", String(option.label === value));
        pick.append(el("strong", "", option.label));
        if (text(option.description))
          pick.append(el("span", "", option.description));
        choices.push(pick);
        group.append(pick);
      }
      if (!choices.length || q.isOther) {
        input = el(q.isSecret ? "input" : "textarea", "cp-inbox-answer");
        if (q.isSecret) input.type = "password";
        else input.rows = 3;
        input.autocomplete = "off";
        input.placeholder = choices.length
          ? t("或填写其他答案", "Or write another answer")
          : t("填写你的回答", "Your answer");
        input.setAttribute("aria-label", input.placeholder);
        if (value && !q.options?.some((o) => o.label === value))
          input.value = value;
        input.addEventListener("input", () => {
          save(q.id, input.value);
          choices.forEach((b) => b.setAttribute("aria-pressed", "false"));
          notify();
        });
        group.append(input);
      }
      ui.body.append(group);
      return group;
    });
    ui.footer.append(
      action(
        t("提交回答", "Send answers"),
        () => {
          const missing = questions.findIndex(
            (q) => !answers.get(q.id)?.trim(),
          );
          if (missing !== -1) {
            notify(
              t(
                "请先回答第 " + (missing + 1) + " 题。",
                "Answer question " + (missing + 1) + " first.",
              ),
            );
            fields[missing].scrollIntoView({ block: "center" });
            return;
          }
          const result = Object.fromEntries(
            questions.map((q) => [q.id, { answers: [answers.get(q.id)] }]),
          );
          void respond(item, { answers: result });
        },
        "cp-inbox-primary",
      ),
    );
  }
  function renderApproval(item) {
    const { method, params: p } = item;
    const grant = method === permission;
    function block(label, value) {
      if (!value) return;
      ui.body.append(
        el("h3", "cp-inbox-label", label),
        el(
          "pre",
          "",
          typeof value === "string" ? value : JSON.stringify(value, null, 2),
        ),
      );
    }
    if (text(p.reason)) ui.body.append(el("p", "", p.reason));
    if (method === command) {
      block(t("命令", "Command"), p.command || p.commandActions);
      block(t("工作目录", "Working directory"), p.cwd);
      block(t("网络访问", "Network access"), p.networkApprovalContext);
      block(t("额外权限", "Additional permissions"), p.additionalPermissions);
      if (
        !text(p.command) &&
        !p.commandActions?.length &&
        !p.networkApprovalContext
      )
        return false;
    } else if (method === file) {
      block(t("授权目录", "Directory"), p.grantRoot);
      block(t("文件改动", "Changes"), p.changes || p.fileChanges);
      if (!p.grantRoot && !p.changes && !p.fileChanges)
        ui.body.append(
          el(
            "p",
            "",
            t(
              "请在原会话查看改动后再决定。",
              "Review the changes in the thread before deciding.",
            ),
          ),
        );
    } else if (
      grant &&
      p.permissions &&
      typeof p.permissions === "object" &&
      !Array.isArray(p.permissions)
    ) {
      block(t("本轮请求的权限", "Permissions for this turn"), p.permissions);
    } else return false;
    const allowed = p.availableDecisions;
    if (
      allowed != null &&
      (!Array.isArray(allowed) ||
        !allowed.includes("accept") ||
        !allowed.includes("decline"))
    )
      return false;
    function decide(allow) {
      return respond(
        item,
        grant
          ? { permissions: allow ? p.permissions : {}, scope: "turn" }
          : { decision: allow ? "accept" : "decline" },
      );
    }
    ui.footer.append(
      action(t("拒绝", "Decline"), () => decide(false)),
      action(
        grant ? t("允许本轮", "Allow this turn") : t("允许本次", "Allow once"),
        () => decide(true),
        "cp-inbox-primary",
      ),
    );
    return true;
  }
  function detail(item) {
    if (!ui || !items.has(item.token)) return;
    current = item.token;
    notify();
    const thread = action(
      title(item),
      () => {
        if (activity.choose(item.conversationId, device, notify)) close();
      },
      "cp-inbox-thread",
    );
    thread.append(icon("arrow"));
    thread.setAttribute(
      "aria-label",
      t("查看会话", "View thread") + " · " + title(item),
    );
    ui.body.replaceChildren(thread);
    ui.footer.replaceChildren();
    if (item.method === question && validQuestions(item.params.questions))
      renderQuestions(item);
    else if (!renderApproval(item))
      ui.body.append(
        el(
          "p",
          "",
          t(
            "请打开原会话或在电脑上处理此请求。",
            "Open the conversation or use your computer to handle this request.",
          ),
        ),
      );
    if (uncertain.has(current)) {
      const check = action(
        t("我已核对，重新允许提交", "I checked, enable submission"),
        () => {
          uncertain.delete(item.token);
          reviewed.add(item.token);
          check.remove();
          notify();
          updateControls();
        },
        "cp-inbox-check",
      );
      ui.body.append(check);
      notify(
        t(
          "未收到确认，请先核对电脑端的结果。",
          "No confirmation. Check the result on your computer first.",
        ),
      );
    }
    ui.body.scrollTop = 0;
    updateControls();
  }
  function close() {
    if (!ui) return false;
    ui.panel.close();
    ui.panel.remove();
    ui = current = null;
    queueMicrotask(() =>
      window.dispatchEvent(new Event("codex-phone-inbox-closed")),
    );
    return true;
  }
  function back() {
    if (!current) return close();
    renderList();
    return true;
  }
  function open(token) {
    if (!ui) {
      const panel = el("dialog", "cp-inbox");
      panel.setAttribute("aria-label", t("待办", "Inbox"));
      const top = el("header", "cp-inbox-top");
      const heading = el("h2", "");
      const refresh = button(
        "",
        t("刷新待办", "Refresh inbox"),
        () => sync(),
        "refresh",
      );
      top.append(
        button("", t("返回", "Back"), back, "back"),
        heading,
        refresh,
        button("", t("关闭待办", "Close inbox"), close, "close"),
      );
      const notice = el("div", "cp-inbox-notice");
      notice.setAttribute("role", "status");
      const body = el("div", "cp-inbox-body");
      const footer = el("footer", "cp-inbox-actions");
      panel.append(top, notice, body, footer);
      panel.addEventListener("cancel", (e) => {
        e.preventDefault();
        back();
      });
      ui = { panel, heading, refresh, notice, body, footer };
      document.body.append(panel);
      panel.showModal();
    }
    if (items.has(token)) detail(items.get(token));
    else renderList();
    if (!eligible())
      notify(t("请先连接电脑。", "Connect to the computer first."));
    else if (!loading) void sync();
  }
  function publish(nextItems, message) {
    const changed =
      nextItems.size !== items.size ||
      [...nextItems.keys()].some((token) => !items.has(token));
    items = nextItems;
    for (const token of drafts.keys())
      if (!items.has(token)) drafts.delete(token);
    for (const token of uncertain)
      if (!items.has(token)) uncertain.delete(token);
    for (const token of reviewed) if (!items.has(token)) reviewed.delete(token);
    updateBanner();
    if (changed) activity.inboxChanged([...items.values()]);
    if (current && !items.has(current))
      renderList(
        message ||
          t(
            "这项待办已处理或发生变化。",
            "This request was handled or changed.",
          ),
      );
    else if (!current && ui && (changed || !items.size || message))
      renderList(message || ui.notice.textContent);
    else updateControls();
  }
  function cancelRead() {
    loading?.abort();
    loading = null;
    clearTimeout(next);
    clearTimeout(retry);
    next = null;
    trailing = false;
  }
  function invalidate() {
    cancelRead();
    synced = false;
    publish(
      new Map(),
      t("请重新连接这台电脑。", "Reconnect to this computer."),
    );
  }
  async function respond(item, result) {
    if (
      !eligible() ||
      !synced ||
      submitting ||
      current !== item.token ||
      !items.has(item.token) ||
      uncertain.has(item.token)
    )
      return;
    cancelRead();
    const ctrl = (submitting = new AbortController());
    const timeout = setTimeout(() => ctrl.abort(), 30000);
    updateControls();
    notify(t("正在提交…", "Sending…"));
    try {
      const response = await fetch("/phone-api/inbox/respond", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceId: device,
          token: item.token,
          result,
          ...(reviewed.delete(item.token) ? { retry: true } : {}),
        }),
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
        signal: ctrl.signal,
      });
      if ([401, 403].includes(response.status)) {
        if (submitting === ctrl) invalidate();
        return;
      }
      if (response.status === 422) {
        if (submitting === ctrl && current === item.token)
          notify(
            t(
              "回答不符合要求，请检查后再提交。",
              "Invalid answer. Review and submit again.",
            ),
          );
        return;
      }
      const stale = response.status === 409;
      if (!stale && (!response.ok || (await response.json()).ok !== true))
        throw Error("unconfirmed");
      if (submitting !== ctrl) return;
      const rest = new Map(items);
      rest.delete(item.token);
      publish(
        rest,
        stale
          ? t("待办已变化，请重新核对。", "Request changed. Review the inbox.")
          : t("已提交到电脑。", "Sent to your computer."),
      );
    } catch {
      if (submitting !== ctrl) return;
      uncertain.add(item.token);
      if (current === item.token) detail(item);
    } finally {
      clearTimeout(timeout);
      if (submitting === ctrl) {
        submitting = null;
        updateControls();
        trigger();
      }
    }
  }
  function trigger() {
    if (!eligible() || next) return;
    if (loading || submitting) {
      trailing = true;
      return;
    }
    next = setTimeout(() => {
      next = null;
      void sync();
    }, 90);
  }
  async function sync() {
    if (!eligible() || loading || submitting) return;
    cancelRead();
    const ctrl = (loading = new AbortController());
    const timeout = setTimeout(() => ctrl.abort(), 12000);
    updateControls();
    try {
      const response = await fetch(
        "/phone-api/inbox?deviceId=" + encodeURIComponent(device),
        {
          cache: "no-store",
          credentials: "same-origin",
          redirect: "error",
          signal: ctrl.signal,
        },
      );
      if (loading !== ctrl || device !== route().device) return;
      if ([401, 403, 409].includes(response.status)) return invalidate();
      if (!response.ok) throw Error("inbox_unavailable");
      const data = await response.json();
      if (loading !== ctrl || device !== route().device) return;
      if (data?.deviceId !== device) return invalidate();
      if (!Array.isArray(data.data)) throw Error("inbox_invalid");
      const map = new Map();
      for (const item of data.data) {
        if (
          text(item?.token) &&
          validId(item.conversationId) &&
          text(item.method) &&
          item.params
        )
          map.set(item.token, item);
      }
      if (!synced) notify();
      synced = true;
      publish(map);
    } catch {
      if (loading !== ctrl) return;
      synced = false;
      if (!items.size) renderList();
      notify(
        t(
          "待办同步中断，请点刷新重试。",
          "Sync interrupted. Tap refresh to retry.",
        ),
      );
    } finally {
      clearTimeout(timeout);
      if (loading === ctrl) {
        loading = null;
        updateControls();
        if (trailing) {
          trailing = false;
          trigger();
        } else if (eligible())
          retry = setTimeout(
            sync,
            !synced
              ? 5000
              : connected
                ? 60000
                : ui || items.size
                  ? 12000
                  : 20000,
          );
      }
    }
  }
  function reset() {
    close();
    cancelRead();
    submitting?.abort();
    submitting = null;
    device = "";
    synced = connected = false;
    publish(new Map());
  }
  function resume() {
    hash = location.hash;
    const target = route().device;
    if (device !== target) {
      reset();
      device = target;
    }
    updateBanner();
    trigger();
  }
  function pause() {
    cancelRead();
    synced = connected = false;
    updateControls();
  }
  window.addEventListener("codex-phone-live", ({ detail }) => {
    if (device !== route().device) resume();
    if (!device || detail?.deviceId !== device) return;
    if (detail.type === "offline") connected = false;
    if (detail.type === "sync") connected = true;
    if (["pending", "resolved", "sync", "offline"].includes(detail.type))
      trigger();
  });
  window.addEventListener("hashchange", resume);
  window.addEventListener("storage", resume);
  window.addEventListener("offline", pause);
  window.addEventListener("online", resume);
  window.addEventListener("pagehide", () => {
    observer.disconnect();
    reset();
  });
  function start() {
    observer.observe(document.body, { childList: true, subtree: true });
    resume();
  }
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) start();
  });
  document.addEventListener("visibilitychange", () =>
    document.hidden ? pause() : resume(),
  );
  window.codexPhoneInbox = {
    open,
    back,
    count: () => items.size,
    hasDraft: () => !!submitting || drafts.size > 0,
    activityUpdated: updateBanner,
    openThread(id) {
      const item = [...items.values()].find((row) => row.conversationId === id);
      if (!item) return false;
      open(item.token);
      return true;
    },
  };
  start();
})();
