package expo.modules.mailtranslate

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale

class MailTranslateModule : Module() {
  private val applicationContext: Context
    get() = requireNotNull(appContext.reactContext).applicationContext

  override fun definition() = ModuleDefinition {
    Name("MailTranslate")

    AsyncFunction("translationAvailability") { _: String, _: String ->
      if (canHandOff()) "ready" else "unsupported"
    }

    Function("languageName") { code: String, inLanguage: String ->
      val locale = Locale.forLanguageTag(inLanguage)
      Locale.forLanguageTag(code).getDisplayLanguage(locale).replaceFirstChar { it.titlecase(locale) }
    }

    Function("canHandOffTranslation") {
      canHandOff()
    }

    Function("handOffTranslation") { text: String ->
      handOff(text)
    }
  }

  private fun canHandOff() = processTextIntent("").resolveActivity(applicationContext.packageManager) != null

  private fun handOff(text: String): Boolean {
    val activity = appContext.currentActivity ?: return false
    val intent = processTextIntent(text.take(MAX_TEXT_LENGTH))
    val googleTranslate = Intent(intent).setPackage(GOOGLE_TRANSLATE_PACKAGE)
    val launch = when {
      googleTranslate.resolveActivity(activity.packageManager) != null -> googleTranslate
      intent.resolveActivity(activity.packageManager) != null -> Intent.createChooser(intent, null)
      else -> return false
    }
    return try {
      activity.startActivity(launch)
      true
    } catch (exception: ActivityNotFoundException) {
      false
    }
  }

  private fun processTextIntent(text: String) = Intent(Intent.ACTION_PROCESS_TEXT)
    .setType("text/plain")
    .putExtra(Intent.EXTRA_PROCESS_TEXT, text)
    .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)

  companion object {
    private const val MAX_TEXT_LENGTH = 5_000
    private const val GOOGLE_TRANSLATE_PACKAGE = "com.google.android.apps.translate"
  }
}
