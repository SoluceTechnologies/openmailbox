import ExpoModulesCore
import SwiftUI
import Translation

final class TranslationHostProps: ExpoSwiftUI.ViewProps {
  @Field var source: String = ""
  @Field var target: String = ""
  @Field var texts: [String] = []
  var onTranslated = EventDispatcher()
  var onPrepared = EventDispatcher()
  var onFailed = EventDispatcher()
}

struct TranslationHostView: ExpoSwiftUI.View, ExpoSwiftUI.WithHostingView {
  @ObservedObject var props: TranslationHostProps

  var body: some View {
    if #available(iOS 18, *) {
      TranslationTaskView(props: props)
    }
  }
}

@available(iOS 18, *)
private struct TranslationTaskView: View {
  @ObservedObject var props: TranslationHostProps

  var body: some View {
    Color.clear
      .frame(width: 0, height: 0)
      .translationTask(configuration) { session in
        await translate(props.texts, with: session)
      }
      .id(props.texts)
  }

  private var configuration: TranslationSession.Configuration? {
    guard !props.source.isEmpty, !props.target.isEmpty, !props.texts.isEmpty else {
      return nil
    }
    return TranslationSession.Configuration(
      source: Locale.Language(identifier: props.source),
      target: Locale.Language(identifier: props.target)
    )
  }

  private func translate(_ texts: [String], with session: TranslationSession) async {
    let requests = texts.enumerated().map { index, text in
      TranslationSession.Request(sourceText: text, clientIdentifier: String(index))
    }
    do {
      try await session.prepareTranslation()
      guard !Task.isCancelled else {
        return
      }
      props.onPrepared()
      let responses = try await session.translations(from: requests)
      guard !Task.isCancelled else {
        return
      }
      var translatedTexts = texts
      for response in responses {
        if let index = response.clientIdentifier.flatMap(Int.init), translatedTexts.indices.contains(index) {
          translatedTexts[index] = response.targetText
        }
      }
      props.onTranslated(["texts": translatedTexts])
    } catch {
      guard !Task.isCancelled else {
        return
      }
      props.onFailed(["reason": error.localizedDescription])
    }
  }
}
