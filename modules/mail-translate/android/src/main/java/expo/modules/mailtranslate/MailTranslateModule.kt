package expo.modules.mailtranslate

import android.content.Intent
import android.content.pm.PackageManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale

class MailTranslateModule : Module() {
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

  private fun canHandOff(): Boolean {
    val context = appContext.reactContext ?: return false
    return translationIntent("", context.packageManager) != null
  }

  private fun handOff(text: String): Boolean {
    val activity = appContext.currentActivity ?: return false
    val intent = translationIntent(text.take(MAX_TEXT_LENGTH), activity.packageManager) ?: return false
    return try {
      activity.startActivity(intent)
      true
    } catch (exception: RuntimeException) {
      false
    }
  }

  private fun translationIntent(text: String, packageManager: PackageManager): Intent? =
    knownTranslationApps
      .map { translationApp -> processTextIntent(text).setPackage(translationApp) }
      .firstOrNull { intent -> intent.resolveActivity(packageManager) != null }

  private fun processTextIntent(text: String) = Intent(Intent.ACTION_PROCESS_TEXT)
    .setType("text/plain")
    .putExtra(Intent.EXTRA_PROCESS_TEXT, text)
    .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)

  companion object {
    private const val MAX_TEXT_LENGTH = 5_000
    private val knownTranslationApps = listOf(
      "com.google.android.apps.translate",
      "com.deepl.mobiletranslator",
      "com.microsoft.translator",
      "com.naver.labs.translator",
      "ru.yandex.translate",
      "com.bnyro.translate",
    )
  }
}
