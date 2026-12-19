import ExpoModulesCore
import Translation

public final class MailTranslateModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MailTranslate")

    AsyncFunction("translationAvailability") { (source: String, target: String) async -> String in
      guard #available(iOS 18, *) else {
        return "unsupported"
      }
      return await translationAvailability(from: source, to: target)
    }

    Function("languageName") { (code: String, inLanguage: String) -> String in
      let locale = Locale(identifier: inLanguage)
      guard let name = locale.localizedString(forLanguageCode: code), !name.isEmpty else {
        return code.uppercased()
      }
      return name.prefix(1).uppercased(with: locale) + name.dropFirst()
    }

    Function("canHandOffTranslation") {
      false
    }

    Function("handOffTranslation") { (_: String) in
      false
    }

    View(TranslationHostView.self)
  }
}

@available(iOS 18, *)
private func translationAvailability(from source: String, to target: String) async -> String {
  let status = await LanguageAvailability().status(
    from: Locale.Language(identifier: source),
    to: Locale.Language(identifier: target)
  )
  switch status {
  case .installed:
    return "ready"
  case .supported:
    return "downloadable"
  default:
    return "unsupported"
  }
}
