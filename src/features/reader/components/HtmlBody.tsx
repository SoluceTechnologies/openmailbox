import { memo, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import WebView, { type WebViewMessageEvent } from 'react-native-webview';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { DARKEN_SCRIPT, refetchBrokenImage, REPORT_BROKEN_IMAGES } from '../bodyScripts';
import { confirmLoadRequest } from '../openLink';
import { documentFor, PAGE } from '../readerPage';
import { applyTranslationsScript, collectTextNodesScript, parseCollectedTexts, restoreOriginalScript } from '../translationScript';

const INITIAL_HEIGHT = 120;
const TRANSLATION_TEXTS_MESSAGE = 'translation-texts:';
const ZOOM_MESSAGE = 'zoom:';
const ZOOM_SETTLE_DELAY = 100;
const OWN_SIZE = { scale: 1, hiddenAbove: 0 };

const parseZoom = (message: string) => {
  const [scale, hiddenAbove] = message.slice(ZOOM_MESSAGE.length).split(':').map(Number);
  return scale > 1.02 ? { scale, hiddenAbove } : OWN_SIZE;
};

const fitAndMeasure = (availableWidth: number, dark: boolean, scaleViewport: boolean) => `
(function () {
  ${DARKEN_SCRIPT}
  if (${dark}) darken();
  ${REPORT_BROKEN_IMAGES}
  var viewport = document.querySelector('meta[name=viewport]');
  var layoutWidth = ${availableWidth};
  function fit() {
    var body = document.body;
    if (!body) return;
    if (!${scaleViewport}) {
      body.style.zoom = '1';
      var overflow = body.scrollWidth / ${availableWidth};
      body.style.zoom = String(overflow > 1.02 ? 1 / overflow : 1);
      return;
    }
    var width = Math.max(document.documentElement.scrollWidth, body.scrollWidth);
    if (width <= layoutWidth * 1.02) return;
    layoutWidth = width;
    viewport.setAttribute('content', 'width=' + width);
  }
  function report() {
    fit();
    var height = Math.ceil((document.documentElement.getBoundingClientRect().height * ${availableWidth}) / layoutWidth);
    window.ReactNativeWebView.postMessage(String(height));
  }
  var reportedScale = 1;
  var zoomTimer;
  function reportZoom() {
    var visible = window.visualViewport;
    var scale = (visible.scale * layoutWidth) / ${availableWidth};
    if (Math.abs(scale - reportedScale) < 0.01) return;
    reportedScale = scale;
    window.ReactNativeWebView.postMessage('${ZOOM_MESSAGE}' + scale + ':' + visible.pageTop * visible.scale);
  }
  window.visualViewport.addEventListener('resize', function () {
    clearTimeout(zoomTimer);
    zoomTimer = setTimeout(reportZoom, ${ZOOM_SETTLE_DELAY});
  });
  window.addEventListener('load', report);
  if (window.ResizeObserver) new ResizeObserver(report).observe(document.documentElement);
  report();
})();
true;
`;

interface HtmlBodyProps {
  html: string;
  allowRemoteContent: boolean;
  background?: string;
  collectRequested?: boolean;
  translatedTexts?: string[] | null;
  restoreRequested?: boolean;
  onTextsCollected?: (texts: string[]) => void;
  onZoomChange?: (zoomed: boolean) => void;
}

function HtmlBodyImpl({
  html,
  allowRemoteContent,
  background,
  collectRequested,
  translatedTexts,
  restoreRequested,
  onTextsCollected,
  onZoomChange,
}: HtmlBodyProps) {
  const { t } = useTranslation();
  const { dark } = useTheme();
  const base = dark ? PAGE.dark : PAGE.light;
  const page = useMemo(() => (background ? { ...base, background } : base), [base, background]);
  const [height, setHeight] = useState(INITIAL_HEIGHT);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(OWN_SIZE);
  const { height: windowHeight } = useWindowDimensions();
  const zoomed = zoom !== OWN_SIZE;
  const zoomedHeight = Math.min(height * zoom.scale - zoom.hiddenAbove, windowHeight);
  const webViewRef = useRef<ComponentRef<typeof WebView>>(null);
  const source = useMemo(() => ({ html: documentFor(html, allowRemoteContent, page) }), [html, allowRemoteContent, page]);
  const translationScript = useMemo(() => {
    if (collectRequested) return collectTextNodesScript(TRANSLATION_TEXTS_MESSAGE);
    if (translatedTexts) return applyTranslationsScript(translatedTexts);
    return restoreRequested ? restoreOriginalScript() : null;
  }, [collectRequested, translatedTexts, restoreRequested]);

  const injectTranslationScript = () => {
    if (translationScript) webViewRef.current?.injectJavaScript(translationScript);
  };

  useEffect(injectTranslationScript, [translationScript]);

  useEffect(() => {
    if (!zoomed) return;
    onZoomChange?.(true);
    return () => onZoomChange?.(false);
  }, [zoomed, onZoomChange]);

  const onMessage = (event: WebViewMessageEvent) => {
    const message = event.nativeEvent.data;
    if (message.startsWith(TRANSLATION_TEXTS_MESSAGE)) {
      onTextsCollected?.(parseCollectedTexts(message.slice(TRANSLATION_TEXTS_MESSAGE.length)));
      return;
    }
    if (message.startsWith(ZOOM_MESSAGE)) {
      setZoom(parseZoom(message));
      return;
    }
    if (refetchBrokenImage(message, allowRemoteContent, webViewRef)) return;
    const measured = Number(message);
    if (Number.isFinite(measured) && measured > 0) setHeight(measured);
  };

  const onLayout = (event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width));

  return (
    <View style={[styles.container, { height: Math.max(height, zoomedHeight), backgroundColor: page.background }]} onLayout={onLayout}>
      {width > 0 ? (
        <WebView
          ref={webViewRef}
          key={`${width}-${dark}`}
          source={source}
          originWhitelist={['*']}
          injectedJavaScript={fitAndMeasure(width, dark, Platform.OS === 'ios')}
          onMessage={onMessage}
          onLoadStart={() => setZoom(OWN_SIZE)}
          onLoadEnd={injectTranslationScript}
          onShouldStartLoadWithRequest={(request) => confirmLoadRequest(request, t)}
          scrollEnabled={false}
          nestedScrollEnabled={zoomed}
          bounces={false}
          allowFileAccess={false}
          allowsLinkPreview={false}
          javaScriptCanOpenWindowsAutomatically={false}
          setSupportMultipleWindows={false}
          cacheEnabled={false}
          incognito
          scalesPageToFit={false}
          setBuiltInZoomControls
          setDisplayZoomControls={false}
          style={[styles.webView, { backgroundColor: page.background }]}
        />
      ) : null}
    </View>
  );
}

export const HtmlBody = memo(HtmlBodyImpl);

const styles = StyleSheet.create({
  container: { width: '100%', borderRadius: 10, overflow: 'hidden' },
  webView: { flex: 1 },
});
