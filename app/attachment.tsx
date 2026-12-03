import { useState } from 'react';
import { Image, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import * as Sharing from 'expo-sharing';
import { File } from 'expo-file-system';
import { Share, X } from 'lucide-react-native';
import WebView from 'react-native-webview';
import { useVideoPlayer, VideoView } from 'expo-video';

import { escapeHtml } from '@/features/composer/prefill';
import { IconButton, Typography, ViewContainer } from '@/ui/components';
import { NATIVE_CHROME } from '@/ui/nativeChrome';
import { goBack } from '@/utils/navigation';

const SVG = 'image/svg+xml';
const MEDIA = /^(audio|video)\//;

function MediaPlayer({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri);
  return <VideoView player={player} nativeControls contentFit="contain" allowsPictureInPicture={false} style={styles.flex} />;
}

function needsPage(mimeType: string): boolean {
  return mimeType === SVG || mimeType === 'application/json' || (mimeType.startsWith('text/') && mimeType !== 'text/html');
}

function viewerPage(uri: string, mimeType: string, colors: { background: string; text: string }): string {
  const page = new File(`${uri}.view.html`);
  try {
    const content = mimeType === SVG ? `<img src="${uri}">` : `<pre>${escapeHtml(new File(uri).textSync())}</pre>`;
    page.write(
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>` +
        (mimeType === SVG ? '' : `html{background:${colors.background};color:${colors.text}}`) +
        'html,body{margin:0;height:100%}body{display:flex;align-items:center;justify-content:center}' +
        'img{width:100%;max-height:100%;object-fit:contain}' +
        'pre{align-self:flex-start;box-sizing:border-box;width:100%;margin:0;padding:12px 16px;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.4 ui-monospace,monospace}' +
        `</style></head><body>${content}</body></html>`,
    );
    return page.uri;
  } catch {
    return uri;
  }
}

export default function AttachmentScreen() {
  const { uri, name, mimeType } = useLocalSearchParams<{ uri: string; name: string; mimeType: string }>();
  const { t } = useTranslation();
  const { colors } = useTheme();
  const directory = uri.slice(0, uri.lastIndexOf('/') + 1);
  const share = () => Sharing.shareAsync(uri, { mimeType, dialogTitle: name }).catch(() => undefined);
  const [source] = useState(() => ({ uri: needsPage(mimeType) ? viewerPage(uri, mimeType, colors) : uri }));
  const textPage = needsPage(mimeType) && mimeType !== SVG;

  const viewer = MEDIA.test(mimeType) ? (
    <MediaPlayer uri={uri} />
  ) : mimeType.startsWith('image/') && mimeType !== SVG ? (
    <ScrollView maximumZoomScale={4} centerContent style={styles.flex} contentContainerStyle={styles.flex}>
      <Image source={{ uri }} resizeMode="contain" accessibilityLabel={name} style={styles.flex} />
    </ScrollView>
  ) : (
    <WebView
      source={source}
      originWhitelist={['file://*']}
      allowingReadAccessToURL={directory}
      allowFileAccess
      javaScriptEnabled={false}
      contentInsetAdjustmentBehavior="automatic"
      style={[styles.flex, textPage && { backgroundColor: colors.background }]}
    />
  );

  if (NATIVE_CHROME) {
    return (
      <>
        {viewer}
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button icon="xmark" accessibilityLabel={t('common.close')} onPress={goBack} />
        </Stack.Toolbar>
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon="square.and.arrow.up" accessibilityLabel={t('reader.share')} onPress={share} />
        </Stack.Toolbar>
      </>
    );
  }

  return (
    <ViewContainer>
      <SafeAreaView edges={['top', 'bottom']} style={styles.flex}>
        <View style={[styles.toolbar, { borderBottomColor: colors.border }]}>
          <IconButton round size={40} accessibilityLabel={t('common.close')} onPress={goBack}>
            <X size={20} color={colors.text} />
          </IconButton>
          <Typography weight="600" numberOfLines={1} style={styles.title}>
            {name}
          </Typography>
          <IconButton round size={40} accessibilityLabel={t('reader.share')} onPress={share}>
            <Share size={20} color={colors.primary} />
          </IconButton>
        </View>
        {viewer}
      </SafeAreaView>
    </ViewContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { flex: 1, textAlign: 'center' },
});
