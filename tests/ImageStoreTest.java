package io.github.suns1eep1ng.codexphone;

import java.io.*;
import java.net.URLEncoder;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/** Host JVM tests. No Android state, network, or real pairing. */
public final class ImageStoreTest {
  private static final String ORIGIN = "https://paired.example.test";
  private static final String ID = UUID.randomUUID().toString();
  private static final byte[] PNG =
      Base64.getDecoder()
          .decode(
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");

  private static void check(boolean ok) {
    if (!ok) throw new AssertionError("Image cache check failed");
  }

  private static ImageStore.Picture picture() throws Exception {
    String path =
        "D:\\test folder\\.codex\\generated_images\\" + ID + "\\exec-" + UUID.randomUUID() + ".png";
    return ImageStore.parse(
        ORIGIN,
        "pc",
        ORIGIN + "/codex-local-image?source=server&path=" + URLEncoder.encode(path, "UTF-8"));
  }

  private static void expectFailure(
      ImageStore store, ImageStore.Picture pic, ImageStore.Fetch fetch) throws Exception {
    try {
      store.load(pic, fetch);
      throw new AssertionError("Invalid response accepted");
    } catch (IOException expected) {
    }
  }

  public static void main(String[] args) throws Exception {
    byte[] jpeg = new byte[1024];
    jpeg[0] = jpeg[2] = jpeg[998] = (byte) 255;
    jpeg[1] = (byte) 216;
    jpeg[999] = (byte) 217;
    check(ImageStore.valid(jpeg, "image/jpeg"));
    check(!ImageStore.valid(Arrays.copyOf(jpeg, 998), "image/jpeg"));
    File dir = Files.createTempDirectory("phone-images").toFile();
    ExecutorService pool = Executors.newFixedThreadPool(4);
    try {
      SecretKey key = KeyGenerator.getInstance("AES").generateKey();
      ImageStore.Picture a = picture(), b = picture(), c = picture();
      String ref =
          ORIGIN
              + "/codex-local-image?path=D%3A%5Cfolder%5Cref+1.jpg&source=desktop&threadId="
              + ID
              + "&deviceId=pc";
      check("image/jpeg".equals(ImageStore.parse(ORIGIN, "pc", ref).type));
      for (String url :
          new String[] {
            ref + "&path=x",
            ref.replace("deviceId=pc", "deviceId=other"),
            ref.replace(ORIGIN, ORIGIN + ".bad"),
            ref.replace("https", "http"),
            a.url.replace("generated_images", "other"),
            a.url + "#fragment",
            ORIGIN + "/phone-api/session"
          }) check(ImageStore.parse(ORIGIN, "pc", url) == null);
      long two = 2L * (PNG.length + 28);
      ImageStore first = new ImageStore(dir, ORIGIN, "pc", "one", key, two);
      AtomicInteger count = new AtomicInteger();
      ImageStore.Fetch download =
          pic -> {
            count.incrementAndGet();
            return PNG;
          };
      ImageStore.Fetch offline =
          pic -> {
            throw new AssertionError("Unexpected download");
          };
      List<Future<byte[]>> reads = new ArrayList<>();
      for (int i = 0; i < 5; i++) reads.add(pool.submit(() -> first.load(a, download)));
      for (Future<byte[]> read : reads) check(Arrays.equals(PNG, read.get()));
      check(count.get() == 1 && dir.listFiles().length == 1);
      File file = dir.listFiles()[0];
      byte[] packed = Files.readAllBytes(file.toPath());
      check(
          packed.length == PNG.length + 28
              && !Arrays.equals(PNG, Arrays.copyOfRange(packed, 12, 12 + PNG.length)));
      first.close();
      expectFailure(first, a, offline);
      ImageStore reopened = new ImageStore(dir, ORIGIN, "pc", "one", key, two);
      check(Arrays.equals(PNG, reopened.load(a, offline)));
      packed[20] ^= 1;
      Files.write(file.toPath(), packed);
      check(Arrays.equals(PNG, reopened.load(a, download)) && count.get() == 2);
      expectFailure(
          reopened,
          b,
          pic -> {
            throw new EOFException();
          });
      expectFailure(reopened, b, pic -> Arrays.copyOf(PNG, PNG.length - 8));
      check(dir.listFiles().length == 1);
      reopened.load(b, download);
      check(file.setLastModified(10000L));
      reopened.load(c, download);
      check(!file.exists() && dir.listFiles().length == 2);
      reopened.load(b, offline);
      ImageStore other = new ImageStore(dir, ORIGIN, "pc", "two", key, two);
      other.load(c, download);
      check(count.get() == 5);
      CountDownLatch started = new CountDownLatch(1), resume = new CountDownLatch(1);
      Future<?> pending =
          pool.submit(
              () -> {
                expectFailure(
                    reopened,
                    picture(),
                    pic -> {
                      started.countDown();
                      try {
                        resume.await();
                      } catch (InterruptedException e) {
                        throw new IOException(e);
                      }
                      return PNG;
                    });
                return null;
              });
      check(started.await(5, TimeUnit.SECONDS));
      reopened.clear();
      resume.countDown();
      pending.get();
      check(dir.listFiles().length == 0);
      check(Arrays.equals(PNG, reopened.load(a, download)));
      System.out.println(
          "Image store passed: identity, concurrency, encrypted reopen, corruption, interruption,"
              + " LRU, clear during transfer");
    } finally {
      pool.shutdownNow();
      ImageStore.clearFiles(dir);
      Files.delete(dir.toPath());
    }
  }
}
