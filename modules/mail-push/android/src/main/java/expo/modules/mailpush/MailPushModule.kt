package expo.modules.mailpush

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MailPushModule : Module() {
  private val applicationContext: Context
    get() = requireNotNull(appContext.reactContext).applicationContext

  override fun definition() = ModuleDefinition {
    Name("MailPush")

    Function("start") { title: String, text: String, channelName: String, stoppedText: String ->
      PushPreferences.enable(applicationContext, title, text, channelName, stoppedText)
      PushService.start(applicationContext)
    }

    Function("stop") {
      PushPreferences.disable(applicationContext)
      PushAlarmReceiver.cancel(applicationContext)
      applicationContext.stopService(Intent(applicationContext, PushService::class.java))
    }

    Function("kick") {
      val serviceContext = applicationContext
      Handler(Looper.getMainLooper()).postDelayed({ PushTaskService.start(serviceContext) }, KICK_DELAY_MS)
    }

    Function("isIgnoringBatteryOptimizations") {
      applicationContext.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(applicationContext.packageName)
    }
  }

  companion object {
    private const val KICK_DELAY_MS = 2_000L
  }
}
