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

  function enhance(block) {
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
    block.append(button);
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
  const scan = (node) => {
    if (node.nodeType !== 1) return;
    if (node.matches(".message-code-block")) enhance(node);
    else if (node.matches(".message-code-pre, .message-code-pre code")) {
      const block = node.closest(".message-code-block");
      if (block) enhance(block);
    }
    if (node.childElementCount)
      node.querySelectorAll(".message-code-block").forEach(enhance);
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
