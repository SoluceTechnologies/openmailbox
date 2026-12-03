package expo.modules.mailpush

import android.content.Context
import androidx.core.app.NotificationManagerCompat

internal object PushPreferences {
  private fun preferences(context: Context) = context.getSharedPreferences("mail-push", Context.MODE_PRIVATE)

  fun enable(context: Context, title: String, text: String, channelName: String, stoppedText: String) {
    preferences(context).edit()
      .putBoolean("enabled", true)
      .putString("title", title)
      .putString("text", text)
      .putString("channelName", channelName)
      .putString("stoppedText", stoppedText)
      .apply()
  }

  fun disable(context: Context) {
    preferences(context).edit().putBoolean("enabled", false).apply()
  }

  fun enabled(context: Context): Boolean =
    preferences(context).getBoolean("enabled", false) && NotificationManagerCompat.from(context).areNotificationsEnabled()

  fun title(context: Context): String = preferences(context).getString("title", null) ?: "Open Mailbox"

  fun text(context: Context): String = preferences(context).getString("text", null) ?: ""

  fun channelName(context: Context): String = preferences(context).getString("channelName", null) ?: "Open Mailbox"

  fun stoppedText(context: Context): String = preferences(context).getString("stoppedText", null) ?: ""
}
