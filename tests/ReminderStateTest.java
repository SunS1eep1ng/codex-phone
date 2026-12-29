package io.github.suns1eep1ng.codexphone;

import static io.github.suns1eep1ng.codexphone.ReminderState.Change.*;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

public final class ReminderStateTest {
  private static void check(boolean value) {
    if (!value) throw new AssertionError("Unexpected reminder state");
  }

  private static ReminderState.Item row(String thread, long id, String method, String token) {
    return new ReminderState.Item(thread, method, "2026-08-17T08:00:00Z", id, token);
  }

  public static void main(String[] args) {
    String question = "item/tool/requestUserInput";
    ReminderState.Item one = row("child", 1, question, "first");
    ReminderState.Item two = row("main", 1, "item/commandExecution/requestApproval", "second");
    List<ReminderState.Item> single = Collections.singletonList(one);
    ReminderState visible = new ReminderState(Collections.emptySet(), single, true, false);
    check(visible.change == NONE && visible.delivered.isEmpty());
    ReminderState alert = new ReminderState(visible.delivered, single, false, false);
    check(alert.change == ALERT && alert.target.equals("first") && alert.questions == 1);
    check(!one.key.contains("child") && !one.key.contains("first"));
    check(new ReminderState(alert.delivered, single, false, false).change == NONE);
    ReminderState rotate =
        new ReminderState(
            alert.delivered,
            Collections.singletonList(row("child", 1, question, "updated")),
            false,
            true);
    check(rotate.change == QUIET && rotate.target.equals("updated"));
    ReminderState both = new ReminderState(alert.delivered, Arrays.asList(one, two), false, true);
    check(
        both.change == ALERT
            && both.questions == 1
            && both.approvals == 1
            && both.target.isEmpty());
    ReminderState remaining =
        new ReminderState(both.delivered, Collections.singletonList(two), false, true);
    check(remaining.change == QUIET && remaining.target.equals("second"));
    ReminderState draft = new ReminderState(both.delivered, single, true, true);
    check(draft.change == CLEAR && draft.delivered.equals(alert.delivered));
    ReminderState resolved =
        new ReminderState(remaining.delivered, Collections.emptyList(), false, true);
    check(resolved.change == CLEAR && resolved.delivered.isEmpty());
    check(new ReminderState(resolved.delivered, single, false, false).change == ALERT);
    List<ReminderState.Item> many =
        Arrays.asList(
            two,
            two,
            row("main", 2, "item/fileChange/requestApproval", "files"),
            row("main", 3, "item/permissions/requestApproval", "access"));
    ReminderState other = new ReminderState(alert.delivered, many, false, false);
    check(other.approvals == 3 && other.questions == 0 && other.change == ALERT);
    check(
        new ReminderState(
                    alert.delivered,
                    Collections.singletonList(
                        new ReminderState.Item(
                            "child", question, "2026-08-17T09:00:00Z", 1, "reused")),
                    false,
                    true)
                .change
            == ALERT);
    check(ReminderState.retrySeconds(1) == 2 && ReminderState.retrySeconds(100) == 64);
    System.out.println(
        "Reminder states passed: foreground, background, suppression, rotation, coalescing,"
            + " resolution and recovery");
  }
}
