package expo.modules.notificationsound

import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaMetadataRetriever
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream

class NotificationSoundModule : Module() {
  private var pendingPromise: Promise? = null
  private var activePreview: Ringtone? = null

  private val applicationContext: Context
    get() = requireNotNull(appContext.reactContext).applicationContext

  override fun definition() = ModuleDefinition {
    Name("NotificationSound")

    AsyncFunction("pickSystemSoundAsync") { title: String, existingUri: String?, promise: Promise ->
      if (pendingPromise != null) {
        promise.reject(CodedException("ERR_PICKER_BUSY", "Sound picker is already open", null))
        return@AsyncFunction
      }

      val intent = Intent(RingtoneManager.ACTION_RINGTONE_PICKER).apply {
        putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_NOTIFICATION)
        putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, title)
        putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true)
        putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, true)
        putExtra(RingtoneManager.EXTRA_RINGTONE_DEFAULT_URI, Settings.System.DEFAULT_NOTIFICATION_URI)
        when (existingUri) {
          "default" -> putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, Settings.System.DEFAULT_NOTIFICATION_URI)
          "silent", null -> putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, null as Uri?)
          else -> putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, Uri.parse(existingUri))
        }
      }

      try {
        appContext.throwingActivity.startActivityForResult(intent, RINGTONE_PICKER_REQUEST_CODE)
        pendingPromise = promise
      } catch (e: Throwable) {
        promise.reject(CodedException(e))
      }
    }

    AsyncFunction("importSoundFileAsync") { sourceUri: String, filename: String ->
      val ctx = applicationContext
      val soundsDir = NotificationSoundProvider.soundsDirectory(ctx)
      if (!soundsDir.exists() && !soundsDir.mkdirs()) {
        throw CodedException("ERR_STORAGE", "Could not create notification sounds directory", null)
      }

      val rawExt = filename.substringAfterLast('.', "").lowercase().filter { it.isLetterOrDigit() }.take(8)
      val ext = rawExt.ifEmpty { "mp3" }
      val destName = "custom-${System.currentTimeMillis()}.$ext"
      val destFile = File(soundsDir, destName)

      val parsedUri = Uri.parse(sourceUri)
      val inputStream = if (parsedUri.scheme.isNullOrEmpty()) {
        File(sourceUri).inputStream()
      } else {
        ctx.contentResolver.openInputStream(parsedUri)
      } ?: throw CodedException("ERR_READ_AUDIO", "Could not open selected audio file", null)

      inputStream.use { input ->
        FileOutputStream(destFile).use { output ->
          input.copyTo(output)
        }
      }

      if (destFile.length() == 0L) {
        destFile.delete()
        throw CodedException("ERR_INVALID_AUDIO", "Selected audio file is empty", null)
      }

      val retriever = MediaMetadataRetriever()
      try {
        retriever.setDataSource(destFile.absolutePath)
        val hasAudio = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO)
        if (hasAudio == null) {
          destFile.delete()
          throw CodedException("ERR_INVALID_AUDIO", "Selected file does not contain audio", null)
        }
      } catch (e: CodedException) {
        throw e
      } catch (e: Throwable) {
        destFile.delete()
        throw CodedException("ERR_INVALID_AUDIO", "Selected file could not be read as audio", e)
      } finally {
        try {
          retriever.release()
        } catch (_: Throwable) {
        }
      }

      cleanupFiles(soundsDir, destName)
      val contentUri = NotificationSoundProvider.uriForFile(ctx, destName).toString()
      mapOf("uri" to contentUri, "filename" to destName)
    }

    Function("ensureChannel") { channelId: String, channelName: String, soundUri: String? ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return@Function
      val ctx = applicationContext
      val manager = ctx.getSystemService(NotificationManager::class.java)
      val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()

      val channel = NotificationChannel(channelId, channelName, NotificationManager.IMPORTANCE_HIGH).apply {
        if (soundUri == null) {
          setSound(null, null)
        } else {
          setSound(Uri.parse(soundUri), attributes)
        }
      }
      manager.createNotificationChannel(channel)
      deleteUnusedCustomChannels(manager, channelId)
    }

    Function("cleanupChannels") { keepChannelId: String? ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return@Function
      val manager = applicationContext.getSystemService(NotificationManager::class.java)
      deleteUnusedCustomChannels(manager, keepChannelId)
    }

    AsyncFunction("ensureSavedSoundAsync") { _filename: String ->
      true
    }

    AsyncFunction("cleanupSoundsAsync") { keepFilename: String? ->
      val soundsDir = NotificationSoundProvider.soundsDirectory(applicationContext)
      if (soundsDir.exists()) {
        cleanupFiles(soundsDir, keepFilename)
      }
    }

    AsyncFunction("playPreviewAsync") { uriString: String? ->
      stopActivePreview()
      if (uriString == null) return@AsyncFunction
      val ctx = applicationContext
      val uri = if (uriString == "default") Settings.System.DEFAULT_NOTIFICATION_URI else Uri.parse(uriString)
      val ringtone = RingtoneManager.getRingtone(ctx, uri) ?: return@AsyncFunction
      ringtone.audioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()
      activePreview = ringtone
      ringtone.play()
    }

    Function("stopPreview") {
      stopActivePreview()
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode != RINGTONE_PICKER_REQUEST_CODE) return@OnActivityResult
      val promise = pendingPromise ?: return@OnActivityResult
      pendingPromise = null

      if (payload.resultCode != Activity.RESULT_OK) {
        promise.resolve(mapOf("canceled" to true))
        return@OnActivityResult
      }

      val data = payload.data
      val pickedUri: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        data?.getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI, Uri::class.java)
      } else {
        @Suppress("DEPRECATION")
        data?.getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI)
      }

      if (pickedUri == null) {
        promise.resolve(mapOf("canceled" to false, "mode" to "silent"))
        return@OnActivityResult
      }

      if (RingtoneManager.isDefault(pickedUri)) {
        promise.resolve(mapOf("canceled" to false, "mode" to "default"))
        return@OnActivityResult
      }

      val ctx = applicationContext
      try {
        ctx.contentResolver.takePersistableUriPermission(pickedUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      } catch (_: Throwable) {
      }

      val title = try {
        RingtoneManager.getRingtone(ctx, pickedUri)?.getTitle(ctx)
      } catch (_: Throwable) {
        null
      }?.takeIf { it.isNotBlank() } ?: pickedUri.lastPathSegment ?: "Custom"

      promise.resolve(
        mapOf(
          "canceled" to false,
          "mode" to "custom",
          "uri" to pickedUri.toString(),
          "title" to title,
        ),
      )
    }

    OnDestroy {
      stopActivePreview()
      pendingPromise = null
    }
  }

  private fun stopActivePreview() {
    try {
      activePreview?.stop()
    } catch (_: Throwable) {
    } finally {
      activePreview = null
    }
  }

  private fun deleteUnusedCustomChannels(manager: NotificationManager, keepChannelId: String?) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    for (existing in manager.notificationChannels) {
      if (existing.id.startsWith(CUSTOM_CHANNEL_PREFIX) && existing.id != keepChannelId) {
        manager.deleteNotificationChannel(existing.id)
      }
    }
  }

  private fun cleanupFiles(soundsDir: File, keepFilename: String?) {
    soundsDir.listFiles()?.forEach { file ->
      if (file.isFile && file.name != keepFilename) {
        file.delete()
      }
    }
  }

  companion object {
    private const val RINGTONE_PICKER_REQUEST_CODE = 4201
    private const val CUSTOM_CHANNEL_PREFIX = "new-mail-custom-"
  }
}
