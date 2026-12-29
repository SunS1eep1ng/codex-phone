package io.github.suns1eep1ng.codexphone;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.Settings;
import android.widget.Toast;

/** Opt-in is per pairing. Never start a new background service from a receiver. */
final class ReminderSettings {
  static final int REQUEST = 423;
  private final Activity app;
  private final SharedPreferences prefs;
  private String requestedFor;
  private boolean waitingSettings;

  ReminderSettings(Activity app, SharedPreferences prefs) {
    this.app = app;
    this.prefs = prefs;
  }

  private String t(String zh, String en) {
    return "zh".equals(app.getResources().getConfiguration().getLocales().get(0).getLanguage())
        ? zh
        : en;
  }

  private String phone() {
    return prefs.getString("phone", "");
  }

  private void feedback(String text) {
    Toast.makeText(app, text, Toast.LENGTH_LONG).show();
  }

  void resume() {
    if (waitingSettings) {
      waitingSettings = false;
      permissionResult();
    } else if (ReminderService.enabled(prefs) && ReminderService.allowed(app)) {
      start();
    }
  }

  private void start() {
    if (ReminderService.active()) return;
    try {
      app.startForegroundService(new Intent(app, ReminderService.class));
    } catch (RuntimeException unavailable) {
      ReminderService.disable(app, prefs);
      feedback(t("后台提醒启动失败，请检查后台运行权限。", "Could not start reminders. Check background access."));
    }
  }

  void offer() {
    if (phone().isEmpty() || phone().equals(prefs.getString("offeredTo", ""))) return;
    prefs.edit().putString("offeredTo", phone()).apply();
    show();
  }

  private void settings() {
    Intent intent =
        new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, app.getPackageName());
    try {
      app.startActivity(intent);
      waitingSettings = requestedFor != null;
    } catch (RuntimeException unavailable) {
      feedback(t("请在系统设置中打开远程vibe 的通知。", "Allow RemoteVibe notifications in system settings."));
    }
  }

  private void enable() {
    requestedFor = phone();
    ReminderService.channels(app);
    if (Build.VERSION.SDK_INT >= 33
        && app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) {
      app.requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, REQUEST);
    } else if (!ReminderService.allowed(app)) settings();
    else permissionResult();
  }

  void permissionResult() {
    String requested = requestedFor;
    requestedFor = null;
    if (!phone().equals(requested) || !prefs.contains("credential")) return;
    if (!ReminderService.allowed(app)) {
      new AlertDialog.Builder(app)
          .setMessage(
              t(
                  "请允许远程vibe 发送通知，并开启「提问和审批」类别。",
                  "Allow RemoteVibe notifications and enable the Questions and approvals channel."))
          .setPositiveButton(
              t("系统设置", "Settings"),
              (dialog, which) -> {
                requestedFor = requested;
                settings();
              })
          .setNegativeButton(t("取消", "Cancel"), null)
          .show();
      return;
    }
    prefs.edit().putString("remindersFor", requested).apply();
    start();
  }

  String label() {
    if (!ReminderService.enabled(prefs)) return t("待办通知 · 开启", "Enable reminders");
    if (!ReminderService.allowed(app)) return t("待办通知 · 系统已拦截", "Reminders · Blocked");
    return ReminderService.active()
        ? t("待办通知 · 已开启", "Reminders · On")
        : t("待办通知 · 未连接", "Reminders · Not connected");
  }

  void show() {
    final boolean active = ReminderService.enabled(prefs);
    final boolean allowed = ReminderService.allowed(app);
    String copy =
        t(
            "Codex 有问题要问你，或需要确认命令、文件修改和权限时，锁屏和切到其他应用后也能收到提醒。通知只显示数量，点开后再处理。\n\n"
                + "开启后通知栏会显示连接状态。华为手机请在应用启动管理中允许远程vibe 后台活动。",
            "Get a notification for questions, commands, file edits and permissions while away from"
                + " the app. Tap to review. Notifications show counts only.\n\n"
                + "An ongoing notification shows connection status. On Huawei, allow RemoteVibe to"
                + " run in the background.");
    AlertDialog.Builder dialog =
        new AlertDialog.Builder(app)
            .setMessage(copy)
            .setTitle(active ? t("待办通知", "Reminders") : t("开启待办通知？", "Enable reminders?"));
    if (active) {
      dialog
          .setNegativeButton(t("关闭提醒", "Turn off"), (d, w) -> ReminderService.disable(app, prefs))
          .setPositiveButton(t("完成", "Done"), null);
      if (allowed && ReminderService.active())
        dialog.setNeutralButton(t("测试通知", "Test alert"), (d, w) -> ReminderService.sample(app));
      else if (allowed) dialog.setNeutralButton(t("重试", "Retry"), (d, w) -> start());
      else dialog.setNeutralButton(t("允许通知", "Allow"), (d, w) -> enable());
    } else {
      dialog
          .setNegativeButton(t("暂不开启", "Not now"), null)
          .setPositiveButton(t("开启提醒", "Enable"), (d, w) -> enable());
    }
    dialog.show();
  }
}
