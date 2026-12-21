package io.github.suns1eep1ng.codexphone;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** Stateless gateway client. Never follow a redirect carrying a code or credential. */
final class PhoneApi {
  private PhoneApi() {}

  static final class ApiException extends Exception {
    final String code;

    ApiException(String c) {
      super(c);
      code = c;
    }
  }

  static final class ApiResult {
    final JSONObject body;
    final String cookie;

    ApiResult(JSONObject b, String c) {
      body = b;
      cookie = c;
    }
  }

  static final class SavedConnection {
    final String gateway, device, phone, credential;

    SavedConnection(String g, String d, String p, String c) {
      gateway = g;
      device = d;
      phone = p;
      credential = c;
    }
  }

  static JSONObject info(String gateway, String expected) throws Exception {
    JSONObject info = api(gateway, "/phone-api/info", null).body;
    String id = info.getString("deviceId");
    if (!id.matches("[A-Za-z0-9._:-]{1,128}") || (expected != null && !expected.equals(id)))
      throw new ApiException("wrong_computer");
    return info;
  }

  static ApiResult pair(String gateway, String id, String code, String name) throws Exception {
    JSONObject data = new JSONObject().put("deviceId", id).put("code", code).put("name", name);
    ApiResult result = api(gateway, "/phone-api/pair", data);
    verifyDevice(id, result);
    return result;
  }

  static ApiResult session(SavedConnection connection) throws Exception {
    ApiResult result = api(connection.gateway, "/phone-api/session", credentials(connection));
    verifyDevice(connection.device, result);
    return result;
  }

  static void unpair(SavedConnection connection) throws Exception {
    api(connection.gateway, "/phone-api/unpair", credentials(connection));
  }

  private static ApiResult api(String gateway, String route, JSONObject body) throws Exception {
    HttpURLConnection connection =
        (HttpURLConnection) new URL(PairLink.origin(gateway) + route).openConnection();
    connection.setConnectTimeout(12000);
    connection.setReadTimeout(20000);
    connection.setInstanceFollowRedirects(false);
    connection.setUseCaches(false);
    connection.setRequestProperty("Accept", "application/json");
    try {
      if (body != null) {
        connection.setRequestMethod("POST");
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "application/json");
        byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
        connection.setFixedLengthStreamingMode(bytes.length);
        try (java.io.OutputStream output = connection.getOutputStream()) {
          output.write(bytes);
        }
      }
      int status = connection.getResponseCode();
      if (status < 0) throw new java.io.IOException("Invalid HTTP status");
      if (status == 429) throw new ApiException("relay_busy");
      if (status == 408) throw new java.net.SocketTimeoutException();
      InputStream input = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
      ByteArrayOutputStream data = new ByteArrayOutputStream();
      if (input != null)
        try (InputStream stream = input) {
          byte[] bytes = new byte[4096];
          int n;
          while ((n = stream.read(bytes)) >= 0) {
            data.write(bytes, 0, n);
            if (data.size() > 65536) throw new ApiException("invalid_gateway");
          }
        }
      JSONObject result;
      try {
        result = new JSONObject(data.toString("UTF-8"));
      } catch (Exception e) {
        throw new ApiException(status >= 500 ? "desktop_unreachable" : "invalid_gateway");
      }
      if (status < 200 || status >= 300) {
        String error = result.optString("error");
        if (status >= 500
            && !ConnectionRecovery.retryable(error)
            && !"gateway_not_configured".equals(error)) error = "desktop_unreachable";
        throw new ApiException(error.isEmpty() ? "invalid_gateway" : error);
      }
      return new ApiResult(result, connection.getHeaderField("Set-Cookie"));
    } finally {
      connection.disconnect();
    }
  }

  private static void verifyDevice(String device, ApiResult result) throws Exception {
    if (!device.equals(result.body.getString("deviceId"))) throw new ApiException("wrong_computer");
  }

  private static JSONObject credentials(SavedConnection connection) throws Exception {
    return new JSONObject()
        .put("deviceId", connection.device)
        .put("phoneId", connection.phone)
        .put("credential", decrypt(connection.credential));
  }

  private static SecretKey key() throws Exception {
    KeyStore store = KeyStore.getInstance("AndroidKeyStore");
    store.load(null);
    String alias = "codex-phone-credential";
    if (!store.containsAlias(alias)) {
      KeyGenerator generator =
          KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
      generator.init(
          new KeyGenParameterSpec.Builder(
                  alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
              .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
              .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
              .build());
      generator.generateKey();
    }
    return (SecretKey) store.getKey(alias, null);
  }

  static String encrypt(String value) throws Exception {
    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(Cipher.ENCRYPT_MODE, key());
    return Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)
        + ":"
        + Base64.encodeToString(
            cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
  }

  static String decrypt(String value) throws Exception {
    String[] data = value.split(":", 2);
    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(
        Cipher.DECRYPT_MODE,
        key(),
        new GCMParameterSpec(128, Base64.decode(data[0], Base64.NO_WRAP)));
    return new String(
        cipher.doFinal(Base64.decode(data[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
  }
}
