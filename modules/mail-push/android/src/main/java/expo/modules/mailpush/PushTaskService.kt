package expo.modules.mailpush

import android.content.Context
import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

class PushTaskService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig =
    HeadlessJsTaskConfig(TASK, Arguments.createMap(), TIMEOUT_MS, true)

  companion object {
    private const val TASK = "OpenMailboxPush"
    private const val TIMEOUT_MS = 60_000L

    fun start(context: Context) {
      try {
        context.startService(Intent(context, PushTaskService::class.java))
        acquireWakeLockNow(context)
      } catch (_: IllegalStateException) {
      }
    }
  }
}
