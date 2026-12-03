package expo.modules.mailpush

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

class PushService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    try {
      ServiceCompat.startForeground(this, SERVICE_NOTIFICATION_ID, serviceNotification(this), foregroundType())
    } catch (_: RuntimeException) {
      stopSelf()
      return START_NOT_STICKY
    }
    if (!PushPreferences.enabled(this)) {
      ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }
    notificationManager(this).cancel(STOPPED_NOTIFICATION_ID)
    PushAlarmReceiver.schedule(this)
    PushTaskService.start(this)
    return START_STICKY
  }

  private fun foregroundType(): Int = when {
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE -> ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
    else -> 0
  }

  companion object {
    private const val CHANNEL_ID = "push-service"
    private const val NEW_MAIL_CHANNEL_ID = "new-mail"
    private const val SERVICE_NOTIFICATION_ID = 1001
    private const val STOPPED_NOTIFICATION_ID = 1002

    fun start(context: Context): Boolean =
      try {
        ContextCompat.startForegroundService(context, Intent(context, PushService::class.java))
        true
      } catch (_: IllegalStateException) {
        false
      }

    fun notifyStopped(context: Context) {
      val notification = notificationBuilder(context, stoppedNoticeChannel(context))
        .setContentText(PushPreferences.stoppedText(context))
        .setPriority(NotificationCompat.PRIORITY_DEFAULT)
        .setAutoCancel(true)
        .build()
      notificationManager(context).notify(STOPPED_NOTIFICATION_ID, notification)
    }

    private fun serviceNotification(context: Context): Notification =
      notificationBuilder(context, ensureChannel(context))
        .setContentText(PushPreferences.text(context))
        .setOngoing(true)
        .setShowWhen(false)
        .setCategory(NotificationCompat.CATEGORY_SERVICE)
        .build()

    private fun notificationBuilder(context: Context, channelId: String): NotificationCompat.Builder =
      NotificationCompat.Builder(context, channelId)
        .setSmallIcon(notificationIcon(context))
        .setContentTitle(PushPreferences.title(context))
        .setContentIntent(openAppIntent(context))
        .setPriority(NotificationCompat.PRIORITY_MIN)

    private fun stoppedNoticeChannel(context: Context): String {
      val newMailChannelExists = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
        notificationManager(context).getNotificationChannel(NEW_MAIL_CHANNEL_ID) != null
      return if (newMailChannelExists) NEW_MAIL_CHANNEL_ID else ensureChannel(context)
    }

    private fun ensureChannel(context: Context): String {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        notificationManager(context).createNotificationChannel(
          NotificationChannel(CHANNEL_ID, PushPreferences.channelName(context), NotificationManager.IMPORTANCE_MIN),
        )
      }
      return CHANNEL_ID
    }

    private fun notificationManager(context: Context): NotificationManager =
      context.getSystemService(NotificationManager::class.java)

    private fun notificationIcon(context: Context): Int =
      context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
        .takeIf { iconId -> iconId != 0 } ?: context.applicationInfo.icon

    private fun openAppIntent(context: Context): PendingIntent? =
      context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { launchIntent ->
        PendingIntent.getActivity(context, 0, launchIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      }
  }
}
