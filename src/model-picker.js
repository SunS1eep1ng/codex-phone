// The pinned composer treats openai_https as an external provider and caps
// efforts at xhigh. Use the paired Desktop's catalog and the actual turn RPC.
(() => {
  const activity = window.codexPhoneActivity;
  if (!activity || window.codexPhoneModels) return;
  const { route, t, el, button, validId } = activity;
  const mobile = matchMedia("(max-width: 767px), (pointer: coarse)");
  const rpc = "/codex-api/rpc";
  const send = window.fetch.bind(window);
  const names = {
    none: ["无", "None"],
    minimal: ["最低", "Minimal"],
    low: ["低", "Low"],
    medium: ["中", "Medium"],
    high: ["高", "High"],
    xhigh: ["超高", "Extra High"],
    max: ["Max", "Max"],
    ultra: ["Ultra", "Ultra"],
    persistent: ["Persistent", "Persistent"],
  };
  const label = (value) =>
    Object.hasOwn(names, value) ? t(...names[value]) : value;
  const modelId = (id) =>
    typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(id);
  const effortId = (id) =>
    typeof id === "string" && /^[a-z][a-z0-9_-]{0,40}$/.test(id);
  const title = () => t("模型与推理", "Model & reasoning");
  const memory = new Map();
  const key = (device, thread) =>
    "codexPhone.model.v1." + JSON.stringify([device, thread]);
  let sheet, currentKey, cache, loading;
  function read(k) {
    if (memory.has(k)) return memory.get(k);
    try {
      const row = JSON.parse(localStorage.getItem(k));
      if (modelId(row?.model) && effortId(row.effort)) return row;
    } catch {}
    return null;
  }
  function save(k, row) {
    memory.set(k, row);
    try {
      if (row) localStorage.setItem(k, JSON.stringify(row));
      else localStorage.removeItem(k);
    } catch {} // The in-memory choice still works in this document.
  }
  function catalog(device, force = false) {
    if (loading?.device === device) return loading.promise;
    if (!force && cache?.device === device && Date.now() - cache.at < 60000)
      return Promise.resolve(cache.rows);
    const request = { device };
    loading = request;
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 15000);
    request.promise = (async () => {
      const rows = new Map(),
        cursors = new Set();
      let cursor = null;
      do {
        if (cursors.has(cursor) || cursors.size >= 20)
          throw Error("model_cursor_invalid");
        cursors.add(cursor);
        const response = await send(rpc, {
          method: "POST",
          credentials: "same-origin",
          redirect: "error",
          cache: "no-store",
          signal: ctrl.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            method: "model/list",
            deviceId: device,
            params: { limit: 100, cursor, includeHidden: false },
          }),
        });
        if (!response.ok) throw Error("model_list_unavailable");
        const { result } = await response.json();
        if (!Array.isArray(result?.data)) throw Error("model_list_invalid");
        for (const m of result.data) {
          const id = m?.model || m?.id;
          if (
            !modelId(id) ||
            m.hidden ||
            !Array.isArray(m.supportedReasoningEfforts)
          )
            continue;
          const efforts = [
            ...new Set(
              m.supportedReasoningEfforts
                .map((x) => x?.reasoningEffort)
                .filter(effortId),
            ),
          ];
          if (!efforts.length) continue;
          rows.set(id, {
            model: id,
            name:
              (typeof m.displayName === "string" && m.displayName.trim()) || id,
            efforts,
            defaultEffort: efforts.includes(m.defaultReasoningEffort)
              ? m.defaultReasoningEffort
              : efforts[0],
            isDefault: m.isDefault === true,
          });
        }
        cursor = result.nextCursor;
        if (
          cursor != null &&
          (typeof cursor !== "string" || !cursor || cursor.length > 2048)
        )
          throw Error("model_cursor_invalid");
      } while (cursor);
      if (!rows.size) throw Error("model_list_empty");
      if (loading === request) cache = { device, rows, at: Date.now() };
      return rows;
    })().finally(() => {
      clearTimeout(timeout);
      if (loading === request) loading = null;
    });
    return request.promise;
  }
  function denied(message) {
    return new Response(JSON.stringify({ error: message }), {
      status: 409,
      headers: { "Content-Type": "application/json" },
    });
  }
  // The WebView's versioned upstream client has no per-turn options callback.
  // Only its exact relative POST format is adapted. No credentials, defaults,
  // approval requests, service workers or other pages are changed.
  window.fetch = async function (input, options) {
    if (
      !mobile.matches ||
      input !== rpc ||
      options?.method !== "POST" ||
      typeof options.body !== "string" ||
      !options.body.includes('/start"')
    )
      return send(input, options);
    let body;
    try {
      body = JSON.parse(options.body);
    } catch {
      return send(input, options);
    }
    if (body?.method !== "thread/start" && body?.method !== "turn/start")
      return send(input, options);
    const { device, thread } = route();
    const p = body.params,
      create = body.method === "thread/start";
    if (
      !device ||
      (body.deviceId && body.deviceId !== device) ||
      !p ||
      typeof p !== "object" ||
      Array.isArray(p) ||
      (!create && !validId(p.threadId)) ||
      (create && thread)
    )
      return send(input, options);
    const choice = read(key(device, create ? "" : p.threadId));
    if (!choice) return send(input, options);
    let models;
    try {
      models = await catalog(device);
    } catch {
      return denied(
        t(
          "未能核对电脑模型，请检查连接后重试。",
          "Cannot check Desktop models. Check the connection and retry.",
        ),
      );
    }
    if (
      device !== route().device ||
      !models.get(choice.model)?.efforts.includes(choice.effort)
    )
      return denied(
        t(
          "所选模型或推理强度已不可用，请重新选择。",
          "Choose an available model and reasoning level.",
        ),
      );
    p.model = choice.model;
    if (!create) {
      p.effort = choice.effort;
      if (p.collaborationMode?.settings) {
        p.collaborationMode.settings.model = choice.model;
        p.collaborationMode.settings.reasoning_effort = choice.effort;
      }
    }
    const response = await send(input, {
      ...options,
      body: JSON.stringify(body),
    });
    if (create && response.ok) {
      const data = await response.clone().json();
      const id = data?.result?.thread?.id;
      if (validId(id)) {
        save(key(device, id), choice);
        mount();
      }
    }
    if (!response.ok) {
      cache = null;
      // Do not let the older UI retry an explicit choice with a fallback model.
      const reason = await response.clone().text();
      if (
        /not supported when using codex with a chatgpt account|model is not supported|requires a newer version of codex/i.test(
          reason,
        )
      )
        return denied(
          t(
            "电脑拒绝了所选模型，请刷新列表后重新选择。",
            "Desktop rejected the model. Refresh and choose again.",
          ),
        );
    }
    return response;
  };
  function close() {
    if (!sheet) return false;
    sheet.dialog.close();
    sheet.dialog.remove();
    sheet = null;
    return true;
  }
  function pick(k, choice) {
    if (k !== currentKey) return;
    save(k, choice);
    close();
    mount();
  }
  function action(cls, text, fn) {
    const node = button(cls, text, fn);
    node.textContent = text;
    return node;
  }
  function contents(ui, rows) {
    const all = [...rows.values()];
    ui.dialog.querySelector("h2").textContent = title() + " · " + all.length;
    const stored = read(ui.key);
    const previous = rows.get(stored?.model);
    let selected = previous || all.find((m) => m.isDefault) || all[0];
    let effort = stored
      ? previous?.efforts.includes(stored.effort)
        ? stored.effort
        : null
      : selected.defaultEffort;
    const list = el("div", "cp-model-list");
    const levels = el("div", "cp-efforts");
    const hint = el("p", "cp-model-hint");
    const apply = action("cp-model-apply", t("应用", "Apply"), () => {
      if (selected.efforts.includes(effort))
        pick(ui.key, { model: selected.model, effort, name: selected.name });
    });
    const choices = [];
    const draw = () => {
      for (const [row, m] of choices)
        row.setAttribute("aria-pressed", String(m === selected));
      levels.replaceChildren();
      for (const level of selected.efforts) {
        const option = action("cp-effort", label(level), () => {
          effort = level;
          draw();
        });
        option.dataset.effort = level;
        option.setAttribute("aria-pressed", String(level === effort));
        levels.append(option);
      }
      apply.disabled = !effort;
      hint.textContent = !effort
        ? t(
            "请为当前模型重新选择推理强度。",
            "Choose a supported reasoning level.",
          )
        : effort === "persistent"
          ? t(
              "持续推进长时间任务，直到完成或需要你介入。",
              "Keep working on long tasks until done or blocked.",
            )
          : effort === "ultra"
            ? t(
                "适合复杂问题，回复可能需要更长时间。",
                "For complex tasks. Replies may take longer.",
              )
            : t(
                "仅对本会话之后发送的消息生效。",
                "Applies to future messages in this chat.",
              );
    };
    for (const m of all) {
      const row = button("cp-model-row", m.name, () => {
        selected = m;
        if (!m.efforts.includes(effort)) effort = null;
        draw();
      });
      row.dataset.model = m.model;
      row.append(el("span", "", m.name));
      const top = ["persistent", "ultra", "max"].find((x) =>
        m.efforts.includes(x),
      );
      if (top)
        row.append(el("small", "", t("支持 ", "Supports ") + label(top)));
      list.append(row);
      choices.push([row, m]);
    }
    const heading = el("h3", "", t("推理强度", "Reasoning level"));
    ui.body.replaceChildren(list, heading, levels, hint);
    ui.footer.append(apply);
    draw();
    list
      .querySelector("[aria-pressed=true]")
      ?.scrollIntoView({ block: "nearest" });
  }
  async function show() {
    const { device, thread } = route();
    if (sheet || !device) return;
    const k = key(device, thread),
      dialog = el("dialog", "cp-model-sheet");
    dialog.setAttribute("aria-label", title());
    const header = el("header", ""),
      body = el("section", ""),
      footer = el("footer", "");
    const ui = (sheet = { dialog, body, footer, key: k });
    header.append(
      el("h2", "", title()),
      button("", t("关闭", "Close"), close, "close"),
    );
    footer.append(
      action("cp-model-reset", t("恢复默认", "Reset"), () => pick(k, null)),
    );
    body.append(
      el(
        "p",
        "cp-model-hint",
        t("正在读取电脑模型…", "Loading Desktop models…"),
      ),
    );
    dialog.append(header, body, footer);
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      close();
    });
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog && e.clientY < dialog.getBoundingClientRect().top)
        close();
    });
    document.body.append(dialog);
    dialog.showModal();
    try {
      const rows = await catalog(device, true);
      if (sheet === ui && k === currentKey) contents(ui, rows);
    } catch {
      if (sheet !== ui) return;
      body.replaceChildren(
        el(
          "p",
          "cp-model-hint",
          t(
            "暂时无法读取模型，请检查电脑连接。",
            "Could not load models. Check Desktop.",
          ),
        ),
      );
      footer.append(
        action("cp-model-apply", t("重试", "Retry"), () => {
          close();
          show();
        }),
      );
    }
  }
  function mount() {
    const { device, thread } = route();
    const k = key(device, thread);
    if (k !== currentKey || !mobile.matches) close();
    currentKey = k;
    for (const controls of document.querySelectorAll(
      ".thread-composer-controls",
    )) {
      let trigger = controls.querySelector(".cp-model-trigger");
      const original = controls.querySelector(
        ".composer-dropdown.thread-composer-control",
      );
      if (!device || !mobile.matches || !original) {
        trigger?.remove();
        controls.classList.remove("cp-model-ready");
        continue;
      }
      if (!trigger) {
        trigger = button("cp-model-trigger", title(), show);
        original.before(trigger);
      }
      controls.classList.add("cp-model-ready");
      const saved = read(k);
      const model = saved ? saved.name || saved.model : title(),
        level = saved ? label(saved.effort) : "";
      const full = model + (level ? " · " + level : "");
      if (trigger.title !== full) {
        trigger.title = full;
        trigger.setAttribute("aria-label", full);
        trigger.replaceChildren(el("span", "", model));
        if (level) trigger.append(el("small", "", level));
      }
    }
  }
  const observer = new MutationObserver((records) => {
    if (!mobile.matches) return;
    if (
      currentKey !== key(route().device, route().thread) ||
      records.some((r) =>
        [...r.addedNodes, ...r.removedNodes].some(
          (n) =>
            n.nodeType === 1 &&
            (n.matches(
              ".thread-composer-controls,.composer-dropdown,.cp-model-trigger",
            ) ||
              n.querySelector(".thread-composer-controls")),
        ),
      )
    )
      mount();
  });
  observer.observe(document.getElementById("app"), {
    childList: true,
    subtree: true,
  });
  window.addEventListener("hashchange", mount);
  window.addEventListener("pageshow", mount);
  window.addEventListener("pagehide", close);
  mobile.addEventListener("change", mount);
  window.codexPhoneModels = { back: close };
  mount();
})();
