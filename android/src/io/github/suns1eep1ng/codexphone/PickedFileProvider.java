package io.github.suns1eep1ng.codexphone;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import java.io.File;
import java.io.FileNotFoundException;

/**
 * Serves copies of files picked by the user from this app's private cache so the
 * WebView can always read them, regardless of which document provider (including
 * OEM "secure file picker" providers) produced the original URI.
 */
public class PickedFileProvider extends ContentProvider {
  static final String AUTHORITY_SUFFIX = ".picked";

  static String authority(android.content.Context context) {
    return context.getPackageName() + AUTHORITY_SUFFIX;
  }

  static File directory(android.content.Context context) {
    return new File(context.getCacheDir(), "picked");
  }

  private File fileFor(Uri uri) throws FileNotFoundException {
    java.util.List<String> segments = uri.getPathSegments();
    if (segments == null || segments.size() < 2 || !"f".equals(segments.get(0)))
      throw new FileNotFoundException("bad uri");
    String token = segments.get(1);
    if (!token.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"))
      throw new FileNotFoundException("bad token");
    File file = new File(directory(getContext()), token + ".dat");
    if (!file.isFile()) throw new FileNotFoundException("missing copy");
    return file;
  }

  private static String displayName(Uri uri) {
    java.util.List<String> segments = uri.getPathSegments();
    if (segments != null && segments.size() >= 3) {
      String name = segments.get(2);
      if (name != null && !name.isEmpty()) return name;
    }
    return "file";
  }

  @Override
  public boolean onCreate() {
    return true;
  }

  @Override
  public Cursor query(
      Uri uri,
      String[] projection,
      String selection,
      String[] selectionArgs,
      String sortOrder) {
    try {
      File file = fileFor(uri);
      String[] columns =
          projection != null
              ? projection
              : new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
      MatrixCursor cursor = new MatrixCursor(columns, 1);
      Object[] row = new Object[columns.length];
      for (int i = 0; i < columns.length; i++) {
        if (OpenableColumns.DISPLAY_NAME.equals(columns[i])) row[i] = displayName(uri);
        else if (OpenableColumns.SIZE.equals(columns[i])) row[i] = file.length();
      }
      cursor.addRow(row);
      return cursor;
    } catch (FileNotFoundException missing) {
      return null;
    }
  }

  @Override
  public String getType(Uri uri) {
    String name = displayName(uri);
    int dot = name.lastIndexOf('.');
    if (dot > 0) {
      String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase());
      if (mime != null && !mime.isEmpty()) return mime;
    }
    return "application/octet-stream";
  }

  @Override
  public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
    if ("w".equals(mode) || "wt".equals(mode) || "wa".equals(mode) || "rw".equals(mode) || "rwt".equals(mode))
      throw new FileNotFoundException("read only");
    return ParcelFileDescriptor.open(fileFor(uri), ParcelFileDescriptor.MODE_READ_ONLY);
  }

  @Override
  public AssetFileDescriptor openAssetFile(Uri uri, String mode) throws FileNotFoundException {
    ParcelFileDescriptor fd = openFile(uri, mode);
    return new AssetFileDescriptor(fd, 0, AssetFileDescriptor.UNKNOWN_LENGTH);
  }

  @Override
  public Uri insert(Uri uri, ContentValues values) {
    throw new UnsupportedOperationException("read only");
  }

  @Override
  public int delete(Uri uri, String selection, String[] selectionArgs) {
    throw new UnsupportedOperationException("read only");
  }

  @Override
  public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
    throw new UnsupportedOperationException("read only");
  }
}