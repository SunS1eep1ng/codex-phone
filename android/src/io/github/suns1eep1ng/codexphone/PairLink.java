package io.github.suns1eep1ng.codexphone;

import java.net.URI;
import java.net.URLDecoder;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** One parser for the camera, clipboard and Android intent. No I/O. */
final class PairLink {
  private static final Pattern QUICK = Pattern.compile("([0-9]{8})[.]([A-Za-z0-9._:-]{1,128})");
  final String gateway, device, code;

  private PairLink(String origin, String id, String value) throws Exception {
    gateway = origin(origin);
    if (id == null
        || !id.matches("[A-Za-z0-9._:-]{1,128}")
        || value == null
        || !value.matches("[0-9]{8}")) throw new IllegalArgumentException();
    device = id;
    code = value;
  }

  static String origin(String value) throws Exception {
    URI uri = new URI(value.trim()).parseServerAuthority();
    String path = uri.getRawPath();
    if (!"https".equalsIgnoreCase(uri.getScheme())
        || uri.getHost() == null
        || uri.getRawUserInfo() != null
        || uri.getRawQuery() != null
        || uri.getRawFragment() != null
        || (!"".equals(path) && !"/".equals(path))
        || uri.getRawAuthority().endsWith(":")
        || uri.getPort() == 0
        || uri.getPort() > 65535
        || uri.getRawAuthority().contains("%")) throw new IllegalArgumentException();
    return "https://"
        + uri.getHost().toLowerCase(Locale.ROOT)
        + (uri.getPort() == -1 || uri.getPort() == 443 ? "" : ":" + uri.getPort());
  }

  static PairLink parse(String text) throws Exception {
    if (text == null || text.length() > 2048) throw new IllegalArgumentException();
    URI uri = new URI(text.trim());
    if ("https".equalsIgnoreCase(uri.getScheme())
        && uri.getHost() != null
        && "/pair".equals(uri.getRawPath())
        && uri.getRawQuery() == null
        && uri.getRawFragment() != null) {
      Matcher m = QUICK.matcher(uri.getRawFragment());
      if (m.matches())
        return new PairLink("https://" + uri.getRawAuthority(), m.group(2), m.group(1));
    }
    // The prototype scheme is only parsed in-app, never registered in the manifest.
    if (!("codexphone-public-dev".equals(uri.getScheme())
            || "codexphone".equals(uri.getScheme())
            || "codexphone-public".equals(uri.getScheme()))
        || !"pair".equals(uri.getRawAuthority())
        || !"".equals(uri.getRawPath())
        || uri.getRawFragment() != null
        || uri.getRawQuery() == null) throw new IllegalArgumentException();
    Map<String, String> fields = new HashMap<>();
    for (String item : uri.getRawQuery().split("&")) {
      int i = item.indexOf('=');
      if (i <= 0
          || fields.put(item.substring(0, i), URLDecoder.decode(item.substring(i + 1), "UTF-8"))
              != null) throw new IllegalArgumentException();
    }
    return new PairLink(fields.get("gateway"), fields.get("device"), fields.get("code"));
  }

  // Ignore transient home, settings and loading routes when restoring a thread.
  static String conversation(String gateway, String device, String url) {
    if (!sameOrigin(gateway, url) || !device.matches("[A-Za-z0-9._:-]{1,128}")) return "";
    String home = gateway + "/#/device/" + device + "/thread/";
    String legacy = gateway + "/#/thread/";
    String prefix = url.startsWith(home) ? home : legacy;
    if (!url.startsWith(prefix)) return "";
    String id = url.substring(prefix.length()).split("[?]", 2)[0];
    return id.matches("[A-Za-z0-9][A-Za-z0-9._:-]{0,127}") ? home + id : "";
  }

  static boolean sameOrigin(String origin, String target) {
    try {
      URI uri = new URI(target);
      return "https".equalsIgnoreCase(uri.getScheme())
          && uri.getRawAuthority() != null
          && origin(origin).equals(origin("https://" + uri.getRawAuthority()));
    } catch (Exception invalid) {
      return false;
    }
  }
}
