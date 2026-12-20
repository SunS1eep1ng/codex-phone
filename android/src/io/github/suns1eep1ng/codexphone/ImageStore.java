package io.github.suns1eep1ng.codexphone;

import java.io.*;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.Semaphore;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** One authenticated pairing. Nothing here is exported to JavaScript or the gallery app. */
final class ImageStore {
  static final long LIMIT = 512L * 1024 * 1024;
  static final int MAX_IMAGE = 16 * 1024 * 1024;
  private static final String UUID_PATTERN = "[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}";
  private static final Pattern GENERATED =
      Pattern.compile(
          "(?:[a-zA-Z]:)?/.*/generated_images/"
              + UUID_PATTERN
              + "/exec-"
              + UUID_PATTERN
              + "\\.png");
  private static final Object FILES = new Object();
  private final Object[] stripes = new Object[32];
  private final Semaphore transfers = new Semaphore(2, true);
  private final File directory;
  private final String scope;
  private final SecretKey key;
  private final long limit;
  private volatile boolean closed;
  private volatile long revision;

  ImageStore(
      File directory, String origin, String device, String phone, SecretKey key, long limit) {
    this.directory = directory;
    scope = origin + "\n" + device + "\n" + phone + "\n";
    this.key = key;
    this.limit = limit;
    Arrays.setAll(stripes, i -> new Object());
  }

  static final class Picture {
    final String url, type, identity;

    Picture(String url, String type, String identity) {
      this.url = url;
      this.type = type;
      this.identity = identity;
    }
  }

  // Match only media used by the native conversation UI. Other requests,
  // including navigation, arbitrary URLs and API calls, stay in WebView.
  static Picture parse(String origin, String device, String url) {
    if (url == null || url.length() > 8192 || !url.startsWith(origin + "/codex-local-image?"))
      return null;
    try {
      URI uri = new URI(url);
      if (!"https".equals(uri.getScheme())
          || !PairLink.sameOrigin(origin, url)
          || !"/codex-local-image".equals(uri.getRawPath())
          || uri.getRawFragment() != null) return null;
      Map<String, String> q = new HashMap<>();
      for (String param : uri.getRawQuery().split("&", -1)) {
        int i = param.indexOf('=');
        if (i <= 0
            || q.put(param.substring(0, i), URLDecoder.decode(param.substring(i + 1), "UTF-8"))
                != null) return null;
      }
      String path = q.get("path");
      if (path == null || path.contains("\0") || path.contains("\n") || path.contains("\r"))
        return null;
      String normalized = path.replace('\\', '/');
      if (normalized.contains("/../") || normalized.contains("/./")) return null;
      if ("server".equals(q.get("source"))
          && q.size() == 2
          && GENERATED.matcher(normalized).matches())
        return new Picture(url, "image/png", "generated\n" + normalized);
      String thread = q.get("threadId");
      if (!"desktop".equals(q.get("source"))
          || thread == null
          || !thread.matches("[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
          || !device.equals(q.get("deviceId"))
          || q.size() != 4) return null;
      String lower = normalized.toLowerCase(Locale.ROOT);
      String mime =
          lower.endsWith(".png")
              ? "image/png"
              : lower.endsWith(".jpg") || lower.endsWith(".jpeg")
                  ? "image/jpeg"
                  : lower.endsWith(".webp")
                      ? "image/webp"
                      : lower.endsWith(".gif") ? "image/gif" : null;
      return mime == null
          ? null
          : new Picture(url, mime, "reference\n" + thread + "\n" + normalized);
    } catch (Exception invalid) {
      return null;
    }
  }

  interface Fetch {
    byte[] download(Picture picture) throws IOException;
  }

  private static String digest(String value) throws IOException {
    try {
      byte[] bytes =
          MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
      StringBuilder result = new StringBuilder();
      for (byte b : bytes) result.append(Integer.toHexString((b & 255) | 256).substring(1));
      return result.toString();
    } catch (Exception e) {
      throw new IOException(e);
    }
  }

  static boolean valid(byte[] b, String mime) {
    if (b == null || b.length < 12 || b.length > MAX_IMAGE) return false;
    if (mime.equals("image/png"))
      return (b[0] & 255) == 137
          && b[1] == 'P'
          && b[2] == 'N'
          && b[3] == 'G'
          && b[4] == 13
          && b[5] == 10
          && b[6] == 26
          && b[7] == 10
          && b.length >= 20
          && b[b.length - 8] == 'I'
          && b[b.length - 7] == 'E'
          && b[b.length - 6] == 'N'
          && b[b.length - 5] == 'D';
    if (mime.equals("image/jpeg")) {
      if ((b[0] & 255) != 255 || (b[1] & 255) != 216 || (b[2] & 255) != 255) return false;
      // Some camera and clipboard apps append a short trailer after JPEG EOI.
      for (int i = b.length - 2; i >= Math.max(3, b.length - 4096); i--)
        if ((b[i] & 255) == 255 && (b[i + 1] & 255) == 217) return true;
      return false;
    }
    if (mime.equals("image/gif"))
      return b[0] == 'G' && b[1] == 'I' && b[2] == 'F' && b[3] == '8' && b[b.length - 1] == 59;
    return mime.equals("image/webp")
        && b[0] == 'R'
        && b[1] == 'I'
        && b[2] == 'F'
        && b[3] == 'F'
        && b[8] == 'W'
        && b[9] == 'E'
        && b[10] == 'B'
        && b[11] == 'P'
        && java.nio.ByteBuffer.wrap(b).order(java.nio.ByteOrder.LITTLE_ENDIAN).getInt(4)
            == b.length - 8;
  }

  byte[] load(Picture pic, Fetch fetch) throws IOException {
    long version = revision;
    String name = digest(scope + pic.identity);
    File file = new File(directory, name + ".bin");
    synchronized (stripes[name.hashCode() & 31]) {
      // Bound the peak memory of simultaneous decryptions as well as downloads.
      try {
        transfers.acquire();
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        throw new IOException(e);
      }
      try {
        check(version);
        if (file.isFile()) {
          try {
            if (file.length() > MAX_IMAGE + 28) throw new IOException();
            byte[] packed = Files.readAllBytes(file.toPath());
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, packed, 0, 12));
            cipher.updateAAD(name.getBytes(StandardCharsets.US_ASCII));
            byte[] plain = cipher.doFinal(packed, 12, packed.length - 12);
            if (!valid(plain, pic.type)) throw new IOException();
            file.setLastModified(System.currentTimeMillis());
            check(version);
            return plain;
          } catch (Exception invalid) {
            check(version);
            file.delete();
          }
        }
        check(version);
        byte[] bytes = fetch.download(pic);
        if (!valid(bytes, pic.type)) throw new IOException("Invalid image");
        check(version);
        if (key != null && bytes.length + 28 <= limit) {
          try {
            write(file, name, bytes, version);
          } catch (Exception ignored) {
            /* A full disk must not prevent viewing. */
          }
        }
        check(version);
        return bytes;
      } finally {
        transfers.release();
      }
    }
  }

  private void check(long version) throws IOException {
    if (closed || version != revision) throw new IOException("Image session ended");
  }

  private void write(File target, String name, byte[] bytes, long version) throws Exception {
    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(Cipher.ENCRYPT_MODE, key);
    cipher.updateAAD(name.getBytes(StandardCharsets.US_ASCII));
    byte[] iv = cipher.getIV();
    if (iv.length != 12) return;
    byte[] sealed = cipher.doFinal(bytes);
    synchronized (FILES) {
      check(version);
      if (!directory.isDirectory() && !directory.mkdirs()) return;
      File stage = new File(directory, name + ".part");
      try {
        try (OutputStream out = new FileOutputStream(stage)) {
          out.write(iv);
          out.write(sealed);
        }
        Files.move(
            stage.toPath(),
            target.toPath(),
            StandardCopyOption.REPLACE_EXISTING,
            StandardCopyOption.ATOMIC_MOVE);
        File[] files = entries(directory);
        long size = 0;
        for (File f : files) size += f.length();
        if (size > limit) {
          Arrays.sort(files, Comparator.comparingLong(File::lastModified));
          for (File f : files) {
            if (size <= limit) break;
            long n = f.length();
            if (f.delete()) size -= n;
          }
        }
      } finally {
        stage.delete();
      }
    }
  }

  private static File[] entries(File directory) {
    File[] files = directory.listFiles((folder, n) -> n.matches("[0-9a-f]{64}\\.(bin|part)"));
    return files != null ? files : new File[0];
  }

  void close() {
    closed = true;
  }

  void clear() {
    revision++;
    clearFiles(directory);
  }

  static void clearFiles(File directory) {
    synchronized (FILES) {
      for (File f : entries(directory)) f.delete();
    }
  }
}
