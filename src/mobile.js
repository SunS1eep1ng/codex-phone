// Runs before the pinned UI on current gateways, or after load in older APK-compatible deployments.
(() => {
  if (window.codexPhoneMobile) return;
  const narrow = matchMedia("(max-width: 767px)");
  const zh = navigator.language.toLowerCase().startsWith("zh");
  const localeKey = "codex-web-local.ui-language.v1";
  if (zh && narrow.matches) {
    try {
      if (localStorage.getItem(localeKey) === null)
        localStorage.setItem(localeKey, "zh-CN");
    } catch {
      /* Storage is optional for layout. */
    }
  }
  const label = (chinese, english) =>
    document.documentElement.lang.startsWith("zh") ? chinese : english;
  // A few pinned template labels bypass upstream's translation table and stay
  // English in Chinese UI. Translate those text nodes and tooltips in place.
  const uiText = new Map([
    ["Automations", "自动化"],
    ["Scheduled work", "定时任务"],
    ["Add automation…", "添加自动化…"],
    ["Add automation", "添加自动化"],
    ["Manage automations…", "管理自动化…"],
    ["Edit automation", "编辑自动化"],
    ["Browse files", "浏览文件"],
    ["Export Project", "导出项目"],
    ["Copy path", "复制路径"],
    ["Copy chat", "复制聊天"],
    ["Open this chat before copying", "先打开此聊天再复制"],
    ["Create chat fork", "创建聊天分支"],
    ["Pin thread", "固定会话"],
    ["Unpin thread", "取消固定会话"],
  ]);
  function translateText(value) {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    const replacement = uiText.get(trimmed);
    if (!replacement) return value;
    const start = value.indexOf(trimmed);
    return value.slice(0, start) + replacement + value.slice(start + trimmed.length);
  }
  function translateNode(node) {
    if (!node) return;
    if (node.nodeType === 3) {
      if (!document.documentElement.lang.startsWith("zh")) return;
      const next = translateText(node.nodeValue || "");
      if (next !== node.nodeValue) node.nodeValue = next;
      return;
    }
    if (node.nodeType !== 1) return;
    if (document.documentElement.lang.startsWith("zh")) {
      for (const name of ["title", "aria-label"]) {
        const current = node.getAttribute?.(name);
        if (!current) continue;
        const next = translateText(current);
        if (next !== current) node.setAttribute(name, next);
      }
    }
    for (const child of node.childNodes || []) translateNode(child);
  }
  let fileFeedback;
  let fileFeedbackTimer;
  function showFileFeedback(message, duration = 2400) {
    if (!document.body) return;
    if (!fileFeedback) {
      fileFeedback = document.createElement("div");
      fileFeedback.id = "codex-phone-file-feedback";
      fileFeedback.className = "cp-file-feedback";
      fileFeedback.setAttribute("role", "status");
      fileFeedback.setAttribute("aria-live", "polite");
      document.body.append(fileFeedback);
    }
    fileFeedback.textContent = message;
    fileFeedback.hidden = false;
    clearTimeout(fileFeedbackTimer);
    fileFeedbackTimer = setTimeout(() => {
      fileFeedback.hidden = true;
    }, duration);
  }
  const selections = new WeakMap();
  document.addEventListener(
    "change",
    (event) => {
      const input = event.target;
      if (!input?.matches?.('input[type="file"]')) return;
      const count = input.files?.length ?? 0;
      if (!count) return;
      const selection = { route: location.hash, failed: 0 };
      for (const file of input.files) selections.set(file, selection);
      showFileFeedback(
        label(
          `已选择 ${count} 个附件`,
          `${count} attachment${count === 1 ? "" : "s"} selected`,
        ),
      );
    },
    true,
  );
  // The pinned composer counts failed uploads but never renders that count.
  // Observe only picked files and leave the original response for the composer.
  async function checkUpload(request, selection) {
    try {
      const result = await request.then((response) =>
        response.ok ? response.clone().json() : null,
      );
      if (result?.path) return;
    } catch {
      // A network error, timeout or invalid response also leaves no preview.
    }
    if (location.hash !== selection.route) return;
    const count = ++selection.failed;
    showFileFeedback(
      label(
        `有 ${count} 个附件上传失败，请重新选择`,
        `${count} attachment${count === 1 ? "" : "s"} failed to upload. Select again.`,
      ),
      6000,
    );
  }
  const originalFetch = window.fetch?.bind(window);
  if (originalFetch) {
    window.fetch = (url, init) => {
      const request = originalFetch(url, init);
      if (url === "/codex-api/upload-file" && init?.method === "POST") {
        const selection = selections.get(init.body?.get?.("file"));
        if (selection) void checkUpload(request, selection);
      }
      return request;
    };
  }
  const home = /^#\/device\/[A-Za-z0-9._:-]+$/.test(location.hash);
  let opening = narrow.matches && home;
  const stopOpening = () => {
    opening = false;
  };
  if (opening) {
    // Never steal focus from a person who has already started interacting.
    window.addEventListener("pointerdown", stopOpening, {
      once: true,
      capture: true,
    });
    window.addEventListener("keydown", stopOpening, {
      once: true,
      capture: true,
    });
    window.addEventListener("hashchange", stopOpening, { once: true });
    setTimeout(stopOpening, 6000);
  }
  function openThreads() {
    if (!opening || !narrow.matches) return;
    if (document.querySelector(".mobile-drawer, .thread-composer-input:focus"))
      return stopOpening();
    const toggle = document.querySelector(
      ".content-leading .sidebar-thread-controls-button",
    );
    if (!toggle) return;
    stopOpening();
    if (
      ["Expand sidebar", "展开侧边栏"].includes(
        toggle.getAttribute("aria-label"),
      )
    )
      toggle.click();
  }

  function wrapButton(block, diff = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cp-wrap";
    button.setAttribute("aria-label", label("自动折行", "Wrap long lines"));
    button.setAttribute("aria-pressed", "false");
    button.textContent = label("折行", "Wrap");
    let left = 0;
    button.addEventListener("click", () => {
      const pane = block.querySelector(
        diff ? ".diff-viewer-lines" : ".message-code-pre",
      );
      if (!pane) return;
      const wrap = !block.classList.contains("cp-wrapped");
      // A large patch may have thousands of rows. Anchor just the visible row
      // while earlier lines reflow, without measuring the whole document.
      let row, top;
      if (diff) {
        const rect = pane.getBoundingClientRect();
        row = document
          .elementFromPoint(rect.left + 8, rect.top + 2)
          ?.closest(".diff-viewer-line");
        if (row && !pane.contains(row)) row = null;
        top = row?.getBoundingClientRect().top;
      }
      if (wrap) left = pane.scrollLeft;
      block.classList.toggle("cp-wrapped", wrap);
      button.setAttribute("aria-pressed", String(wrap));
      button.textContent = wrap
        ? label("不折行", "Unwrap")
        : label("折行", "Wrap");
      pane.scrollLeft = wrap ? 0 : left;
      if (row) {
        const rect = row.getBoundingClientRect();
        // A formerly wrapped line can shrink to less than the old offset.
        pane.scrollTop +=
          rect.top -
          Math.max(top, pane.getBoundingClientRect().top - rect.height + 4);
      }
    });
    return button;
  }

  function enhance(block) {
    if (block.matches(".jump-to-latest-button")) {
      if (block.querySelector(".cp-latest")) return;
      const hint = label("回到最新消息", "Jump to latest output");
      block.title = hint;
      block.setAttribute("aria-label", hint);
      const text = document.createElement("span");
      text.className = "cp-latest";
      text.textContent = label("最新", "Latest");
      block.append(text);
      return;
    }
    if (block.matches(".diff-viewer-meta")) {
      const panel = block.closest(".diff-viewer-panel");
      if (panel && !block.querySelector(".cp-wrap"))
        block.append(wrapButton(panel, true));
      return;
    }
    if (block.querySelector(".cp-copy")) return;
    const code = block.querySelector(".message-code-pre code");
    if (!code) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cp-copy";
    button.textContent = label("复制代码", "Copy code");
    button.addEventListener("click", async () => {
      const current = block.querySelector(".message-code-pre code");
      if (!current) return;
      try {
        await navigator.clipboard.writeText(current.textContent);
        button.textContent = label("已复制", "Copied");
      } catch {
        const range = document.createRange();
        range.selectNodeContents(current);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        button.textContent = label("已选中", "Selected");
      }
      setTimeout(() => {
        button.textContent = label("复制代码", "Copy code");
      }, 1800);
    });
    const tools = document.createElement("div");
    tools.className = "cp-code-tools";
    tools.append(wrapButton(block), button);
    block.append(tools);
  }
  const root = document.getElementById("app");
  if (!root) return;
  // Upstream intentionally skips navigation when the selected thread is active.
  // Dismiss its drawer on a repeat tap without changing the hash or the draft.
  document.addEventListener(
    "click",
    (event) => {
      if (
        !narrow.matches ||
        !event.target.closest?.(
          '.mobile-drawer .thread-row[data-active="true"] .thread-main-button',
        )
      )
        return;
      document.querySelector(".mobile-drawer-backdrop")?.click();
    },
    true,
  );
  const targets =
    ".message-code-block, .diff-viewer-meta, .jump-to-latest-button";
  const scan = (node) => {
    translateNode(node);
    if (node.nodeType !== 1) return;
    if (node.matches(targets)) enhance(node);
    else if (node.matches(".message-code-pre, .message-code-pre code")) {
      const block = node.closest(".message-code-block");
      if (block) enhance(block);
    }
    if (node.childElementCount) node.querySelectorAll(targets).forEach(enhance);
  };
  const observer = new MutationObserver((records) => {
    if (opening) openThreads();
    for (const record of records)
      for (const node of record.addedNodes) scan(node);
  });
  function resize() {
    observer.disconnect();
    if (!narrow.matches) return;
    observer.observe(root, { childList: true, subtree: true });
    openThreads();
    scan(root);
  }
  // Android can fold its second toolbar into the existing conversation header.
  // This link only opens a native dialog. No host object or credentials are exposed.
  window.codexPhoneMenu = () => {
    const header = document.querySelector(".content-header");
    if (!header || !narrow.matches) return false;
    if (!header.querySelector(".cp-connection")) {
      const link = document.createElement("a");
      link.href = "phone-ui://connection";
      link.className = "cp-connection";
      link.textContent = "•••";
      link.setAttribute(
        "aria-label",
        label("电脑连接设置", "Connection settings"),
      );
      header.append(link);
    }
    return true;
  };
  window.codexPhoneMobile = true;
  narrow.addEventListener("change", resize);
  resize();
})();
