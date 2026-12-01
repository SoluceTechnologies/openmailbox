import { useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react-native';
import type { Attachment, RenderedBody } from '@openmailbox/mail-core';

import { decryptedDirectory, mailCore } from '@/core/mailCore';
import { openDecryptedFile } from '@/features/attachments/openAttachment';
import { useDecryptedSubjectStore } from '@/stores/decryptedSubjectStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { Button, Spinner, Typography } from '@/ui/components';

import { openPgp, type SignatureReply } from '../../../modules/openpgp';

import { decryptMessage, forgetDecryptedFiles } from './decryptMessage';
import { presentSignature } from './signaturePresentation';

interface Plain {
  body: RenderedBody;
  mime: ArrayBuffer;
  signature: SignatureReply | null;
}

interface Props {
  emailId: string;
  sender: string;
  renderContent: (body: RenderedBody, onOpen: (attachment: Attachment) => Promise<void>) => ReactNode;
}

/**
 * An encrypted message. The decrypted text lives in this component's state and nowhere else,
 * so it is gone as soon as the message is closed.
 */
export function EncryptedMessage({ emailId, sender, renderContent }: Props) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const provider = useSettingsStore((state) => state.openPgpProvider);
  const [plain, setPlain] = useState<Plain | null>(null);
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const shown = useRef(true);
  const showSubject = useDecryptedSubjectStore((state) => state.show);

  useEffect(() => {
    shown.current = true;
    forgetDecryptedFiles();
    return () => {
      shown.current = false;
      forgetDecryptedFiles();
    };
  }, []);

  const decrypt = async () => {
    setWorking(true);
    setFailure(null);
    try {
      const reply = await decryptMessage(emailId, provider, sender, () => shown.current);
      if (reply?.kind === 'decrypted') {
        const mime = new Uint8Array(reply.data).slice().buffer;
        const body = await mailCore().renderDecrypted(mime);
        const subject = mailCore().protectedSubject(mime);
        if (shown.current) {
          setPlain({ body, mime, signature: reply.signature });
          if (subject !== undefined) showSubject(emailId, subject);
        }
      } else if (reply) {
        setFailure(reply.kind === 'unavailable' ? 'openpgp.unavailable' : 'openpgp.decryptFailed');
      }
    } catch {
      setFailure('openpgp.decryptFailed');
    } finally {
      if (shown.current) setWorking(false);
    }
  };

  const ready = Boolean(openPgp) && provider !== '';
  // opening the message is asking to read it. Only once: a dismissed password screen stays dismissed.
  const started = useRef(false);
  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    void decrypt();
  });

  const signature = plain?.signature ? presentSignature(plain.signature) : null;
  const signatureText = !plain
    ? null
    : signature
      ? t(signature.title)
      : // a signature made before encrypting, as its own MIME part, is not checked
        t(plain.body.pgpSigned ? 'openpgp.innerSignature' : 'openpgp.notSigned');
  // the same colours as the banner of a signed message
  const signatureColor = { good: colors.primary, neutral: colors.textSecondary, warning: colors.warning }[signature?.tone ?? 'neutral'];
  const signer = plain?.signature ? [plain.signature.userId, plain.signature.keyId].filter(Boolean).join('\n') : '';

  return (
    <>
      <View style={[styles.banner, { backgroundColor: colors.surface }]}>
        {working ? <Spinner size="small" /> : <Lock size={16} color={signature?.tone === 'warning' ? colors.warning : colors.primary} />}
        <View style={styles.text}>
          <Typography variant="caption" weight="600">
            {t(plain ? 'openpgp.decrypted' : 'openpgp.encrypted')}
          </Typography>
          {signatureText ? (
            <Typography variant="caption" weight="600" style={{ color: signatureColor }}>
              {signatureText}
            </Typography>
          ) : null}
          {signer ? (
            <Typography variant="caption" color="secondary" selectable>
              {signer}
            </Typography>
          ) : null}
          {failure ? (
            <Typography variant="caption" style={{ color: colors.warning }}>
              {t(failure)}
            </Typography>
          ) : null}
          {!ready ? (
            <Typography variant="caption" color="secondary">
              {t(openPgp ? 'openpgp.chooseProvider' : 'openpgp.notSupported')}
            </Typography>
          ) : null}
        </View>
      </View>
      {ready && !plain && !working ? <Button variant="link" title={t('openpgp.decrypt')} onPress={decrypt} /> : null}
      {plain
        ? renderContent(plain.body, async (attachment) => {
            const path = await mailCore().saveDecryptedAttachment(plain.mime, attachment.index, decryptedDirectory());
            await openDecryptedFile(path, attachment);
          })
        : null}
    </>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 10 },
  text: { flex: 1 },
});
