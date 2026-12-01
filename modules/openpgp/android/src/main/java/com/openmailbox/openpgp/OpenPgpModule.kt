package com.openmailbox.openpgp

import android.app.Activity
import android.app.ActivityOptions
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.openintents.openpgp.IOpenPgpService2
import org.openintents.openpgp.OpenPgpDecryptionResult
import org.openintents.openpgp.OpenPgpError
import org.openintents.openpgp.OpenPgpSignatureResult
import org.openintents.openpgp.util.OpenPgpApi
import org.openintents.openpgp.util.OpenPgpServiceConnection
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

private const val REQUEST_CODE = 0x5047
private const val BIND_TIMEOUT_SECONDS = 10L

/** Mail is limited to 25 MB of attachments, anything far bigger is a decompression bomb. */
private const val MAX_PLAIN_BYTES = 50 * 1024 * 1024

/**
 * Client of an app implementing the OpenPGP API.
 *
 * Nothing here opens a screen by itself: when the provider wants one (permission, key import),
 * its PendingIntent is kept and only started when JavaScript calls `openProviderScreen`.
 */
class OpenPgpModule : Module() {
  private val screens = ConcurrentHashMap<String, PendingIntent>()

  /** What a provider screen answered with, needed to repeat the request which asked for it. */
  private val answers = ConcurrentHashMap<String, Intent>()

  @Volatile private var openScreenId: String? = null

  @Volatile private var openScreen: Promise? = null

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("OpenPgp")

    Function("listProviders") {
      val packages = context.packageManager
      packages.queryIntentServices(Intent(OpenPgpApi.SERVICE_INTENT_2), 0)
        .mapNotNull { it.serviceInfo }
        .distinctBy { it.packageName }
        .map { mapOf("packageName" to it.packageName, "label" to it.applicationInfo.loadLabel(packages).toString()) }
    }

    AsyncFunction("verifyDetached") { provider: String, contentPath: String, signaturePath: String, sender: String ->
      val content = File(contentPath)
      val signature = File(signaturePath)
      try {
        verify(provider, content, signature, sender)
      } finally {
        // copies of mail content, only needed for this check
        content.delete()
        signature.delete()
      }
    }

    AsyncFunction("checkAccess") { provider: String ->
      checkAccess(provider)
    }

    // key ids are passed as hexadecimal text: they don't fit in a JavaScript number
    AsyncFunction("selectKey") { provider: String, address: String, answered: String? ->
      selectKey(provider, address, answered?.let(answers::remove))
    }

    AsyncFunction("sign") { provider: String, content: ByteArray, keyId: String, answered: String? ->
      sign(provider, content, parseKeyId(keyId), answered?.let(answers::remove))
    }

    // `keyId` is the sender's own key: the message is also encrypted to it, and signed with it if `sign`
    AsyncFunction("encrypt") { provider: String, content: ByteArray, keyId: String, sign: Boolean, recipientKeyIds: List<String>, answered: String? ->
      encrypt(provider, content, parseKeyId(keyId), sign, recipientKeyIds.map(::parseKeyId), answered?.let(answers::remove))
    }

    // the keys the provider holds for an address, or the screen to pick one if there is none or several
    AsyncFunction("recipientKeys") { provider: String, address: String, answered: String? ->
      recipientKeys(provider, address, answered?.let(answers::remove))
    }

    AsyncFunction("publicKey") { provider: String, keyId: String ->
      publicKey(provider, parseKeyId(keyId))
    }

    // `answered` is the id of the provider screen which was just completed, for example to type a password
    AsyncFunction("decrypt") { provider: String, path: String, sender: String, answered: String? ->
      val encrypted = File(path)
      try {
        decrypt(provider, encrypted, sender, answered?.let(answers::remove))
      } finally {
        encrypted.delete()
      }
    }

    AsyncFunction("openProviderScreen") { id: String, promise: Promise ->
      val screen = screens.remove(id)
      val activity = appContext.currentActivity
      if (screen == null || activity == null || openScreen != null) {
        promise.resolve(false)
        return@AsyncFunction
      }
      openScreen = promise
      openScreenId = id
      activity.runOnUiThread {
        try {
          // Android 14+ only lets the provider's PendingIntent start a screen if we allow it
          val options = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            @Suppress("DEPRECATION")
            ActivityOptions.makeBasic()
              .setPendingIntentBackgroundActivityStartMode(ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED)
              .toBundle()
          } else {
            null
          }
          activity.startIntentSenderForResult(screen.intentSender, REQUEST_CODE, null, 0, 0, 0, options)
        } catch (error: Exception) {
          openScreen = null
          promise.resolve(false)
        }
      }
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode == REQUEST_CODE) {
        val id = openScreenId
        val data = payload.data
        if (payload.resultCode == Activity.RESULT_OK && id != null && data != null) {
          answers.clear()
          answers[id] = data
        }
        openScreen?.resolve(payload.resultCode == Activity.RESULT_OK)
        openScreen = null
      }
    }
  }

  private fun verify(provider: String, content: File, signature: File, sender: String): Map<String, Any?> {
    val request = Intent(OpenPgpApi.ACTION_DECRYPT_VERIFY).apply {
      putExtra(OpenPgpApi.EXTRA_DETACHED_SIGNATURE, signature.readBytes())
      putExtra(OpenPgpApi.EXTRA_SENDER_ADDRESS, sender)
    }
    val reply = withProvider(provider) { api ->
      content.inputStream().use { api.executeApi(request, it, null) }
    } ?: return mapOf("kind" to "unavailable")

    @Suppress("DEPRECATION")
    val screen = reply.getParcelableExtra<PendingIntent>(OpenPgpApi.RESULT_INTENT)
    return when (reply.getIntExtra(OpenPgpApi.RESULT_CODE, OpenPgpApi.RESULT_CODE_ERROR)) {
      OpenPgpApi.RESULT_CODE_SUCCESS -> result(reply, screen)
      OpenPgpApi.RESULT_CODE_USER_INTERACTION_REQUIRED ->
        mapOf("kind" to "interaction", "screen" to screen?.let(::keep))
      else -> {
        @Suppress("DEPRECATION")
        val error = reply.getParcelableExtra<OpenPgpError>(OpenPgpApi.RESULT_ERROR)
        mapOf("kind" to "error", "message" to error?.message)
      }
    }
  }

  private fun parseKeyId(keyId: String): Long = java.lang.Long.parseUnsignedLong(keyId, 16)

  private fun selectKey(provider: String, address: String, answer: Intent?): Map<String, Any?> {
    // the key picker answers with the chosen key, there is nothing to ask again
    val chosen = answer?.getLongExtra(OpenPgpApi.EXTRA_SIGN_KEY_ID, 0L) ?: 0L
    if (chosen != 0L) return mapOf("kind" to "key", "keyId" to "%016X".format(chosen))
    val request = Intent(OpenPgpApi.ACTION_GET_SIGN_KEY_ID).apply { putExtra(OpenPgpApi.EXTRA_USER_ID, address) }
    return perform(provider, request, null, null) { mapOf("kind" to "error", "message" to null) }
  }

  private fun sign(provider: String, content: ByteArray, keyId: Long, answer: Intent?): Map<String, Any?> {
    val request = answer?.takeIf { it.action == OpenPgpApi.ACTION_DETACHED_SIGN }
      ?: Intent(OpenPgpApi.ACTION_DETACHED_SIGN).apply {
        putExtra(OpenPgpApi.EXTRA_SIGN_KEY_ID, keyId)
        putExtra(OpenPgpApi.EXTRA_REQUEST_ASCII_ARMOR, true)
      }
    return perform(provider, request, content, null) { reply ->
      val signature = reply.getByteArrayExtra(OpenPgpApi.RESULT_DETACHED_SIGNATURE)
      val algorithm = reply.getStringExtra(OpenPgpApi.RESULT_SIGNATURE_MICALG)
      if (signature == null || algorithm == null) mapOf("kind" to "error", "message" to null)
      else mapOf("kind" to "signed", "signature" to signature, "micalg" to algorithm)
    }
  }

  private fun encrypt(
    provider: String,
    content: ByteArray,
    keyId: Long,
    sign: Boolean,
    recipientKeyIds: List<Long>,
    answer: Intent?,
  ): Map<String, Any?> {
    val action = if (sign) OpenPgpApi.ACTION_SIGN_AND_ENCRYPT else OpenPgpApi.ACTION_ENCRYPT
    val request = answer?.takeIf { it.action == action }
      ?: Intent(action).apply {
        putExtra(OpenPgpApi.EXTRA_KEY_IDS, (listOf(keyId) + recipientKeyIds).distinct().toLongArray())
        if (sign) putExtra(OpenPgpApi.EXTRA_SIGN_KEY_ID, keyId)
        putExtra(OpenPgpApi.EXTRA_REQUEST_ASCII_ARMOR, true)
      }
    val encrypted = BoundedOutput(MAX_PLAIN_BYTES)
    return perform(provider, request, content, encrypted) {
      if (encrypted.overflowed || encrypted.size() == 0) mapOf("kind" to "error", "message" to null)
      else mapOf("kind" to "encrypted", "data" to encrypted.toByteArray())
    }
  }

  private fun recipientKeys(provider: String, address: String, answer: Intent?): Map<String, Any?> {
    val request = answer?.takeIf { it.action == OpenPgpApi.ACTION_GET_KEY_IDS }
      ?: Intent(OpenPgpApi.ACTION_GET_KEY_IDS).apply { putExtra(OpenPgpApi.EXTRA_USER_IDS, arrayOf(address)) }
    return perform(provider, request, null, null) { reply ->
      val ids = reply.getLongArrayExtra(OpenPgpApi.RESULT_KEY_IDS) ?: LongArray(0)
      mapOf("kind" to "keys", "keyIds" to ids.map { "%016X".format(it) })
    }
  }

  private fun publicKey(provider: String, keyId: Long): Map<String, Any?> {
    val request = Intent(OpenPgpApi.ACTION_GET_KEY).apply { putExtra(OpenPgpApi.EXTRA_KEY_ID, keyId) }
    val key = BoundedOutput(MAX_PLAIN_BYTES)
    return perform(provider, request, null, key) { mapOf("kind" to "publicKey", "data" to key.toByteArray()) }
  }

  /** Runs one request, and turns the provider's replies other than success into the map for JavaScript. */
  private fun perform(
    provider: String,
    request: Intent,
    input: ByteArray?,
    output: OutputStream?,
    success: (Intent) -> Map<String, Any?>,
  ): Map<String, Any?> {
    val reply = withProvider(provider) { api ->
      api.executeApi(request, input?.let(::ByteArrayInputStream) as InputStream?, output)
    } ?: return mapOf("kind" to "unavailable")

    @Suppress("DEPRECATION")
    val screen = reply.getParcelableExtra<PendingIntent>(OpenPgpApi.RESULT_INTENT)
    return when (reply.getIntExtra(OpenPgpApi.RESULT_CODE, OpenPgpApi.RESULT_CODE_ERROR)) {
      OpenPgpApi.RESULT_CODE_SUCCESS -> success(reply)
      OpenPgpApi.RESULT_CODE_USER_INTERACTION_REQUIRED ->
        mapOf("kind" to "interaction", "screen" to screen?.let(::keep))
      else -> {
        @Suppress("DEPRECATION")
        val error = reply.getParcelableExtra<OpenPgpError>(OpenPgpApi.RESULT_ERROR)
        mapOf("kind" to "error", "message" to error?.message)
      }
    }
  }

  /** Whether the provider already lets this app use it, else the screen which asks the user. */
  private fun checkAccess(provider: String): Map<String, Any?> {
    val reply = withProvider(provider) { api ->
      api.executeApi(Intent(OpenPgpApi.ACTION_CHECK_PERMISSION), null as InputStream?, null)
    } ?: return mapOf("kind" to "unavailable")

    @Suppress("DEPRECATION")
    val screen = reply.getParcelableExtra<PendingIntent>(OpenPgpApi.RESULT_INTENT)
    return when (reply.getIntExtra(OpenPgpApi.RESULT_CODE, OpenPgpApi.RESULT_CODE_ERROR)) {
      OpenPgpApi.RESULT_CODE_SUCCESS -> mapOf("kind" to "granted")
      OpenPgpApi.RESULT_CODE_USER_INTERACTION_REQUIRED ->
        mapOf("kind" to "interaction", "screen" to screen?.let(::keep))
      else -> mapOf("kind" to "unavailable")
    }
  }

  /** The plain text is only ever held in memory. */
  private fun decrypt(provider: String, encrypted: File, sender: String, answer: Intent?): Map<String, Any?> {
    val request = answer?.takeIf { it.action == OpenPgpApi.ACTION_DECRYPT_VERIFY }
      ?: Intent(OpenPgpApi.ACTION_DECRYPT_VERIFY).apply { putExtra(OpenPgpApi.EXTRA_SENDER_ADDRESS, sender) }
    val plain = BoundedOutput(MAX_PLAIN_BYTES)
    val reply = withProvider(provider) { api ->
      encrypted.inputStream().use { api.executeApi(request, it, plain) }
    } ?: return mapOf("kind" to "unavailable")

    @Suppress("DEPRECATION")
    val screen = reply.getParcelableExtra<PendingIntent>(OpenPgpApi.RESULT_INTENT)
    return when (reply.getIntExtra(OpenPgpApi.RESULT_CODE, OpenPgpApi.RESULT_CODE_ERROR)) {
      OpenPgpApi.RESULT_CODE_SUCCESS -> {
        @Suppress("DEPRECATION")
        val decryption = reply.getParcelableExtra<OpenPgpDecryptionResult>(OpenPgpApi.RESULT_DECRYPTION)
        @Suppress("DEPRECATION")
        val signature = reply.getParcelableExtra<OpenPgpSignatureResult>(OpenPgpApi.RESULT_SIGNATURE)
        when {
          // e.g. no integrity protection: the text could have been tampered with, don't show it
          decryption?.result != OpenPgpDecryptionResult.RESULT_ENCRYPTED || plain.overflowed ->
            mapOf("kind" to "error", "message" to null)
          else -> mapOf(
            "kind" to "decrypted",
            "data" to plain.toByteArray(),
            "signature" to
              if (signature == null || signature.result == OpenPgpSignatureResult.RESULT_NO_SIGNATURE) null
              else result(reply, screen),
          )
        }
      }
      OpenPgpApi.RESULT_CODE_USER_INTERACTION_REQUIRED ->
        mapOf("kind" to "interaction", "screen" to screen?.let(::keep))
      else -> {
        @Suppress("DEPRECATION")
        val error = reply.getParcelableExtra<OpenPgpError>(OpenPgpApi.RESULT_ERROR)
        mapOf("kind" to "error", "message" to error?.message)
      }
    }
  }

  private fun result(reply: Intent, screen: PendingIntent?): Map<String, Any?> {
    @Suppress("DEPRECATION")
    val signature = reply.getParcelableExtra<OpenPgpSignatureResult>(OpenPgpApi.RESULT_SIGNATURE)
      ?: return mapOf("kind" to "error", "message" to null)
    val status = when (signature.result) {
      OpenPgpSignatureResult.RESULT_VALID_KEY_CONFIRMED -> "confirmed"
      OpenPgpSignatureResult.RESULT_VALID_KEY_UNCONFIRMED -> "unconfirmed"
      OpenPgpSignatureResult.RESULT_KEY_MISSING -> "keyMissing"
      OpenPgpSignatureResult.RESULT_INVALID_KEY_REVOKED -> "revoked"
      OpenPgpSignatureResult.RESULT_INVALID_KEY_EXPIRED -> "expired"
      OpenPgpSignatureResult.RESULT_INVALID_KEY_INSECURE -> "insecure"
      // anything unknown must never look valid
      else -> "invalid"
    }
    return mapOf(
      "kind" to "result",
      "status" to status,
      "senderMismatch" to
        (signature.senderStatusResult == OpenPgpSignatureResult.SenderStatusResult.USER_ID_MISSING),
      "keyId" to if (signature.keyId == 0L) null else "%016X".format(signature.keyId),
      "userId" to signature.primaryUserId,
      // only the missing key screen is useful here: it imports the key
      "screen" to if (status == "keyMissing") screen?.let(::keep) else null,
    )
  }

  private fun keep(screen: PendingIntent): String {
    val id = UUID.randomUUID().toString()
    screens[id] = screen
    return id
  }

  /** Runs [block] bound to the provider, or returns null if it can't be bound. */
  private fun <T> withProvider(provider: String, block: (OpenPgpApi) -> T): T? {
    val latch = CountDownLatch(1)
    var service: IOpenPgpService2? = null
    val connection = OpenPgpServiceConnection(context, provider, object : OpenPgpServiceConnection.OnBound {
      override fun onBound(bound: IOpenPgpService2) {
        service = bound
        latch.countDown()
      }

      override fun onError(error: Exception) {
        latch.countDown()
      }
    })
    try {
      connection.bindToService()
      latch.await(BIND_TIMEOUT_SECONDS, TimeUnit.SECONDS)
      return service?.let { block(OpenPgpApi(context, it)) }
    } finally {
      // throws when binding failed
      runCatching { connection.unbindFromService() }
    }
  }
}

/** Keeps at most [limit] bytes. Goes on reading, so that the provider isn't blocked on the pipe. */
private class BoundedOutput(private val limit: Int) : ByteArrayOutputStream() {
  var overflowed = false
    private set

  override fun write(buffer: ByteArray, offset: Int, length: Int) {
    if (overflowed || length > limit - size()) overflowed = true else super.write(buffer, offset, length)
  }

  override fun write(byte: Int) {
    if (overflowed || size() >= limit) overflowed = true else super.write(byte)
  }
}
