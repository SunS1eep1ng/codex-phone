package io.github.suns1eep1ng.codexphone;

import android.util.JsonReader;
import android.util.JsonToken;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Reads the same authenticated snapshot as the inbox without retaining prompts or command text. */
final class ReminderInbox {
  private static final int MAX_BYTES = 4 * 1024 * 1024;
  private static final int MAX_ITEMS = 1024;

  private ReminderInbox() {}

  static List<ReminderState.Item> fetch(PhoneApi.SavedConnection connection, String cookie)
      throws Exception {
    String device = connection.device;
    if (device == null || !device.matches("[A-Za-z0-9._:-]{1,128}"))
      throw new PhoneApi.ApiException("wrong_computer");
    if (cookie == null || !cookie.matches("bridge_phone_session=[A-Za-z0-9_-]{1,256}"))
      throw new PhoneApi.ApiException("session_expired");
    URL url = new URL(PairLink.origin(connection.gateway) + "/phone-api/inbox?deviceId=" + device);
    HttpURLConnection request = (HttpURLConnection) url.openConnection();
    request.setConnectTimeout(12000);
    request.setReadTimeout(20000);
    request.setInstanceFollowRedirects(false);
    request.setUseCaches(false);
    request.setRequestProperty("Accept", "application/json");
    request.setRequestProperty("Cookie", cookie);
    try {
      int status = request.getResponseCode();
      if (status == 401) throw new PhoneApi.ApiException("session_expired");
      if (status == 403) throw new PhoneApi.ApiException("inbox_forbidden");
      if (status == 409) throw new PhoneApi.ApiException("wrong_computer");
      if (status == 429) throw new PhoneApi.ApiException("relay_busy");
      if (status == 408 || status >= 500) throw new PhoneApi.ApiException("inbox_unavailable");
      String type = request.getContentType();
      if (status != 200
          || type == null
          || !"application/json".equalsIgnoreCase(type.split(";", 2)[0].trim())
          || request.getContentLengthLong() > MAX_BYTES) throw invalid();
      return read(request.getInputStream(), device);
    } finally {
      request.disconnect();
    }
  }

  // A missing or partial snapshot must never clear previously delivered reminders.
  static List<ReminderState.Item> read(InputStream input, String expected)
      throws PhoneApi.ApiException {
    try (JsonReader reader =
        new JsonReader(
            new InputStreamReader(new Limited(input), StandardCharsets.UTF_8.newDecoder()))) {
      boolean matched = false;
      List<ReminderState.Item> result = null;
      reader.beginObject();
      while (reader.hasNext()) {
        switch (reader.nextName()) {
          case "deviceId":
            if (matched) throw invalid();
            if (!expected.equals(string(reader))) throw new PhoneApi.ApiException("wrong_computer");
            matched = true;
            break;
          case "data":
            if (result != null) throw invalid();
            result = new ArrayList<>();
            reader.beginArray();
            while (reader.hasNext()) {
              if (result.size() >= MAX_ITEMS) throw invalid();
              result.add(item(reader));
            }
            reader.endArray();
            break;
          default:
            reader.skipValue();
        }
      }
      reader.endObject();
      if (!matched || result == null || reader.peek() != JsonToken.END_DOCUMENT) throw invalid();
      return result;
    } catch (IOException | RuntimeException malformed) {
      // Android's parser errors may include the offending snippet. Never propagate those.
      throw invalid();
    }
  }

  private static ReminderState.Item item(JsonReader reader)
      throws IOException, PhoneApi.ApiException {
    String thread = null, method = null, time = null, token = null;
    long id = -1;
    Set<String> fields = new HashSet<>();
    reader.beginObject();
    while (reader.hasNext()) {
      String field = reader.nextName();
      if (field.length() > 128 || fields.size() >= 64 || !fields.add(field)) throw invalid();
      switch (field) {
        case "conversationId":
          thread = string(reader);
          if (!thread.matches("[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")) throw invalid();
          break;
        case "method":
          method = string(reader);
          if (!"item/tool/requestUserInput".equals(method)
              && !"item/commandExecution/requestApproval".equals(method)
              && !"item/fileChange/requestApproval".equals(method)
              && !"item/permissions/requestApproval".equals(method)) throw invalid();
          break;
        case "receivedAtIso":
          time = string(reader);
          if (time.length() > 30 || !time.endsWith("Z")) throw invalid();
          Instant.parse(time);
          break;
        case "id":
          if (reader.peek() != JsonToken.NUMBER) throw invalid();
          id = Long.parseLong(reader.nextString());
          if (id < 0 || id > 9007199254740991L) throw invalid();
          break;
        case "token":
          token = string(reader);
          if (!token.matches("[a-f0-9]{64}")) throw invalid();
          break;
        default:
          reader.skipValue();
      }
    }
    reader.endObject();
    if (id < 0 || thread == null || method == null || time == null || token == null)
      throw invalid();
    return new ReminderState.Item(thread, method, time, id, token);
  }

  private static String string(JsonReader reader) throws IOException, PhoneApi.ApiException {
    if (reader.peek() != JsonToken.STRING) throw invalid();
    return reader.nextString();
  }

  private static PhoneApi.ApiException invalid() {
    return new PhoneApi.ApiException("invalid_gateway");
  }

  // Enforce the limit on decoded responses, including gzip and chunked transfers.
  private static final class Limited extends FilterInputStream {
    int remaining = MAX_BYTES;

    Limited(InputStream input) {
      super(input);
    }

    @Override
    public int read() throws IOException {
      int b = in.read();
      if (b != -1 && --remaining < 0) throw new IOException();
      return b;
    }

    @Override
    public int read(byte[] buffer, int offset, int length) throws IOException {
      int n = in.read(buffer, offset, Math.min(length, remaining + 1));
      if (n > 0 && (remaining -= n) < 0) throw new IOException();
      return n;
    }
  }
}
