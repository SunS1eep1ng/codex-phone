// Injected only in the paired WebView. The gateway owns the inbox and its drafts.
(() => {
  if (window.codexPhoneReminder) return;
  let cancel;
  window.codexPhoneReminder = (device, token) => {
    const activity = window.codexPhoneActivity;
    const inbox = window.codexPhoneInbox;
    const ready = () =>
      !document.hidden &&
      navigator.onLine !== false &&
      activity?.validId?.(device) &&
      activity.route().device === device &&
      inbox === window.codexPhoneInbox;
    if (!inbox?.open || !ready()) return false;
    cancel?.();

    // Opening the list starts an authenticated refresh, or joins one in flight.
    // Never open a stale cached approval before the PC answers.
    inbox.open();
    if (!/^[a-f0-9]{64}$/.test(token)) return true;
    const panel = document.querySelector(".cp-inbox");
    const refresh = panel?.querySelector(".cp-inbox-top button:disabled");
    if (!refresh) return true;

    const stop = () => {
      observer.disconnect();
      clearTimeout(timeout);
      panel.removeEventListener("click", stop, true);
      document.removeEventListener("visibilitychange", stop);
      cancel = null;
    };
    const observer = new MutationObserver(() => {
      if (refresh.disabled) return;
      stop();
      if (
        panel.open &&
        panel.isConnected &&
        ready() &&
        panel.querySelector(".cp-inbox-notice")?.hidden &&
        !panel.querySelector(".cp-inbox-thread") &&
        inbox.count()
      ) {
        // open() falls back to the list if this exact request was resolved or replaced.
        inbox.open(token);
      }
    });
    cancel = stop;
    const timeout = setTimeout(stop, 13000);
    panel.addEventListener("click", stop, true);
    document.addEventListener("visibilitychange", stop);
    observer.observe(refresh, {
      attributes: true,
      attributeFilter: ["disabled"],
    });
    return true;
  };
})();
