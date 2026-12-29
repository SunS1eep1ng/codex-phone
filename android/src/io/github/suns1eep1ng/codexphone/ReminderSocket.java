package io.github.suns1eep1ng.codexphone;

import java.io.IOException;
import java.net.Socket;
import java.net.URI;
import java.net.URLEncoder;
import java.util.Collections;
import java.util.Timer;
import java.util.TimerTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.SSLParameters;
import org.java_websocket.client.WebSocketClient;
import org.java_websocket.drafts.Draft_6455;
import org.java_websocket.handshake.ServerHandshake;
import org.json.JSONException;
import org.json.JSONObject;

/** Authenticated wakeups only. The inbox snapshot decides what needs a notification. */
final class ReminderSocket extends WebSocketClient {
  private final String device;
  private final Runnable wake, disconnected;
  private final AtomicBoolean ended = new AtomicBoolean();
  private final Timer watchdog = new Timer("Reminder watchdog", true);
  private volatile long lastBeat;

  static ReminderSocket open(
      PhoneApi.SavedConnection connection, String cookie, Runnable onWake, Runnable onClosed)
      throws Exception {
    String origin = PairLink.origin(connection.gateway);
    if (!connection.device.matches("[A-Za-z0-9._:-]{1,128}")
        || cookie == null
        || !cookie.matches("bridge_phone_session=[A-Za-z0-9_-]{1,256}"))
      throw new IllegalArgumentException();
    URI uri =
        new URI(
            "wss"
                + origin.substring(5)
                + "/phone-api/live?deviceId="
                + URLEncoder.encode(connection.device, "UTF-8"));
    ReminderSocket client = new ReminderSocket(uri, connection.device, cookie, onWake, onClosed);
    client.connect();
    return client;
  }

  private ReminderSocket(
      URI uri, String device, String cookie, Runnable onWake, Runnable onClosed) {
    super(
        uri,
        new Draft_6455(Collections.emptyList(), 4096),
        Collections.singletonMap("Cookie", cookie),
        12000);
    this.device = device;
    wake = onWake;
    disconnected = onClosed;
    // live.mjs sends a sync/offline frame immediately, then a heartbeat every 15s.
    // Avoid an extra outbound ping timer. Also bound TLS and HTTP upgrade stalls.
    setConnectionLostTimeout(0);
    watchdog.schedule(
        new TimerTask() {
          @Override
          public void run() {
            long beat = lastBeat;
            if (beat == 0 || System.nanoTime() - beat > TimeUnit.SECONDS.toNanos(45)) finish(true);
          }
        },
        25000,
        15000);
  }

  @Override
  protected void onSetSSLParameters(SSLParameters parameters) {
    // The default WSS socket factory verifies the chain. Require the paired host, too.
    super.onSetSSLParameters(parameters);
    parameters.setEndpointIdentificationAlgorithm("HTTPS");
    if (ended.get()) throw new IllegalStateException();
  }

  @Override
  public void onOpen(ServerHandshake handshake) {
    if (handshake.getHttpStatus() != 101) finish(true);
  }

  @Override
  public void onMessage(String message) {
    if (ended.get()) return;
    try {
      JSONObject frame = new JSONObject(message);
      if (!device.equals(frame.opt("deviceId"))) {
        finish(true);
        return;
      }
      String type = frame.getString("type");
      if ("heartbeat".equals(type) || "sync".equals(type) || "offline".equals(type))
        lastBeat = System.nanoTime();
      if ("sync".equals(type)
          || "pending".equals(type)
          || "resolved".equals(type)
          || "offline".equals(type)) wake.run();
    } catch (JSONException invalid) {
      finish(true);
    }
  }

  @Override
  public void onClose(int code, String reason, boolean remote) {
    finish(true);
  }

  @Override
  public void onError(Exception error) {
    finish(true);
  }

  @Override
  public void close() {
    finish(false);
  }

  private void finish(boolean notify) {
    if (!ended.compareAndSet(false, true)) return;
    if (!notify && isOpen()) super.close();
    // A close frame alone cannot interrupt an unfinished TLS handshake. Close
    // the transport off the UI thread, allowing a normal close frame to flush.
    watchdog.schedule(
        new TimerTask() {
          @Override
          public void run() {
            watchdog.cancel();
            Socket socket = getSocket();
            try {
              if (socket != null) socket.close();
            } catch (IOException ignored) {
            }
          }
        },
        notify ? 0 : 300);
    if (notify) disconnected.run();
  }
}
