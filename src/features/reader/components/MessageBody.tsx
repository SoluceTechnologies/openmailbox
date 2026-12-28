import { memo, useMemo, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Contact, File, FileArchive, FileImage, FileJson, FileMusic, FileSpreadsheet, FileText, FileVideoCamera, ImageOff, Mail, type LucideIcon } from 'lucide-react-native';
import type { Attachment } from '@openmailbox/mail-core';

import { useBody } from '@/core/hooks';
import { describeCoreError } from '@/features/accounts/coreErrors';
import { AttachmentStack } from '@/features/attachments/AttachmentStack';
import { openAttachment } from '@/features/attachments/openAttachment';
import { useSettingsStore } from '@/stores/settingsStore';
import { splitLinks } from '@/utils/links';
import { formatSize } from '@/utils/sizes';
import { Button, Spinner, Typography } from '@/ui/components';

import { TranslationHost } from '../../../../modules/mail-translate';
import { confirmOpenLink } from '../openLink';
import { useMessageTranslation } from '../useMessageTranslation';
import { InviteCard, useInvite, withOneCalendarFile } from '@/features/invites/InviteCard';

import { HtmlBody } from './HtmlBody';
import { TranslateBanner } from './TranslateBanner';
import { UnsubscribeBanner } from './UnsubscribeBanner';

function attachmentIcon(mimeType: string): LucideIcon {
  if (mimeType === 'message/rfc822') return Mail;
  if (mimeType.includes('vcard')) return Contact;
  if (mimeType.startsWith('image/')) return FileImage;
  if (mimeType.startsWith('audio/')) return FileMusic;
  if (mimeType.startsWith('video/')) return FileVideoCamera;
  if (mimeType === 'application/json') return FileJson;
  if (mimeType === 'application/pdf' || mimeType.startsWith('text/') || mimeType.includes('word')) return FileText;
  if (mimeType.includes('sheet') || mimeType.includes('excel') || mimeType === 'text/csv') return FileSpreadsheet;
  if (mimeType.includes('zip') || mimeType.includes('compressed') || mimeType.includes('tnef')) return FileArchive;
  return File;
}

export function AttachmentChip({ attachment, onOpen }: { attachment: Attachment; onOpen: () => Promise<void> }) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const [opening, setOpening] = useState(false);
  const Icon = attachmentIcon(attachment.mimeType);

  const open = async () => {
    setOpening(true);
    try {
      await onOpen();
    } catch {
      Alert.alert(t('reader.attachmentFailed'));
    } finally {
      setOpening(false);
    }
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('reader.openAttachment', { name: attachment.filename })}
      accessibilityState={{ busy: opening }}
      onPress={open}
      disabled={opening}
      style={({ pressed }) => [
        styles.attachment,
        { backgroundColor: pressed ? colors.border : colors.surface, borderColor: colors.border },
      ]}
    >
      {opening ? <Spinner size="small" /> : <Icon size={22} color={colors.primary} />}
      <View style={styles.attachmentText}>
        <Typography variant="body2" numberOfLines={1}>
          {attachment.filename}
        </Typography>
        <Typography variant="caption" color="secondary">
          {formatSize(attachment.size, t)}
        </Typography>
      </View>
    </Pressable>
  );
}

export function BodyContent({
  html,
  text,
  hasRemoteContent,
  attachments,
  onOpen,
  zoomed,
  onCloseZoom,
}: {
  html?: string;
  text: string;
  hasRemoteContent: boolean;
  attachments: Attachment[];
  onOpen: (attachment: Attachment) => Promise<void>;
  zoomed?: boolean;
  onCloseZoom?: () => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const loadRemoteImagesByDefault = useSettingsStore((state) => state.loadRemoteImages);
  const [remoteAllowed, setRemoteAllowed] = useState(loadRemoteImagesByDefault);
  const translation = useMessageTranslation({ html, text });
  const { offer, textsToTranslate } = translation;
  const shownText = (!html && translation.translatedTexts?.join('')) || text;
  const segments = useMemo(() => splitLinks(shownText), [shownText]);

  return (
    <>
      {offer ? (
        <TranslateBanner
          offer={offer}
          state={translation.state}
          onTranslate={translation.translate}
          onShowOriginal={translation.showOriginal}
        />
      ) : null}
      {offer?.targetLanguage && textsToTranslate ? (
        <TranslationHost
          source={offer.sourceLanguage}
          target={offer.targetLanguage}
          texts={textsToTranslate}
          onTranslated={translation.onTranslated}
          onPrepared={translation.onTranslationPrepared}
          onFailed={translation.onTranslationFailed}
        />
      ) : null}
      {html && hasRemoteContent && !remoteAllowed ? (
        <Pressable onPress={() => setRemoteAllowed(true)} style={[styles.remoteBanner, { backgroundColor: colors.surface }]}>
          <ImageOff size={16} color={colors.textSecondary} />
          <Typography variant="caption" color="secondary" style={styles.flex}>
            {t('reader.remoteContentBlocked')}
          </Typography>
          <Typography variant="caption" color="primary" weight="600">
            {t('reader.loadRemoteContent')}
          </Typography>
        </Pressable>
      ) : null}
      {html ? (
        <HtmlBody
          html={html}
          allowRemoteContent={remoteAllowed}
          collectRequested={translation.collectRequested}
          translatedTexts={translation.translatedTexts}
          restoreRequested={translation.restoreRequested}
          onTextsCollected={translation.onTextsCollected}
          zoomed={zoomed}
          onCloseZoom={onCloseZoom}
        />
      ) : shownText.trim() ? (
        <Typography variant="body1" weight="400" selectable style={styles.text}>
          {segments.map((segment, index) =>
            segment.url ? (
              <Typography key={index} variant="body1" weight="400" color="primary" onPress={() => confirmOpenLink(segment.url!, t)}>
                {segment.text}
              </Typography>
            ) : (
              segment.text
            ),
          )}
        </Typography>
      ) : null}
      {attachments.length > 0 ? (
        <AttachmentStack count={attachments.length} background={colors.card}>
          {attachments.map((attachment) => (
            <AttachmentChip key={attachment.index} attachment={attachment} onOpen={() => onOpen(attachment)} />
          ))}
        </AttachmentStack>
      ) : null}
    </>
  );
}

interface MessageBodyProps {
  emailId: string;
  accountId?: string;
  zoomed?: boolean;
  onCloseZoom?: () => void;
}

function MessageBodyImpl({ emailId, accountId, zoomed, onCloseZoom }: MessageBodyProps) {
  const { t } = useTranslation();
  const body = useBody(emailId);
  const { invite, senders } = useInvite(body.data?.calendar, accountId);

  if (body.isLoading) return <Spinner style={styles.loading} />;
  if (body.isError || !body.data) {
    return (
      <View style={styles.error}>
        <Typography color="secondary">{t('reader.loadFailed')}</Typography>
        {body.error ? (
          <Typography variant="caption" color="secondary" align="center">
            {describeCoreError(body.error, t)}
          </Typography>
        ) : null}
        <Button variant="link" title={t('common.retry')} onPress={() => body.refetch()} />
      </View>
    );
  }

  const { html, text, hasRemoteContent, unsubscribe, calendar } = body.data;
  const attachments = invite ? withOneCalendarFile(body.data.attachments) : body.data.attachments;
  return (
    <View style={styles.body}>
      {invite && calendar && accountId ? (
        <InviteCard emailId={emailId} accountId={accountId} source={calendar} invite={invite} senders={senders} />
      ) : null}
      {unsubscribe ? <UnsubscribeBanner emailId={emailId} list={unsubscribe} /> : null}
      <BodyContent
        html={html}
        text={text}
        hasRemoteContent={hasRemoteContent}
        attachments={attachments}
        onOpen={(attachment) => openAttachment(emailId, attachment)}
        zoomed={zoomed}
        onCloseZoom={onCloseZoom}
      />
    </View>
  );
}

export const MessageBody = memo(MessageBodyImpl);

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { gap: 12, paddingHorizontal: 16 },
  loading: { marginVertical: 24 },
  error: { alignItems: 'center', paddingVertical: 16, paddingHorizontal: 16, gap: 4 },
  text: { fontSize: 16, lineHeight: 23 },
  remoteBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 10 },
  attachment: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth },
  attachmentText: { flex: 1 },
});
