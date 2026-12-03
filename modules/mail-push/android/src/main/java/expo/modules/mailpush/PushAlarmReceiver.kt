package expo.modules.mailpush

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock

class PushAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (!PushPreferences.enabled(context)) return
    if (!PushService.start(context)) PushService.notifyStopped(context)
    schedule(context)
  }

  companion object {
    private const val INTERVAL_MS = 15 * 60 * 1000L

    fun schedule(context: Context) {
      context.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(
        AlarmManager.ELAPSED_REALTIME_WAKEUP,
        SystemClock.elapsedRealtime() + INTERVAL_MS,
        pendingIntent(context),
      )
    }

    fun cancel(context: Context) {
      context.getSystemService(AlarmManager::class.java).cancel(pendingIntent(context))
    }

    private fun pendingIntent(context: Context): PendingIntent =
      PendingIntent.getBroadcast(
        context,
        0,
        Intent(context, PushAlarmReceiver::class.java),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
  }
}
