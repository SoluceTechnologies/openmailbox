import { useMemo, useRef, type ComponentRef, type ReactNode } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import WebView from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react-native';

import { MAILTO } from '@/features/composer/prefill';
import { IconButton } from '@/ui/components';

import { DARKEN_SCRIPT, refetchBrokenImage, REPORT_BROKEN_IMAGES } from '../bodyScripts';
import { confirmLoadRequest } from '../openLink';
import { documentFor, type PAGE } from '../readerPage';
import { applyTranslationsScript } from '../translationScript';

const zoomScript = (dark: boolean) => `
(function () {
  ${DARKEN_SCRIPT}
  if (${dark}) darken();
  ${REPORT_BROKEN_IMAGES}
})();
true;
`;

interface HtmlZoomViewerProps {
  html: string;
  allowRemoteContent: boolean;
  page: (typeof PAGE)['light'];
  dark: boolean;
  translatedTexts?: string[] | null;
  onClose: () => void;
}

export function HtmlZoomViewer({ html, allowRemoteContent, page, dark, translatedTexts, onClose }: HtmlZoomViewerProps) {
  const webViewRef = useRef<ComponentRef<typeof WebView>>(null);
  const { t } = useTranslation();
  const source = useMemo(() => ({ html: documentFor(html, allowRemoteContent, page, true) }), [html, allowRemoteContent, page]);

  const injectTranslation = () => {
    if (translatedTexts) webViewRef.current?.injectJavaScript(applyTranslationsScript(translatedTexts));
  };

  const onLoadRequest = (request: ShouldStartLoadRequest) => {
    if (request.isTopFrame !== false && MAILTO.test(request.url)) onClose();
    return confirmLoadRequest(request, t);
  };

  return (
    <Modal visible animationType="fade" supportedOrientations={['portrait', 'landscape']} onRequestClose={onClose}>
      <ZoomFrame background={page.background} onClose={onClose}>
        <WebView
          ref={webViewRef}
          key={`zoom-${dark}`}
          source={source}
          originWhitelist={['*']}
          injectedJavaScript={zoomScript(dark)}
          onMessage={(event) => refetchBrokenImage(event.nativeEvent.data, allowRemoteContent, webViewRef)}
          indicatorStyle={dark ? 'white' : 'black'}
          onLoadEnd={injectTranslation}
          onShouldStartLoadWithRequest={onLoadRequest}
          scrollEnabled
          bounces
          showsHorizontalScrollIndicator
          showsVerticalScrollIndicator
          allowFileAccess={false}
          allowsLinkPreview={false}
          javaScriptCanOpenWindowsAutomatically={false}
          setSupportMultipleWindows={false}
          cacheEnabled={false}
          incognito
          scalesPageToFit
          setBuiltInZoomControls
          setDisplayZoomControls={false}
          style={[styles.webView, { backgroundColor: page.background }]}
        />
      </ZoomFrame>
    </Modal>
  );
}

function ZoomFrame({ background, onClose, children }: { background: string; onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { top, bottom, left, right } = useSafeAreaInsets();
  return (
    <View style={[styles.modal, { backgroundColor: background, paddingTop: top, paddingBottom: bottom, paddingLeft: left, paddingRight: right }]}>
      <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
        <IconButton round glass size={44} accessibilityLabel={t('common.close')} onPress={onClose}>
          <X size={22} color={colors.text} />
        </IconButton>
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  webView: { flex: 1 },
  modal: { flex: 1 },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
