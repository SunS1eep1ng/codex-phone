package io.github.suns1eep1ng.codexphone;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import io.github.suns1eep1ng.codexphone.PhoneApi.ApiException;
import io.github.suns1eep1ng.codexphone.PhoneApi.ApiResult;
import io.github.suns1eep1ng.codexphone.PhoneApi.SavedConnection;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.SecretKey;
import org.json.JSONObject;

public class MainActivity extends Activity {
  private final ExecutorService network = Executors.newSingleThreadExecutor();
  private final ConnectionRecovery recovery = new ConnectionRecovery();
  private SharedPreferences saved;
  private LinearLayout root;
  private ConnectionScreen screen;
  private boolean dark, foregrounded;
  private PairLink scanned;
  private String mode = "";
  private static final int CAMERA_REQUEST = 421, SCAN_REQUEST = 422;
  private long scanGeneration;
  private long lastPaused;
  private ConnectivityManager connectivity;
  private Network currentNetwork;
  private final ConnectivityManager.NetworkCallback networkCallback =
      new ConnectivityManager.NetworkCallback() {
        @Override
        public void onAvailable(Network network) {
          runOnUiThread(
              () -> {
                if (isDestroyed() || isFinishing()) return;
                boolean changed = !network.equals(currentNetwork);
                currentNetwork = network;
                if (!changed || !foregrounded || connecting || renewing) return;
                if (recovery.waiting() && web == null && saved.contains("credential")) {
                  recovery.reset();
                  connect();
                } else if (web != null) notifyRecovery(false);
              });
        }

        @Override
        public void onLost(Network network) {
          runOnUiThread(
              () -> {
                if (network.equals(currentNetwork)) currentNetwork = null;
              });
        }
      };
  private WebView web;
  private volatile ImageSession images;
  private SecretKey imageKey;
  private String imageCookie;
  private File imageDirectory;
  private WebView pendingBack;
  private ValueCallback<Uri[]> fileChooser;
  private boolean connecting = false, renewing = false;
  private volatile long connectionGeneration = 0;

  private int background = Color.WHITE, foreground = Color.rgb(25, 32, 45);

  private String t(String zh, String en) {
    return getResources().getConfiguration().getLocales().get(0).getLanguage().equals("zh")
        ? zh
        : en;
  }

  private boolean permanent(Exception e) {
    return e instanceof ApiException
        && java.util.Arrays.asList("phone_not_authorized", "wrong_computer")
            .contains(((ApiException) e).code);
  }

  private static final int FILE_REQUEST = 420;

  private boolean current(long generation) {
    return generation == connectionGeneration && !isFinishing() && !isDestroyed();
  }

  private void whenCurrent(long generation, Runnable action) {
    runOnUiThread(
        () -> {
          if (current(generation)) action.run();
        });
  }

  private SavedConnection savedConnection() {
    return new SavedConnection(
        saved.getString("gateway", ""),
        saved.getString("device", ""),
        saved.getString("phone", ""),
        saved.getString("credential", ""));
  }

  private boolean currentView(WebView view) {
    return view == web && !isFinishing() && !isDestroyed() && saved.contains("credential");
  }

  @Override
  public void onCreate(Bundle state) {
    super.onCreate(state);
    if (Build.VERSION.SDK_INT >= 33) {
      getOnBackInvokedDispatcher()
          .registerOnBackInvokedCallback(
              android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::onBackPressed);
    }
    saved = getSharedPreferences("connection", MODE_PRIVATE);
    imageDirectory = new File(getNoBackupFilesDir(), "vibe-images-v1");
    if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
    dark =
        (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
            == Configuration.UI_MODE_NIGHT_YES;
    if (dark) {
      background = 0xff171819;
      foreground = 0xfff4f4f5;
    }
    getWindow().setStatusBarColor(background);
    getWindow().setNavigationBarColor(background);
    getWindow()
        .getDecorView()
        .setSystemUiVisibility(
            dark
                ? 0
                : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
    connectivity = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
    try {
      connectivity.registerDefaultNetworkCallback(networkCallback);
    } catch (RuntimeException ignored) {
      connectivity = null;
    }
    String link = consumeLink(getIntent());
    if (!link.isEmpty()) showPairing(link);
    else if (saved.contains("credential")) connect();
    else showPairing("");
  }

  private String consumeLink(Intent intent) {
    String link = intent.getDataString();
    intent.setData(null);
    setIntent(intent);
    return link == null ? "" : link;
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    String link = consumeLink(intent);
    if (link.isEmpty() || connecting) return;
    if (web == null) {
      showPairing(link);
      return;
    }
    new AlertDialog.Builder(this)
        .setTitle(t("打开新配对链接？", "Open pairing link?"))
        .setMessage(t("当前页面将关闭，请先保存未发送的内容。", "Save any unsent work before leaving this page."))
        .setNegativeButton(t("取消", "Cancel"), null)
        .setPositiveButton(t("继续", "Continue"), (d, w) -> showPairing(link))
        .show();
  }

  @Override
  protected void onPause() {
    foregrounded = false;
    lastPaused = SystemClock.elapsedRealtime();
    super.onPause();
  }

  @Override
  protected void onResume() {
    super.onResume();
    foregrounded = true;
    if (!saved.contains("credential") || connecting || renewing) return;
    if (web == null && recovery.waiting() && !offline()) {
      connect();
    } else if (web != null) {
      long now = SystemClock.elapsedRealtime();
      if (recovery.renewOnResume(now) && !offline()) renewSilently(false);
      else notifyRecovery(lastPaused != 0 && now - lastPaused >= 60000);
    }
  }

  // Short app switches probe in place. A full resync must respect local drafts.
  private void notifyRecovery(boolean resume) {
    final WebView target = web;
    final long generation = connectionGeneration;
    if (target != null)
      target.post(
          () -> {
            if (!current(generation) || web != target) return;
            target.evaluateJavascript(
                "(()=>{const r=globalThis.codexPhoneRecovery;if(r)r."
                    + (resume ? "resume" : "check")
                    + "()})()",
                null);
          });
  }

  private int dp(int value) {
    return Math.round(value * getResources().getDisplayMetrics().density);
  }

  private void clearViews() {
    if (fileChooser != null) {
      fileChooser.onReceiveValue(null);
      fileChooser = null;
    }
    WebView old = web;
    if (images != null) {
      images.close();
      images = null;
      ServiceWorkerController.getInstance().setServiceWorkerClient(null);
    }
    web = null;
    pendingBack = null;
    if (root != null) root.removeAllViews();
    if (old != null) {
      old.stopLoading();
      old.destroy();
    }
    if (screen != null) {
      screen.destroy();
      screen = null;
    }
  }

  private void layout() {
    clearViews();
    root = new LinearLayout(this);
    root.setOrientation(LinearLayout.VERTICAL);
    root.setBackgroundColor(background);
    root.setOnApplyWindowInsetsListener(
        (view, insets) -> {
          if (Build.VERSION.SDK_INT >= 30) {
            android.graphics.Insets bars =
                insets.getInsets(
                    WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout()
                        | WindowInsets.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
          }
          return insets;
        });
    setContentView(root);
    root.requestApplyInsets();
  }

  private void showScreen(String next, String message, boolean error) {
    showScreen(next, message, error, ConnectionRecovery.STOPPED);
  }

  private void showScreen(String next, String message, boolean error, int retryAfter) {
    if (screen == null) {
      layout();
      screen = new ConnectionScreen(this, t("zh", "en").equals("zh"), dark, this::action);
      root.addView(screen, new LinearLayout.LayoutParams(-1, -1));
    }
    mode = next;
    screen.show(
        mode,
        saved.contains("credential"),
        saved.getString("name", t("我的电脑", "My PC")),
        scanned == null ? saved.getString("gateway", "") : scanned.gateway,
        scanned == null ? "" : scanned.code,
        message,
        error,
        retryAfter);
  }

  private void showPairing(String link) {
    recovery.reset();
    connectionGeneration++;
    connecting = false;
    renewing = false;
    scanned = null;
    if (!link.isEmpty()) {
      try {
        scanned = PairLink.parse(link);
      } catch (Exception invalid) {
        showScreen(
            "home",
            t("请扫描电脑上的配对二维码，或粘贴完整配对链接。", "Scan the pairing code or paste the entire pairing link."),
            true);
        return;
      }
    }
    showScreen(scanned == null ? "home" : "confirm", "", false);
  }

  private void action(String name, String gateway, String code) {
    if (screen == null || connecting) return;
    switch (name) {
      case "scan":
        scanGeneration = connectionGeneration;
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
          openScanner();
        else requestPermissions(new String[] {Manifest.permission.CAMERA}, CAMERA_REQUEST);
        break;
      case "paste":
        ClipboardManager clipboard = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        ClipData clip = clipboard.getPrimaryClip();
        CharSequence value =
            clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).getText();
        if (value == null || value.length() == 0)
          screen.status(t("请先复制配对链接。", "Copy the pairing link first."), false, true);
        else showPairing(value.toString());
        break;
      case "manual":
        scanned = null;
        showScreen("manual", "", false);
        break;
      case "home":
        showPairing("");
        break;
      case "cancel":
      case "retry":
        if (saved.contains("credential")) {
          recovery.reset();
          connect();
        }
        break;
      case "pause":
        if ("saved".equals(mode) && recovery.waiting()) {
          recovery.reset();
          showError(
              t("自动重连已暂停。配对信息已保留。", "Automatic reconnect paused. Your pairing is saved."), false);
        }
        break;
      case "copy":
        if ("saved".equals(mode) && saved.contains("credential")) {
          String url = saved.getString("gateway", "") + "/phone-api/info";
          ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE))
              .setPrimaryClip(ClipData.newPlainText("RemoteVibe", url));
          toast(
              t(
                  "已复制检测地址。可粘贴到浏览器检查网络。",
                  "Test URL copied. Paste it into a browser to check access."));
        }
        break;
      case "pair":
      case "check":
        pair(gateway, code, name.equals("check"));
        break;
    }
  }

  private void openScanner() {
    startActivityForResult(new Intent(this, ScanActivity.class), SCAN_REQUEST);
  }

  private void unavailable() {
    if (screen != null)
      screen.status(
          t(
              "相机不可用。可以粘贴配对链接或手动输入。",
              "Camera unavailable. Paste a pairing link or enter the details manually."),
          false,
          true);
  }

  @Override
  public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
    super.onRequestPermissionsResult(request, permissions, results);
    if (request != CAMERA_REQUEST || !current(scanGeneration) || screen == null) return;
    if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) openScanner();
    else unavailable();
  }

  private String readError(String key) {
    if ("bad_cookie".equals(key)) return cookieError();
    if ("invalid_gateway".equals(key))
      return t(
          "未找到远程vibe 服务，请检查入口地址。", "Could not find the 远程vibe service. Check the gateway address.");
    if ("phone_not_authorized".equals(key))
      return t("手机授权已失效或已被撤销，请重新配对。", "Phone authorization expired or was revoked. Pair again.");
    if ("invalid_pairing_code".equals(key))
      return t("配对码不正确，请检查电脑配对页。", "Incorrect pairing code. Check the pairing page on your PC.");
    if ("pairing_expired".equals(key))
      return t("配对码已过期，请在电脑上重新生成。", "Pairing code expired. Generate a new one on your PC.");
    if ("wrong_computer".equals(key))
      return t("这个入口连接的电脑与配对信息不一致。", "Computer identity does not match this pairing.");
    if ("pairing_locked".equals(key))
      return t(
          "错误次数过多。请在电脑的「远程vibe」中点「配对手机」，生成新码。旧版可搜索「Codex 手机配对」。",
          "Too many attempts. Select 配对手机 in 远程vibe on your PC for a new code. On older PCs, open"
              + " Codex 手机配对.");
    if ("desktop_not_ready".equals(key))
      return t(
          "已连到电脑，请打开 Codex 桌面应用并等待会话加载。",
          "Computer reached. Open Codex Desktop and wait for it to load.");
    if ("desktop_not_registered".equals(key))
      return t(
          "已连到中继，电脑尚未上线。请在电脑上打开「远程vibe」并启动服务。",
          "Relay reached. Start 远程vibe on your PC to bring it online.");
    if ("gateway_not_configured".equals(key) || "origin_not_allowed".equals(key))
      return t(
          "中继配置未完成。请在电脑端检查连接入口和中继设置。",
          "Relay setup is incomplete. Check the gateway and relay settings on your PC.");
    if ("relay_busy".equals(key))
      return t("入口请求过多，请稍后重试。", "The gateway is rate limiting requests. Try again later.");
    return t(
        "中继暂时连不上电脑。请确认电脑已开机联网，且「远程vibe」服务正在运行。",
        "The relay could not reach the PC. Check that it is awake, online and running 远程vibe.");
  }

  private boolean offline() {
    try {
      return connectivity != null && connectivity.getActiveNetwork() == null;
    } catch (RuntimeException unavailable) {
      return false;
    }
  }

  private boolean retryable(Exception e) {
    if (e instanceof ApiException) return ConnectionRecovery.retryable(((ApiException) e).code);
    return e instanceof java.io.IOException && !(e instanceof javax.net.ssl.SSLException);
  }

  private String friendly(Exception error) {
    if (error instanceof ApiException) return readError(((ApiException) error).code);
    if (error instanceof javax.net.ssl.SSLException)
      return t(
          "安全连接失败。请检查证书、手机时间和代理的 HTTPS 设置。",
          "Secure connection failed. Check the certificate, phone clock and VPN settings.");
    if (error instanceof java.security.GeneralSecurityException)
      return t("无法读取本机保存的授权，请重新配对。", "Unable to read the saved authorization. Pair again.");
    if (error instanceof java.io.IOException) {
      if (offline())
        return t(
            "手机没有联网。请连接 Wi-Fi 或打开移动数据。", "Phone offline. Connect to Wi-Fi or enable mobile data.");
      if (error instanceof java.net.UnknownHostException)
        return t(
            "无法解析入口域名。请检查地址和手机 VPN 分流，或切换网络。",
            "Cannot resolve the gateway. Check its address and VPN app list, or switch networks.");
      if (error instanceof java.net.SocketTimeoutException)
        return t(
            "连接超时。请切换网络，或在电脑端检查中继状态。",
            "Connection timed out. Switch networks or check the relay on your PC.");
      return t(
          "应用无法访问入口。如果浏览器能打开，请把「远程vibe」加入手机 VPN 的代理应用列表，或切换网络。",
          "App cannot reach the gateway. If it opens in a browser, include 远程vibe in the VPN"
              + " app list or switch networks.");
    }
    return t(
        "未收到有效的连接信息，请核对入口后重试。", "Invalid connection details. Check the gateway and try again.");
  }

  private void pair(String raw, String digits, boolean probe) {
    if (connecting || !("manual".equals(mode) || "confirm".equals(mode))) return;
    final PairLink link = scanned;
    final String gateway, code = link == null ? digits.trim().replace(" ", "") : link.code;
    try {
      gateway = link == null ? PairLink.origin(raw) : link.gateway;
    } catch (Exception e) {
      screen.status(t("请输入完整的 HTTPS 入口地址。", "Enter a valid HTTPS gateway address."), false, true);
      return;
    }
    if (!probe && !code.matches("[0-9]{8}")) {
      screen.status(t("请输入 8 位配对码。", "Enter an 8-digit pairing code."), false, true);
      return;
    }
    final long generation = ++connectionGeneration;
    connecting = true;
    renewing = false;
    screen.status(t("正在核对电脑身份…", "Checking computer identity…"), true, false);
    network.execute(
        () -> {
          try {
            if (!current(generation)) return;
            JSONObject info = PhoneApi.info(gateway, link == null ? null : link.device);
            String device = info.getString("deviceId");
            if (!current(generation)) return;
            if (probe) {
              String label = info.optString("deviceName", device);
              whenCurrent(
                  generation,
                  () -> {
                    connecting = false;
                    screen.status(
                        t("已找到电脑 ", "Computer reached · ")
                            + label
                            + t("。未使用配对码。", " · Pairing code unused."),
                        false,
                        false);
                  });
              return;
            }
            ApiResult linked =
                PhoneApi.pair(gateway, device, code, Build.MANUFACTURER + " " + Build.MODEL);
            if (!current(generation)) return;
            final String encrypted = PhoneApi.encrypt(linked.body.getString("credential")),
                phone = linked.body.getString("phoneId"),
                name = linked.body.getString("deviceName");
            discardImages();
            installCookie(
                gateway,
                linked.cookie,
                generation,
                () -> {
                  saved
                      .edit()
                      .putString("gateway", gateway)
                      .putString("device", device)
                      .putString("phone", phone)
                      .putString("name", name)
                      .putString("credential", encrypted)
                      .remove("lastUrl")
                      .apply();
                  scanned = null;
                  showWeb(gateway);
                },
                () -> {
                  connecting = false;
                  screen.status(cookieError(), false, true);
                });
          } catch (Exception e) {
            whenCurrent(
                generation,
                () -> {
                  connecting = false;
                  screen.status(friendly(e), false, true);
                });
          }
        });
  }

  private void connect() {
    if (connecting || !saved.contains("credential")) return;
    scanned = null;
    if (offline()) {
      showError(friendly(new java.io.IOException()), true);
      return;
    }
    recovery.connecting();
    final long generation = ++connectionGeneration;
    final SavedConnection connection = savedConnection();
    connecting = true;
    renewing = false;
    showScreen("saved", t("正在恢复上次会话…", "Restoring your conversation…"), false);
    network.execute(
        () -> {
          try {
            if (!current(generation)) return;
            ApiResult result = PhoneApi.session(connection);
            if (!current(generation)) return;
            installCookie(
                connection.gateway,
                result.cookie,
                generation,
                () -> showWeb(connection.gateway),
                () -> showError(cookieError(), false));
          } catch (Exception e) {
            if (current(generation) && permanent(e)) discardImages();
            whenCurrent(generation, () -> showError(friendly(e), retryable(e)));
          }
        });
  }

  private String cookieError() {
    return t(
        "系统 WebView 没有保存会话。请更新 WebView 后重试。",
        "WebView could not save the session. Update WebView and retry.");
  }

  private void installCookie(
      String gateway, String cookie, long generation, Runnable done, Runnable failed)
      throws Exception {
    if (!current(generation)) return;
    if (cookie == null || !cookie.startsWith("bridge_phone_session="))
      throw new ApiException("bad_cookie");
    whenCurrent(
        generation,
        () -> {
          CookieManager manager = CookieManager.getInstance();
          manager.setAcceptCookie(true);
          manager.setCookie(
              gateway,
              cookie,
              ok -> {
                if (!current(generation) || network.isShutdown()) return;
                if (!Boolean.TRUE.equals(ok)) {
                  failed.run();
                  return;
                }
                network.execute(
                    () -> {
                      if (!current(generation)) return;
                      try {
                        manager.flush();
                      } catch (RuntimeException error) {
                        whenCurrent(generation, failed);
                        return;
                      }
                      SecretKey mediaKey = ImageSession.openKey(saved);
                      whenCurrent(
                          generation,
                          () -> {
                            imageKey = mediaKey;
                            imageCookie = cookie.split(";", 2)[0];
                            if (images != null) images.renew(imageCookie);
                            connecting = false;
                            renewing = false;
                            recovery.authorized(SystemClock.elapsedRealtime());
                            done.run();
                          });
                    });
              });
        });
  }

  private void renewSilently(boolean requested) {
    if (renewing || connecting || web == null) return;
    if (!requested
        && (!foregrounded || offline() || !recovery.canRenew(SystemClock.elapsedRealtime())))
      return;
    final long generation = connectionGeneration;
    final SavedConnection connection = savedConnection();
    renewing = true;
    network.execute(
        () -> {
          try {
            if (!current(generation)) return;
            ApiResult result = PhoneApi.session(connection);
            if (!current(generation)) return;
            installCookie(
                connection.gateway,
                result.cookie,
                generation,
                () -> {
                  if (web == null) return;
                  if (!requested) {
                    notifyRecovery(true);
                    return;
                  }
                  toast(t("已更新授权，正在检查电脑连接…", "Authorization renewed. Checking the PC…"));
                  WebView target = web;
                  target.evaluateJavascript(
                      "(()=>{if(globalThis.codexPhoneRecovery){codexPhoneRecovery.resume();return"
                          + " true}return false})()",
                      ok -> {
                        if (!current(generation) || target != web || !"false".equals(ok)) return;
                        new AlertDialog.Builder(this)
                            .setMessage(t("刷新会话会清除未发送的草稿。", "Refreshing clears unsent drafts."))
                            .setNegativeButton(t("取消", "Cancel"), null)
                            .setPositiveButton(
                                t("刷新", "Refresh"),
                                (dialog, which) -> {
                                  if (currentView(target)) target.reload();
                                })
                            .show();
                      });
                },
                () -> {
                  renewing = false;
                  recovery.renewalFailed(SystemClock.elapsedRealtime());
                  toast(cookieError());
                });
          } catch (Exception e) {
            if (current(generation) && permanent(e)) discardImages();
            whenCurrent(
                generation,
                () -> {
                  renewing = false;
                  recovery.renewalFailed(SystemClock.elapsedRealtime());
                  if (permanent(e)) {
                    showError(friendly(e), false);
                    return;
                  }
                  if (requested) toast(friendly(e));
                  // A failing renewal must not trigger a probe that immediately renews again.
                  // A subsequent foreground check or the page poll will retry once eligible.
                });
          }
        });
  }

  private void toast(String message) {
    android.widget.Toast.makeText(this, message, android.widget.Toast.LENGTH_LONG).show();
  }

  private void showError(String reason, boolean retry) {
    final long generation = ++connectionGeneration;
    connecting = false;
    renewing = false;
    int delay = recovery.waitForRetry(retry, offline());
    if (retry && delay == ConnectionRecovery.STOPPED)
      reason += t(" 自动重试已结束。", " Automatic retries stopped.");
    showScreen("saved", reason, true, delay);
    if (delay > 0) {
      root.postDelayed(
          () -> {
            if (current(generation) && foregrounded && !connecting && recovery.waiting()) connect();
          },
          delay * 1000L);
    }
  }

  private boolean sameOrigin(String value) {
    return PairLink.sameOrigin(saved.getString("gateway", ""), value);
  }

  private void discardImages() {
    ImageSession old = images;
    if (old != null) old.close();
    saved.edit().remove("image-key").apply();
    ImageStore.clearFiles(imageDirectory);
  }

  private void showWeb(String gateway) {
    mode = "web";
    layout();
    LinearLayout bar = new LinearLayout(this);
    bar.setGravity(Gravity.CENTER_VERTICAL);
    bar.setPadding(dp(15), 0, dp(7), 0);
    TextView title = new TextView(this);
    title.setText(saved.getString("name", t("我的电脑", "My PC")));
    title.setTextSize(13);
    title.setTextColor(dark ? 0xffc7ccce : 0xff60666b);
    title.setSingleLine(true);
    title.setEllipsize(android.text.TextUtils.TruncateAt.END);
    bar.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
    TextView menu = new TextView(this);
    menu.setText("•••");
    menu.setTextColor(foreground);
    menu.setLetterSpacing(.12f);
    menu.setTextSize(15);
    menu.setGravity(Gravity.CENTER);
    menu.setContentDescription(t("电脑连接设置", "Connection settings"));
    menu.setOnClickListener(
        v -> {
          if (connecting || web == null) return;
          long generation = connectionGeneration;
          new AlertDialog.Builder(this)
              .setTitle(title.getText())
              .setItems(
                  new String[] {
                    t("全部图片", "All images"),
                    t("重新连接", "Reconnect"),
                    t("查看连接入口", "Show gateway"),
                    t("清除图片缓存", "Clear image cache"),
                    t("解除手机绑定", "Unpair phone")
                  },
                  (dialog, item) -> {
                    if (!current(generation) || web == null || connecting) return;
                    if (item == 0)
                      web.evaluateJavascript(
                          WebCommands.pictures(JSONObject.quote(gateway)),
                          opened -> {
                            if (current(generation) && !"true".equals(opened))
                              toast(t("请先打开一条会话", "Open a conversation first"));
                          });
                    else if (item == 1) renewSilently(true);
                    else if (item == 2)
                      new AlertDialog.Builder(this)
                          .setTitle(title.getText())
                          .setMessage(gateway)
                          .setPositiveButton(t("完成", "Done"), null)
                          .show();
                    else if (item == 3) confirmClearImages();
                    else confirmUnpair();
                  })
              .setNegativeButton(t("取消", "Cancel"), null)
              .show();
        });
    bar.addView(menu, new LinearLayout.LayoutParams(dp(48), dp(40)));
    title.setOnClickListener(v -> menu.performClick());
    root.addView(bar);
    ProgressBar progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
    root.addView(progress, new LinearLayout.LayoutParams(-1, dp(2)));
    web = new WebView(this);
    web.setBackgroundColor(background);
    root.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
    WebSettings settings = web.getSettings();
    settings.setJavaScriptEnabled(true);
    // Respect HTTP freshness for static assets and no-store for authenticated replies.
    settings.setCacheMode(WebSettings.LOAD_DEFAULT);
    settings.setDomStorageEnabled(true);
    settings.setAllowFileAccess(false);
    settings.setAllowContentAccess(true);
    settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    settings.setMediaPlaybackRequiresUserGesture(true);
    CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
    final long mediaGeneration = connectionGeneration;
    final ImageSession session =
        new ImageSession(
            imageDirectory,
            savedConnection(),
            imageKey,
            imageCookie,
            () -> whenCurrent(mediaGeneration, () -> renewSilently(false)));
    images = session;
    ServiceWorkerController.getInstance()
        .setServiceWorkerClient(
            new ServiceWorkerClient() {
              @Override
              public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                return images == session ? session.intercept(request) : null;
              }
            });
    web.setWebViewClient(
        new WebViewClient() {
          @Override
          public WebResourceResponse shouldInterceptRequest(
              WebView view, WebResourceRequest request) {
            return images == session ? session.intercept(request) : null;
          }

          // Restrict the cached command to this WebView and its paired origin.
          private String installScript;
          private long pageGeneration;

          @Override
          public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            pageGeneration++;
          }

          @Override
          public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!currentView(view)) return true;
            String value = request.getUrl().toString();
            if ("phone-ui://connection".equals(value)) {
              if (request.isForMainFrame() && request.hasGesture() && sameOrigin(view.getUrl()))
                menu.performClick();
              return true;
            }
            if (sameOrigin(value)) {
              // Full-page desktop file browser/editor routes are not meant for the
              // app WebView; following them replaces the conversation with a
              // standalone page (often a bare error) that cannot return to the chat.
              String path = request.getUrl().getPath();
              if (request.isForMainFrame()
                  && request.hasGesture()
                  && path != null
                  && (path.equals("/codex-local-browse")
                      || path.startsWith("/codex-local-browse/")
                      || path.equals("/codex-local-edit")
                      || path.startsWith("/codex-local-edit/")
                      || path.equals("/codex-local-file"))) {
                toast(t("电脑本地文件请在电脑上查看", "Open local files on your computer"));
                return true;
              }
              return false;
            }
            if ("about:blank".equals(value)) return false;
            if (request.isForMainFrame()
                && request.hasGesture()
                && (value.startsWith("https://") || value.startsWith("http://"))) {
              try {
                startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
              } catch (Exception ignored) {
              }
            }
            return true;
          }

          @Override
          public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
            if (!currentView(view)) return;
            String route = PairLink.conversation(gateway, saved.getString("device", ""), url);
            if (!route.isEmpty()) saved.edit().putString("lastUrl", route).apply();
          }

          @Override
          public void onPageFinished(WebView view, String url) {
            if (!currentView(view) || !sameOrigin(url) || !sameOrigin(view.getUrl())) return;
            recovery.reset();
            final long page = pageGeneration;
            try {
              if (installScript == null) {
                String css = ConnectionScreen.read(getAssets().open("mobile.css"));
                String mobile = ConnectionScreen.read(getAssets().open("mobile.js"));
                installScript =
                    WebCommands.install(JSONObject.quote(gateway), JSONObject.quote(css), mobile);
              }
              view.evaluateJavascript(
                  installScript,
                  merged -> {
                    if (currentView(view) && page == pageGeneration && sameOrigin(view.getUrl()))
                      bar.setVisibility("true".equals(merged) ? View.GONE : View.VISIBLE);
                  });
            } catch (java.io.IOException | IllegalStateException unavailable) {
              bar.setVisibility(View.VISIBLE);
              toast(
                  t("手机界面资源加载失败，请重新打开应用。", "Mobile UI resources could not load. Reopen the app."));
            }
          }

          @Override
          public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            if (currentView(view) && sameOrigin(error.getUrl()))
              showError(
                  t("证书验证失败，请检查入口地址和手机时间。", "Check the gateway certificate and phone clock."),
                  false);
          }

          @Override
          public void onReceivedError(
              WebView view, WebResourceRequest request, WebResourceError error) {
            if (currentView(view) && request.isForMainFrame())
              showError(friendly(new java.io.IOException()), true);
          }

          @Override
          public void onReceivedHttpError(
              WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (!currentView(view)) return;
            int status = response.getStatusCode();
            if (!request.isForMainFrame()) {
              if (status == 401
                  && sameOrigin(request.getUrl().toString())
                  && (request.getUrl().getPath().startsWith("/codex-api/")
                      || request.getUrl().getPath().startsWith("/phone-api/")))
                renewSilently(false);
              return;
            }
            if (status >= 400)
              showError(
                  status == 401
                      ? t("正在恢复授权。", "Restoring authorization.")
                      : readError("desktop_unreachable"),
                  status == 401 || status >= 500);
          }

          @Override
          public boolean onRenderProcessGone(
              WebView view, android.webkit.RenderProcessGoneDetail detail) {
            if (view == web)
              showError(t("手机页面意外退出，正在恢复。", "WebView stopped. Restoring your conversation."), true);
            return true;
          }
        });
    web.setWebChromeClient(
        new WebChromeClient() {
          @Override
          public void onProgressChanged(WebView view, int value) {
            if (!currentView(view)) return;
            progress.setProgress(value);
            progress.setVisibility(value == 100 ? View.INVISIBLE : View.VISIBLE);
          }

          @Override
          public boolean onShowFileChooser(
              WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (!currentView(view)) return false;
            if (fileChooser != null) fileChooser.onReceiveValue(null);
            fileChooser = callback;
            try {
              prunePickedFiles();
              startActivityForResult(chooserIntent(params), FILE_REQUEST);
            } catch (Exception e) {
              fileChooser = null;
              return false;
            }
            return true;
          }
        });
    String device = saved.getString("device", "");
    String last = PairLink.conversation(gateway, device, saved.getString("lastUrl", ""));
    web.loadUrl(last.isEmpty() ? gateway + "/#/device/" + device : last);
  }

  private void confirmClearImages() {
    final ImageSession session = images;
    final WebView current = web;
    new AlertDialog.Builder(this)
        .setTitle(t("清除图片缓存？", "Clear image cache?"))
        .setMessage(
            t(
                "仅删除手机上保存的图片副本。电脑原图和会话都会保留。",
                "Remove local copies on this phone. Originals and conversations stay on the"
                    + " computer."))
        .setNegativeButton(t("取消", "Cancel"), null)
        .setPositiveButton(
            t("清除", "Clear"),
            (d, w) -> {
              if (!currentView(current) || images != session || session == null) return;
              current.evaluateJavascript(
                  "window.codexPhonePictures?.pause?.()",
                  ignored -> {
                    if (images != session || network.isShutdown()) return;
                    network.execute(
                        () -> {
                          session.clear();
                          runOnUiThread(
                              () -> {
                                if (images == session) toast(t("图片缓存已清除", "Image cache cleared"));
                              });
                        });
                  });
            })
        .show();
  }

  private void confirmUnpair() {
    final long dialogGeneration = connectionGeneration;
    new AlertDialog.Builder(this)
        .setTitle(t("解除手机绑定？", "Unpair this phone?"))
        .setMessage(
            t(
                "解除后需要重新使用电脑上的配对码。电脑会话会保留。",
                "You will need a new pairing code. Desktop conversations are kept."))
        .setNegativeButton(t("取消", "Cancel"), null)
        .setPositiveButton(
            t("解除绑定", "Unpair"),
            (dialog, which) -> {
              if (!current(dialogGeneration)) return;
              final long generation = ++connectionGeneration;
              final SavedConnection connection = savedConnection();
              connecting = true;
              renewing = false;
              recovery.reset();
              network.execute(
                  () -> {
                    try {
                      if (!current(generation)) return;
                      PhoneApi.unpair(connection);
                      if (current(generation)) discardImages();
                      whenCurrent(
                          generation,
                          () -> {
                            saved.edit().clear().apply();
                            CookieManager manager = CookieManager.getInstance();
                            manager.removeAllCookies(
                                ok -> {
                                  if (!current(generation) || network.isShutdown()) return;
                                  network.execute(
                                      () -> {
                                        if (!current(generation)) return;
                                        manager.flush();
                                        whenCurrent(generation, () -> showPairing(""));
                                      });
                                });
                          });
                    } catch (Exception e) {
                      whenCurrent(
                          generation,
                          () -> {
                            connecting = false;
                            renewing = false;
                            new AlertDialog.Builder(this)
                                .setMessage(
                                    t(
                                        "暂时无法通知电脑解除授权，请联网后重试。",
                                        "Could not notify computer. Reconnect and try again."))
                                .setPositiveButton(t("知道了", "OK"), null)
                                .show();
                          });
                    }
                  });
            })
        .show();
  }

  @Override
  protected void onActivityResult(int request, int result, Intent data) {
    super.onActivityResult(request, result, data);
    if (request == SCAN_REQUEST && current(scanGeneration) && screen != null) {
      if (result == RESULT_OK && data != null) showPairing(data.getStringExtra("pair"));
      else if (result == RESULT_FIRST_USER) unavailable();
    }
    if (request == FILE_REQUEST) {
      ValueCallback<Uri[]> chooser = fileChooser;
      fileChooser = null;
      if (chooser == null) return;
      if (result != RESULT_OK) {
        chooser.onReceiveValue(null);
        return;
      }
      StringBuilder problems = new StringBuilder();
      Uri[] selected = resolvePickedUris(data, problems);
      chooser.onReceiveValue(selected.length > 0 ? selected : null);
      if (selected.length > 0) {
        toast(
            t(
                "已选择 " + selected.length + " 个附件",
                selected.length + " attachment" + (selected.length == 1 ? "" : "s") + " selected"));
        if (problems.length() > 0)
          new AlertDialog.Builder(this)
              .setTitle(t("部分附件无法读取", "Some attachments could not be read"))
              .setMessage(problems.toString())
              .setPositiveButton(t("知道了", "OK"), null)
              .show();
      } else {
        String detail =
            data == null
                ? "result=OK, data=null"
                : "result=OK, data=" + data + "\nextras=" + data.getExtras();
        new AlertDialog.Builder(this)
            .setTitle(t("没有拿到所选文件", "No file received"))
            .setMessage(detail + (problems.length() > 0 ? "\n" + problems : ""))
            .setPositiveButton(t("知道了", "OK"), null)
            .show();
      }
      return;
    }
  }

  private Intent chooserIntent(WebChromeClient.FileChooserParams params) {
    Intent fallback = params.createIntent();
    try {
      Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
      intent.addCategory(Intent.CATEGORY_OPENABLE);
      ArrayList<String> mimes = new ArrayList<>();
      boolean any = false;
      String[] accept = params.getAcceptTypes();
      if (accept != null)
        for (String value : accept) {
          if (value == null) continue;
          value = value.trim();
          if (value.isEmpty()) continue;
          if (value.startsWith(".")) {
            String mime =
                android.webkit.MimeTypeMap.getSingleton()
                    .getMimeTypeFromExtension(value.substring(1).toLowerCase());
            if (mime != null) mimes.add(mime);
            else any = true;
          } else if (value.contains("/") && !"*/*".equals(value)) mimes.add(value);
          else any = true;
        }
      if (any || mimes.isEmpty()) intent.setType("*/*");
      else if (mimes.size() == 1) intent.setType(mimes.get(0));
      else {
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toArray(new String[0]));
      }
      if (params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE)
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
      if (intent.resolveActivity(getPackageManager()) == null) return fallback;
      return intent;
    } catch (Exception error) {
      return fallback;
    }
  }

  private static void addPickedUri(ArrayList<Uri> into, Uri uri) {
    if (uri == null) return;
    for (Uri existing : into) if (existing.equals(uri)) return;
    into.add(uri);
  }

  private static ArrayList<Uri> rawPickedUris(Intent data) {
    ArrayList<Uri> uris = new ArrayList<>();
    if (data == null) return uris;
    addPickedUri(uris, data.getData());
    ClipData clip = data.getClipData();
    if (clip != null)
      for (int i = 0; i < clip.getItemCount(); i++) {
        ClipData.Item item = clip.getItemAt(i);
        addPickedUri(uris, item.getUri());
        if (item.getIntent() != null) addPickedUri(uris, item.getIntent().getData());
      }
    Bundle extras = data.getExtras();
    if (extras != null) {
      Object stream = extras.get(Intent.EXTRA_STREAM);
      if (stream instanceof Uri) addPickedUri(uris, (Uri) stream);
      else if (stream instanceof ArrayList)
        for (Object entry : (ArrayList<?>) stream) if (entry instanceof Uri) addPickedUri(uris, (Uri) entry);
      else if (stream instanceof Uri[])
        for (Uri entryUri : (Uri[]) stream) addPickedUri(uris, entryUri);
    }
    return uris;
  }

  private static String pickedName(ContentResolver resolver, Uri uri) {
    try (android.database.Cursor cursor =
        resolver.query(
            uri,
            new String[] {android.provider.OpenableColumns.DISPLAY_NAME},
            null,
            null,
            null)) {
      if (cursor != null && cursor.moveToFirst()) {
        String name = cursor.getString(0);
        if (name != null && !name.trim().isEmpty()) return name.trim();
      }
    } catch (Exception ignored) {
    }
    String last = uri.getLastPathSegment();
    if (last != null && !last.isEmpty()) {
      int slash = Math.max(last.lastIndexOf('/'), last.lastIndexOf(':'));
      return slash >= 0 && slash + 1 < last.length() ? last.substring(slash + 1) : last;
    }
    return "file";
  }

  private Uri importPicked(ContentResolver resolver, Uri source) throws IOException {
    String name = pickedName(resolver, source);
    if (name.length() > 120) name = name.substring(name.length() - 120);
    name = name.replaceAll("[\\\\/\\x00-\\x1f]", "_");
    if (name.isEmpty() || ".".equals(name) || "..".equals(name)) name = "file";
    File dir = PickedFileProvider.directory(this);
    if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("cache mkdirs failed");
    String token = UUID.randomUUID().toString();
    File temp = new File(dir, token + ".tmp");
    File dest = new File(dir, token + ".dat");
    long total = 0;
    try (InputStream in = resolver.openInputStream(source)) {
      if (in == null) throw new IOException("openInputStream returned null");
      try (FileOutputStream out = new FileOutputStream(temp)) {
        byte[] buffer = new byte[64 * 1024];
        int n;
        while ((n = in.read(buffer)) >= 0) {
          if (n == 0) continue;
          total += n;
          if (total > 100L * 1024 * 1024) throw new IOException("file too large");
          out.write(buffer, 0, n);
        }
      }
    } catch (IOException | RuntimeException error) {
      temp.delete();
      throw error;
    }
    if (total == 0) {
      temp.delete();
      throw new IOException("empty file");
    }
    if (!temp.renameTo(dest)) {
      temp.delete();
      throw new IOException("rename failed");
    }
    return new Uri.Builder()
        .scheme("content")
        .authority(PickedFileProvider.authority(this))
        .appendPath("f")
        .appendPath(token)
        .appendPath(name)
        .build();
  }

  private Uri[] resolvePickedUris(Intent data, StringBuilder problems) {
    ArrayList<Uri> raw = rawPickedUris(data);
    ContentResolver resolver = getContentResolver();
    Uri[] out = new Uri[raw.size()];
    for (int i = 0; i < raw.size(); i++) {
      try {
        out[i] = importPicked(resolver, raw.get(i));
      } catch (Exception error) {
        problems.append(raw.get(i)).append(": ").append(error).append("\n");
        out[i] = raw.get(i);
      }
    }
    return out;
  }

  private void prunePickedFiles() {
    File dir = PickedFileProvider.directory(this);
    File[] entries = dir.listFiles();
    if (entries == null) return;
    long cutoff = System.currentTimeMillis() - 24L * 60 * 60 * 1000;
    for (File entry : entries) if (entry.lastModified() < cutoff) entry.delete();
  }

  @Override
  public void onBackPressed() {
    if (web != null) {
      final WebView target = web;
      if (pendingBack == target) return;
      final long generation = connectionGeneration;
      final String url = target.getUrl();
      if (!sameOrigin(url)) {
        moveTaskToBack(true);
        return;
      }
      pendingBack = target;
      target.evaluateJavascript(
          WebCommands.back(JSONObject.quote(saved.getString("gateway", ""))),
          action -> {
            if (pendingBack != target) return;
            pendingBack = null;
            if (!current(generation)
                || !currentView(target)
                || !url.equals(target.getUrl())
                || "\"handled\"".equals(action)) return;
            if ("\"navigate\"".equals(action)) {
              leavePage(target);
              return;
            }
            if (!"\"draft\"".equals(action)) {
              // Standalone pages (file previews, error pages) and interrupted
              // navigations do not run the SPA back script. Use WebView history
              // first so back always returns to the previous page when possible.
              leavePage(target);
              return;
            }
            new AlertDialog.Builder(this)
                .setTitle(t("离开当前会话？", "Leave this conversation?"))
                .setMessage(
                    t("返回可能会丢失未发送的草稿或附件。", "Going back may discard an unsent draft or attachment."))
                .setNegativeButton(t("继续编辑", "Keep editing"), null)
                .setPositiveButton(
                    t("仍然返回", "Go back"),
                    (dialog, which) -> {
                      if (current(generation) && currentView(target) && url.equals(target.getUrl()))
                        leavePage(target);
                    })
                .show();
          });
    } else if (screen != null && !connecting && ("manual".equals(mode) || "confirm".equals(mode)))
      showPairing("");
    else super.onBackPressed();
  }

  private void leavePage(WebView target) {
    if (target.canGoBack()) target.goBack();
    else moveTaskToBack(true);
  }

  @Override
  protected void onDestroy() {
    connectionGeneration++;
    if (connectivity != null)
      try {
        connectivity.unregisterNetworkCallback(networkCallback);
      } catch (RuntimeException ignored) {
      }
    clearViews();
    network.shutdownNow();
    super.onDestroy();
  }
}
