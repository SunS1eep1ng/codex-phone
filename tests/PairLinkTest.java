package io.github.suns1eep1ng.codexphone;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import java.awt.image.BufferedImage;
import java.io.File;
import javax.imageio.ImageIO;

/** Host JVM only. No Android services, camera, credentials or network. */
public final class PairLinkTest {
  private static void check(boolean ok) {
    if (!ok) throw new AssertionError("Pairing test failed");
  }

  private static void verify(String value, String origin, String device) throws Exception {
    PairLink link = PairLink.parse(value);
    check(link.gateway.equals(origin));
    check(link.device.equals(device));
    check(link.code.equals("01234567"));
  }

  public static void main(String[] args) throws Exception {
    String origin = "https://gateway.test:8443";
    String input = origin + "/pair#01234567.studio-pc";
    verify(input, origin, "studio-pc");
    for (String scheme :
        new String[] {"codexphone", "codexphone-public", "codexphone-public-dev"}) {
      verify(
          scheme
              + "://pair?device=studio-pc&code=01234567&gateway=https%3A%2F%2Fgateway.test%3A8443",
          origin,
          "studio-pc");
    }
    check(PairLink.sameOrigin(origin, origin + "/#/device/studio-pc/thread/example"));
    String route = origin + "/#/device/studio-pc/thread/abc";
    check(route.equals(PairLink.conversation(origin, "studio-pc", route + "?tab=files")));
    check(route.equals(PairLink.conversation(origin, "studio-pc", origin + "/#/thread/abc")));
    check(PairLink.conversation(origin, "other-pc", route).isEmpty());
    check(PairLink.conversation(origin, "studio-pc", origin + "/#/device/studio-pc").isEmpty());
    check(PairLink.conversation(origin, "studio-pc", origin + "/pair#01234567.studio-pc").isEmpty());
    check(!PairLink.sameOrigin(origin, "https://gateway.test"));
    check(!PairLink.sameOrigin(origin, "https://gateway.test:8443@other.test/"));
    check(!PairLink.sameOrigin(origin, "http://gateway.test:8443/"));
    for (String bad :
        new String[] {
          "https:/pair#01234567.studio-pc",
          "https://host.test/phone-api/app.apk",
          "https://x@host.test/pair#01234567.pc",
          "https://host.test/pair?code=x#01234567.pc",
          "https://host.test/pair#1234567.pc",
          "https://host.test/pair#12345678.",
          "http://host.test/pair#01234567.pc",
          "https://host.test:70000/pair#01234567.pc",
          "https://host.test/pair#01234567.pc/other",
          "codexphone://pair?device=pc&code=01234567&gateway=http://host.test",
          "codexphone://pair?device=pc&code=01234567&gateway=https://host.test/path",
          "codexphone://pair?device=pc&code=01234567&gateway=https://host.test&code=12345678"
        }) {
      try {
        PairLink.parse(bad);
        throw new AssertionError("Invalid link accepted");
      } catch (Exception expected) {
      }
    }
    BitMatrix qr = new QRCodeWriter().encode(input, BarcodeFormat.QR_CODE, 320, 320);
    byte[] frame = new byte[320 * 320];
    for (int y = 0; y < 320; y++)
      for (int x = 0; x < 320; x++) frame[x * 320 + y] = qr.get(x, y) ? 0 : (byte) 255;
    check(input.equals(QrDecoder.decode(frame, 320, 320)));
    check(QrDecoder.decode(new byte[0], 320, 320) == null);
    if (args.length >= 1) {
      // Optional rendered desktop test fixture with synthetic data.
      BufferedImage image = ImageIO.read(new File(args[0]));
      int w = image.getWidth(), h = image.getHeight();
      byte[] pixels = new byte[w * h];
      for (int y = 0; y < h; y++)
        for (int x = 0; x < w; x++) pixels[y * w + x] = (byte) image.getRGB(x, y);
      if (args.length == 2 && args[1].equals("panel")) {
        verify(QrDecoder.decode(pixels, w, h), "https://studio.example.test", "synthetic-pc");
      } else {
        verify(
            QrDecoder.decode(pixels, w, h),
            "https://companion.example.test",
            "b4612e8f-8ce5-43c5-9059-9e14d5564421");
      }
      System.out.println("Rendered QR passed");
    }
    System.out.println(
        "Pairing parser, legacy links, origin checks and camera frame decoder passed");
  }
}
