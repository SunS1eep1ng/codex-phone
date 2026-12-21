package io.github.suns1eep1ng.codexphone;

import android.annotation.SuppressLint;
import android.content.Context;
import android.view.View;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/** Local-only onboarding. This WebView is never reused for remote content. */
@SuppressLint("SetJavaScriptEnabled")
final class ConnectionScreen extends WebView {
  interface Listener {
    void action(String name, String gateway, String code);
  }

  private final Map<String, Object> state = new HashMap<>();
  private boolean ready, busy;
  private Listener listener;
  private String latest = "";

  ConnectionScreen(Context context, boolean zh, boolean dark, Listener listener) {
    super(context);
    this.listener = listener;
    state.put("zh", zh);
    state.put("dark", dark);
    setBackgroundColor(dark ? 0xff171819 : 0xffffffff);
    setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
    getSettings().setJavaScriptEnabled(true);
    getSettings().setBlockNetworkLoads(true);
    getSettings().setAllowFileAccess(false);
    getSettings().setAllowContentAccess(false);
    getSettings().setDomStorageEnabled(false);
    setWebViewClient(
        new WebViewClient() {
          @Override
          public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (view != ConnectionScreen.this
                || !request.isForMainFrame()
                || !request.hasGesture()
                || !"phone-ui".equals(request.getUrl().getScheme())) return true;
            String name = request.getUrl().getHost();
            if (name != null) dispatch(name);
            return true;
          }

          @Override
          public void onPageFinished(WebView view, String url) {
            if (ConnectionScreen.this.listener == null) return;
            ready = true;
            refresh();
          }
        });
    loadDataWithBaseURL(
        "https://codex-phone.invalid/",
        read(getResources().openRawResource(R.raw.connect)),
        "text/html",
        "UTF-8",
        null);
  }

  static String read(InputStream input) {
    try (InputStream stream = input;
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      byte[] buffer = new byte[4096];
      int count;
      while ((count = stream.read(buffer)) != -1) out.write(buffer, 0, count);
      return out.toString("UTF-8");
    } catch (java.io.IOException e) {
      throw new IllegalStateException(e);
    }
  }

  private void dispatch(String action) {
    if (listener == null || !ready || busy) return;
    if ("pair".equals(action) || "check".equals(action)) {
      evaluateJavascript(
          "[document.getElementById('gateway').value,document.getElementById('code').value]",
          value -> {
            if (listener == null || busy) return;
            try {
              JSONArray values = new JSONArray(value);
              listener.action(action, values.getString(0), values.getString(1));
            } catch (org.json.JSONException ignored) {
            }
          });
    } else
      post(
          () -> {
            if (listener != null && !busy) listener.action(action, "", "");
          });
  }

  void show(
      String mode,
      boolean bound,
      String name,
      String gateway,
      String code,
      String message,
      boolean error,
      int retryAfter) {
    state.put("mode", mode);
    state.put("bound", bound);
    state.put("name", name);
    state.put("gateway", gateway);
    state.put("code", code);
    state.put("retryAfter", retryAfter);
    latest = message;
    busy = false;
    state.put("error", error);
    refresh();
  }

  void status(String message, boolean busy, boolean error) {
    latest = message;
    this.busy = busy;
    state.put("error", error);
    if (ready) updateText();
  }

  private void refresh() {
    if (!ready || listener == null) return;
    evaluateJavascript("render(" + new JSONObject(state) + ")", null);
    updateText();
  }

  private void updateText() {
    evaluateJavascript(
        "statusText(" + JSONObject.quote(latest) + "," + busy + "," + state.get("error") + ")",
        null);
  }

  @Override
  public void destroy() {
    listener = null;
    super.destroy();
  }
}
