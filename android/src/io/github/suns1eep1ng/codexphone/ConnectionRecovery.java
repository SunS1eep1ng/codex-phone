package io.github.suns1eep1ng.codexphone;

/** UI-thread policy. Only session restoration is retried, never pairing or sending a message. */
final class ConnectionRecovery {
  static final int STOPPED = -1, WAIT_FOR_NETWORK = 0;
  private static final int[] DELAYS = {1, 2, 4, 8, 15, 15, 15, 15};
  private int attempts;
  private int delay = STOPPED;
  private long nextRenewal, refreshAfter;
  private int renewalFailures;

  void reset() {
    attempts = 0;
    delay = STOPPED;
  }

  int waitForRetry(boolean retryable, boolean offline) {
    if (!retryable || attempts >= DELAYS.length) return delay = STOPPED;
    return delay = offline ? WAIT_FOR_NETWORK : DELAYS[attempts];
  }

  boolean waiting() {
    return delay != STOPPED;
  }

  void connecting() {
    // Losing connectivity or backgrounding while a timer is pending costs no attempt.
    if (delay > 0) attempts++;
    delay = STOPPED;
  }

  static boolean retryable(String code) {
    return "desktop_unreachable".equals(code)
        || "desktop_not_ready".equals(code)
        || "desktop_not_registered".equals(code);
  }

  void authorized(long now) {
    // Multiple outstanding subresources can report 401 after a new cookie has been installed.
    nextRenewal = now + 5000;
    renewalFailures = 0;
    // Normal foreground transitions only probe the page. Server sessions last up to 28 days.
    refreshAfter = now + 6 * 60 * 60 * 1000L;
  }

  void renewalFailed(long now) {
    nextRenewal = now + Math.min(60000L, 5000L << Math.min(4, renewalFailures++));
  }

  boolean canRenew(long now) {
    return now >= nextRenewal;
  }

  boolean renewOnResume(long now) {
    return now >= refreshAfter && canRenew(now);
  }
}
