package io.github.suns1eep1ng.codexphone;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Only a successful, authenticated inbox snapshot can replace the delivered set. */
final class ReminderState {
  static final class Item {
    final String key, method, token;

    Item(String threadId, String method, String time, long id, String token) {
      this.method = method;
      this.token = token;
      // Snapshot tokens can rotate without a new question. Persist neither them nor message text.
      try {
        byte[] digest =
            MessageDigest.getInstance("SHA-256")
                .digest(
                    (threadId + "\n" + method + "\n" + time + "\n" + id)
                        .getBytes(StandardCharsets.UTF_8));
        key = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(digest);
      } catch (NoSuchAlgorithmException impossible) {
        throw new AssertionError(impossible);
      }
    }
  }

  enum Change {
    CLEAR,
    QUIET,
    ALERT,
    NONE
  }

  final Set<String> delivered = new HashSet<>();
  final Change change;
  final int questions, approvals;
  final String target;

  ReminderState(Set<String> previous, List<Item> rows, boolean inChat, boolean showing) {
    int count = 0;
    for (Item item : rows) {
      if (delivered.add(item.key) && item.method.equals("item/tool/requestUserInput")) count++;
    }
    questions = count;
    approvals = delivered.size() - count;
    target = rows.size() == 1 ? rows.get(0).token : "";
    if (inChat || delivered.isEmpty()) {
      // Foreground banners already cover visible questions. Unanswered new ones
      // should still ring if the user switches apps before responding.
      delivered.retainAll(previous);
      change = showing ? Change.CLEAR : Change.NONE;
    } else if (!previous.containsAll(delivered)) {
      change = Change.ALERT;
    } else {
      // An explicit swipe is respected. Refresh existing notifications silently
      // after a partial resolution or a new server epoch.
      change = showing ? Change.QUIET : Change.NONE;
    }
  }

  static int retrySeconds(int failures) {
    return 1 << Math.min(6, Math.max(1, failures));
  }
}
