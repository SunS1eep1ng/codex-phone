package io.github.suns1eep1ng.codexphone;

import android.content.SharedPreferences;
import android.util.Base64;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;

/** Binary media only. The page never receives the key or the session cookie. */
final class ImageSession {
  private final ImageStore store;
  private final String origin, device;
  private volatile String cookie;
  private final Runnable unauthorized;

  static SecretKey openKey(SharedPreferences prefs) {
    try {
      String wrapped = prefs.getString("image-key", null);
      if (wrapped != null)
        return new SecretKeySpec(Base64.decode(PhoneApi.decrypt(wrapped), Base64.NO_WRAP), "AES");
      KeyGenerator generator = KeyGenerator.getInstance("AES");
      generator.init(256);
      SecretKey key = generator.generateKey();
      String value = PhoneApi.encrypt(Base64.encodeToString(key.getEncoded(), Base64.NO_WRAP));
      prefs.edit().putString("image-key", value).apply();
      return key;
    } catch (Exception unavailable) {
      prefs.edit().remove("image-key").apply();
      return null;
    }
  }

  ImageSession(
      File dir,
      PhoneApi.SavedConnection connection,
      SecretKey key,
      String session,
      Runnable unauthorized) {
    origin = connection.gateway;
    device = connection.device;
    this.unauthorized = unauthorized;
    store = new ImageStore(dir, origin, device, connection.phone, key, ImageStore.LIMIT);
    renew(session);
  }

  void renew(String value) {
    cookie = value;
  }

  void close() {
    cookie = null;
    store.close();
  }

  void clear() {
    store.clear();
  }

  WebResourceResponse intercept(WebResourceRequest request) {
    if (request.isForMainFrame() || !"GET".equals(request.getMethod()) || cookie == null)
      return null;
    ImageStore.Picture picture = ImageStore.parse(origin, device, request.getUrl().toString());
    if (picture == null) return null;
    for (Map.Entry<String, String> header : request.getRequestHeaders().entrySet()) {
      String k = header.getKey(), v = header.getValue();
      if (k.equalsIgnoreCase("Range")) return null;
      if ((k.equalsIgnoreCase("Origin") || k.equalsIgnoreCase("Referer"))
          && !PairLink.sameOrigin(origin, v)) return null;
      if (k.equalsIgnoreCase("Sec-Fetch-Site") && !"same-origin".equals(v)) return null;
    }
    Map<String, String> headers = new HashMap<>();
    headers.put("Cache-Control", "private, no-store");
    headers.put("X-Content-Type-Options", "nosniff");
    headers.put("Cross-Origin-Resource-Policy", "same-origin");
    // WebView calls shouldInterceptRequest on a shared IO thread. Delay disk
    // and network work until its stream reader actually consumes the body.
    InputStream body =
        new InputStream() {
          private ByteArrayInputStream data;
          private boolean stopped;

          private ByteArrayInputStream input() throws IOException {
            if (stopped || cookie == null) throw new IOException("Closed");
            if (data == null)
              data = new ByteArrayInputStream(store.load(picture, ImageSession.this::download));
            return data;
          }

          @Override
          public int read() throws IOException {
            return input().read();
          }

          @Override
          public int read(byte[] buffer, int offset, int length) throws IOException {
            return input().read(buffer, offset, length);
          }

          @Override
          public int available() {
            return data == null ? 0 : data.available();
          }

          @Override
          public void close() {
            stopped = true;
            data = null;
          }
        };
    return new WebResourceResponse(picture.type, null, 200, "OK", headers, body);
  }

  private byte[] download(ImageStore.Picture picture) throws IOException {
    final String session = cookie;
    if (session == null || !session.startsWith("bridge_phone_session="))
      throw new IOException("No session");
    HttpURLConnection conn = (HttpURLConnection) new URL(picture.url).openConnection();
    conn.setConnectTimeout(12000);
    conn.setReadTimeout(25000);
    conn.setInstanceFollowRedirects(false);
    conn.setUseCaches(false);
    conn.setRequestProperty("Cookie", session);
    conn.setRequestProperty("Accept", picture.type);
    try {
      int status = conn.getResponseCode();
      if (status == 401 && session.equals(cookie)) unauthorized.run();
      long n = conn.getContentLengthLong();
      String type = conn.getContentType();
      if (status != 200
          || n > ImageStore.MAX_IMAGE
          || type == null
          || !type.split(";", 2)[0].trim().equalsIgnoreCase(picture.type))
        throw new IOException("Unexpected image response");
      try (InputStream in = conn.getInputStream()) {
        if (n > 0) {
          byte[] data = new byte[(int) n];
          new DataInputStream(in).readFully(data);
          return data;
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] part = new byte[32768];
        int got;
        while ((got = in.read(part)) != -1) {
          if (cookie == null || out.size() + got > ImageStore.MAX_IMAGE)
            throw new IOException("Image unavailable");
          out.write(part, 0, got);
        }
        return out.toByteArray();
      }
    } finally {
      conn.disconnect();
    }
  }
}
