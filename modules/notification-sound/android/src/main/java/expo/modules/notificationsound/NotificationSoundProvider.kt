package expo.modules.notificationsound

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.res.AssetFileDescriptor
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException

class NotificationSoundProvider : ContentProvider() {
  override fun onCreate(): Boolean = true

  override fun query(
    uri: Uri,
    projection: Array<out String>?,
    selection: String?,
    selectionArgs: Array<out String>?,
    sortOrder: String?,
  ): Cursor {
    val file = resolveFile(uri)
    val columns = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
    val cursor = MatrixCursor(columns, 1)
    val row = Array<Any?>(columns.size) { index ->
      when (columns[index]) {
        OpenableColumns.DISPLAY_NAME -> file.name
        OpenableColumns.SIZE -> file.length()
        else -> null
      }
    }
    cursor.addRow(row)
    return cursor
  }

  override fun getType(uri: Uri): String {
    val file = resolveFile(uri)
    val extension = file.extension.lowercase()
    return MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "audio/*"
  }

  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    if (mode != "r") {
      throw SecurityException("NotificationSoundProvider is read-only")
    }
    val file = resolveFile(uri)
    return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
  }

  override fun openAssetFile(uri: Uri, mode: String): AssetFileDescriptor {
    val descriptor = openFile(uri, mode)
    return AssetFileDescriptor(descriptor, 0L, AssetFileDescriptor.UNKNOWN_LENGTH)
  }

  override fun insert(uri: Uri, values: ContentValues?): Uri? {
    throw UnsupportedOperationException("NotificationSoundProvider is read-only")
  }

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int {
    throw UnsupportedOperationException("NotificationSoundProvider is read-only")
  }

  override fun update(
    uri: Uri,
    values: ContentValues?,
    selection: String?,
    selectionArgs: Array<out String>?,
  ): Int {
    throw UnsupportedOperationException("NotificationSoundProvider is read-only")
  }

  private fun resolveFile(uri: Uri): File {
    val ctx = context ?: throw FileNotFoundException("Provider context unavailable")
    val segments = uri.pathSegments
    if (segments.size != 1) {
      throw FileNotFoundException("Invalid sound URI: $uri")
    }
    val name = segments[0]
    if (name.isBlank() || name == "." || name == ".." || name.contains('/') || name.contains('\\')) {
      throw FileNotFoundException("Invalid sound file name: $name")
    }
    val dir = soundsDirectory(ctx).canonicalFile
    val file = File(dir, name).canonicalFile
    if (file.parentFile != dir || !file.exists() || !file.isFile) {
      throw FileNotFoundException("Sound file not found: $uri")
    }
    return file
  }

  companion object {
    const val DIRECTORY_NAME = "notification-sounds"

    fun soundsDirectory(context: Context): File = File(context.filesDir, DIRECTORY_NAME)

    fun authority(context: Context): String = "${context.packageName}.notificationsoundprovider"

    fun uriForFile(context: Context, filename: String): Uri =
      Uri.Builder()
        .scheme("content")
        .authority(authority(context))
        .appendPath(filename)
        .build()
  }
}
