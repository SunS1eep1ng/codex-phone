package io.github.suns1eep1ng.codexphone;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

/** Only the luminance plane of a single NV21 preview frame is needed. */
final class QrDecoder {
  static String decode(byte[] frame, int width, int height) {
    if (frame == null || width <= 0 || height <= 0 || frame.length < (long) width * height)
      return null;
    try {
      PlanarYUVLuminanceSource image =
          new PlanarYUVLuminanceSource(frame, width, height, 0, 0, width, height, false);
      return new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(image))).getText();
    } catch (ReaderException | RuntimeException unreadable) {
      return null;
    }
  }
}
