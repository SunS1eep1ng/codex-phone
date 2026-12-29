package io.github.suns1eep1ng.codexphone;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import java.util.Collections;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** User-enabled cross-device messaging. The socket is a wakeup, never the source of a decision. */
public final class ReminderService extends Service {
  private static final String STATUS = "connection-v1", ALERTS = "inbox-v1";
  private static final int SERVICE = 730, INBOX = 731, SAMPLE = 732;
  private static final String OPEN = "remotevibe.OPEN_INBOX";
  private static final String STOP = "remotevibe.STOP_REMINDERS";
  private static final int FLAGS = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
  // Activity and service lifecycle calls run on this process's main looper.
  private static ReminderService running;
  private static boolean inChat;
  private final Handler main = new Handler(Looper.getMainLooper());
  private final ExecutorService worker = Executors.newSingleThreadExecutor();
  private final Runnable read = this::refresh;
  private SharedPreferences prefs;
  private PhoneApi.SavedConnection paired;
  private NotificationManager notifications;
  private ConnectivityManager connectivity;
  private Network network;
  private ReminderSocket socket;
  private int generation, failures, socketFailures;
  private long retrySocketAt;
  private boolean reading, again, stopped, live, networkChanged;
  private String cookie, status = "", tapToken = "", tapId;

  private static String t(Context c, String zh, String en) {
    return "zh".equals(c.getResources().getConfiguration().getLocales().get(0).getLanguage())
        ? zh
        : en;
  }

  static void channels(Context c) {
    NotificationManager manager = c.getSystemService(NotificationManager.class);
    NotificationChannel inbox =
        new NotificationChannel(
            ALERTS, t(c, "提问和审批", "Questions and approvals"), NotificationManager.IMPORTANCE_HIGH);
    inbox.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
    manager.createNotificationChannel(inbox);
    manager.createNotificationChannel(
        new NotificationChannel(
            STATUS, t(c, "后台连接", "Background connection"), NotificationManager.IMPORTANCE_LOW));
  }

  static boolean allowed(Context c) {
    NotificationManager manager = c.getSystemService(NotificationManager.class);
    NotificationChannel channel = manager.getNotificationChannel(ALERTS);
    return manager.areNotificationsEnabled()
        && (channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE);
  }

  static boolean enabled(SharedPreferences p) {
    String phone = p.getString("phone", "");
    return !phone.isEmpty()
        && phone.equals(p.getString("remindersFor", ""))
        && p.contains("credential");
  }

  static boolean active() {
    return running != null && running.current();
  }

  static void disable(Context c, SharedPreferences p) {
    p.edit().remove("remindersFor").remove("notified").apply();
    if (running != null) running.shutdown();
    c.stopService(new Intent(c, ReminderService.class));
    NotificationManager manager = c.getSystemService(NotificationManager.class);
    manager.cancel(INBOX);
    manager.cancel(SAMPLE);
  }

  static void visible(boolean visible) {
    if (inChat == visible) return;
    inChat = visible;
    if (running != null) running.schedule(visible ? 0 : 750);
  }

  static String takeTap(Intent intent) {
    if (!OPEN.equals(intent.getAction())) return null;
    intent.setAction(null);
    // Only an opaque click ID crosses the notification boundary. Cold starts
    // without the in-memory mapping always open the current inbox.
    if (running != null
        && running.tapId != null
        && running.tapId.equals(intent.getStringExtra("tap"))) return running.tapToken;
    return "";
  }

  private static PendingIntent open(Context c, int id, String tap) {
    Intent intent =
        new Intent(c, MainActivity.class)
            .setAction(OPEN)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    if (tap != null) intent.putExtra("tap", tap);
    return PendingIntent.getActivity(c, id, intent, FLAGS);
  }

  private static Notification.Builder alert(Context c, int id, String tap) {
    return new Notification.Builder(c, ALERTS)
        .setSmallIcon(R.drawable.ic_reminder)
        .setColor(0xff2857ed)
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setCategory(Notification.CATEGORY_MESSAGE)
        .setContentIntent(open(c, id, tap))
        .setAutoCancel(true);
  }

  static void sample(Context c) {
    c.getSystemService(NotificationManager.class)
        .notify(
            SAMPLE,
            alert(c, SAMPLE, null)
                .setContentTitle(t(c, "远程vibe · 测试通知", "RemoteVibe · Test notification"))
                .setContentText(t(c, "点此查看待办。这条测试无需回复。", "Tap to view the inbox. No reply needed."))
                .setTimeoutAfter(60000)
                .build());
  }

  private void connection(String text) {
    if (status.equals(text)) return;
    status = text;
    PendingIntent stop =
        PendingIntent.getService(
            this, SERVICE, new Intent(this, ReminderService.class).setAction(STOP), FLAGS);
    Notification notice =
        new Notification.Builder(this, STATUS)
            .setSmallIcon(R.drawable.ic_reminder)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setShowWhen(false)
            .setContentTitle(t(this, "远程vibe · 待办提醒", "RemoteVibe · Reminders"))
            .setContentText(text)
            .setContentIntent(open(this, SERVICE, null))
            .addAction(
                new Notification.Action.Builder(null, t(this, "关闭提醒", "Turn off"), stop).build())
            .build();
    if (running == this) notifications.notify(SERVICE, notice);
    else startForeground(SERVICE, notice);
  }

  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    prefs = getSharedPreferences("connection", MODE_PRIVATE);
    notifications = getSystemService(NotificationManager.class);
    if (intent != null && STOP.equals(intent.getAction())) {
      disable(this, prefs);
      stopSelf();
      return START_NOT_STICKY;
    }
    if (stopped || !enabled(prefs) || !allowed(this)) {
      stopSelf();
      return START_NOT_STICKY;
    }
    if (running == this) {
      schedule(0);
      return START_STICKY;
    }
    try {
      channels(this);
      connection(t(this, "正在连接电脑…", "Connecting to your computer…"));
    } catch (RuntimeException restricted) {
      prefs.edit().remove("remindersFor").apply();
      android.widget.Toast.makeText(
              this,
              t(this, "无法开启提醒，请检查后台运行权限。", "Could not start reminders. Check background access."),
              android.widget.Toast.LENGTH_LONG)
          .show();
      stopSelf();
      return START_NOT_STICKY;
    }
    running = this;
    paired =
        new PhoneApi.SavedConnection(
            prefs.getString("gateway", ""),
            prefs.getString("device", ""),
            prefs.getString("phone", ""),
            prefs.getString("credential", ""));
    connectivity = getSystemService(ConnectivityManager.class);
    try {
      connectivity.registerDefaultNetworkCallback(changes, main);
    } catch (RuntimeException unavailable) {
      connectivity = null;
    }
    schedule(0);
    return START_STICKY;
  }

  private final ConnectivityManager.NetworkCallback changes =
      new ConnectivityManager.NetworkCallback() {
        @Override
        public void onAvailable(Network next) {
          if (stopped || next.equals(network)) return;
          network = next;
          networkChanged = reading;
          resetSocket();
          retrySocketAt = 0;
          socketFailures = 0;
          schedule(0);
        }

        @Override
        public void onLost(Network previous) {
          if (stopped || !previous.equals(network)) return;
          network = null;
          resetSocket();
          connection(t(ReminderService.this, "等待网络恢复…", "Waiting for network…"));
          schedule(3000);
        }
      };

  private boolean current() {
    return !stopped
        && running == this
        && enabled(prefs)
        && paired.phone.equals(prefs.getString("phone", ""))
        && allowed(this);
  }

  private void schedule(long delay) {
    if (stopped) return;
    main.removeCallbacks(read);
    if (reading) again = true;
    else main.postDelayed(read, delay);
  }

  private void resetSocket() {
    generation++;
    live = false;
    if (socket != null) socket.close();
    socket = null;
  }

  private void lost(int serial) {
    if (serial != generation || stopped) return;
    resetSocket();
    retrySocketAt =
        SystemClock.elapsedRealtime() + 1000L * ReminderState.retrySeconds(++socketFailures);
    schedule(1000);
  }

  private void listen() {
    if (socket != null || SystemClock.elapsedRealtime() < retrySocketAt) return;
    int serial = ++generation;
    try {
      socket =
          ReminderSocket.open(
              paired,
              cookie,
              () ->
                  main.post(
                      () -> {
                        if (serial != generation || stopped) return;
                        live = true;
                        socketFailures = 0;
                        schedule(120);
                      }),
              () -> main.post(() -> lost(serial)));
    } catch (Exception | LinkageError unavailable) {
      lost(serial);
    }
  }

  private void refresh() {
    if (!current()) {
      stopSelf();
      return;
    }
    reading = true;
    again = false;
    networkChanged = false;
    final String currentCookie = cookie;
    worker.execute(
        () -> {
          String session = currentCookie;
          try {
            if (session == null) {
              PhoneApi.ApiResult result = PhoneApi.session(paired);
              if (!paired.phone.equals(result.body.optString("phoneId")) || result.cookie == null)
                throw new PhoneApi.ApiException("bad_cookie");
              session = result.cookie.split(";", 2)[0];
              if (!session.matches("bridge_phone_session=[A-Za-z0-9_-]{1,256}"))
                throw new PhoneApi.ApiException("bad_cookie");
            }
            List<ReminderState.Item> items = ReminderInbox.fetch(paired, session);
            String used = session;
            main.post(() -> complete(used, items, null));
          } catch (Exception error) {
            String code =
                error instanceof PhoneApi.ApiException
                    ? ((PhoneApi.ApiException) error).code
                    : "offline";
            String used = session;
            main.post(() -> complete(used, null, code));
          }
        });
  }

  private void complete(String session, List<ReminderState.Item> items, String error) {
    reading = false;
    if (stopped) return;
    if (!current()) {
      stopSelf();
      return;
    }
    if ("phone_not_authorized".equals(error) || "wrong_computer".equals(error)) {
      disable(this, prefs);
      notifications.notify(
          SAMPLE,
          alert(this, SAMPLE, null)
              .setContentTitle(t(this, "待办提醒已暂停", "Reminders paused"))
              .setContentText(
                  t(this, "请打开远程vibe 检查电脑配对。", "Open RemoteVibe to check your pairing."))
              .build());
      return;
    }
    if ("session_expired".equals(error) || "bad_cookie".equals(error)) {
      resetSocket();
      cookie = null;
    } else cookie = session;
    if (error != null) {
      connection(t(this, "连接中断，正在重试…", "Connection interrupted. Retrying…"));
      schedule(networkChanged ? 200 : ReminderState.retrySeconds(++failures) * 1000L);
      return;
    }
    failures = 0;
    // A pending/resolved event or a network change raced this GET. Never ring
    // for the old snapshot while a newer one is already queued.
    if (again) {
      schedule(120);
      return;
    }
    display(items);
    listen();
    connection(
        live
            ? t(this, "已连接 · 等待提问和审批", "Connected · Listening for questions and approvals")
            : t(this, "正在定时检查待办", "Checking the inbox periodically"));
    // Reconcile missed events and fall back to HTTPS if a relay blocks upgrades.
    long delay = live ? 90000 : 15000;
    if (socket == null)
      delay = Math.min(delay, Math.max(1000, retrySocketAt - SystemClock.elapsedRealtime()));
    schedule(delay);
  }

  private void display(List<ReminderState.Item> items) {
    boolean showing = false;
    for (android.service.notification.StatusBarNotification n :
        notifications.getActiveNotifications()) if (n.getId() == INBOX) showing = true;
    Set<String> previous = prefs.getStringSet("notified", Collections.emptySet());
    ReminderState s = new ReminderState(previous, items, inChat, showing);
    switch (s.change) {
      case CLEAR:
        notifications.cancel(INBOX);
        tapId = null;
        tapToken = "";
        break;
      case ALERT:
      case QUIET:
        if (s.change == ReminderState.Change.QUIET
            && previous.equals(s.delivered)
            && tapToken.equals(s.target)
            && tapId != null) break;
        tapToken = s.target;
        tapId = java.util.UUID.randomUUID().toString();
        String title =
            s.questions == 0
                ? t(this, "Codex 等你确认", "Codex needs approval")
                : s.approvals == 0
                    ? t(this, "Codex 等你回答", "Codex has a question")
                    : t(this, "Codex 有新的待办", "Codex needs your input");
        String detail =
            t(
                this,
                s.questions + " 个提问 · " + s.approvals + " 项审批，点此处理",
                "Questions " + s.questions + " · Approvals " + s.approvals + " · Tap to review");
        notifications.notify(
            INBOX,
            alert(this, INBOX, tapId)
                .setOnlyAlertOnce(s.change == ReminderState.Change.QUIET)
                .setContentTitle(title)
                .setContentText(detail)
                .build());
        break;
      default:
        break;
    }
    if (!s.delivered.equals(previous)) prefs.edit().putStringSet("notified", s.delivered).apply();
  }

  private void shutdown() {
    if (stopped) return;
    stopped = true;
    if (running == this) running = null;
    main.removeCallbacksAndMessages(null);
    if (connectivity != null) {
      try {
        connectivity.unregisterNetworkCallback(changes);
      } catch (RuntimeException ignored) {
      }
    }
    resetSocket();
    worker.shutdownNow();
    stopForeground(STOP_FOREGROUND_REMOVE);
  }

  @Override
  public void onDestroy() {
    shutdown();
    super.onDestroy();
  }
}
