import { Platform, StyleSheet, View } from 'react-native';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { UntrustedCertificate } from '@openmailbox/mail-core';

import { Button, Sheet, Typography } from '@/ui/components';
import { formatFullDate } from '@/utils/dates';

import { formatFingerprint } from '../certificateTrust';

interface CertificateSheetProps {
  untrusted: UntrustedCertificate | null;
  onTrust: () => void;
  onCancel: () => void;
}

function CertificateField({ label, text, monospace = false }: { label: string; text?: string; monospace?: boolean }) {
  const { colors } = useTheme();
  if (!text) return null;
  return (
    <View style={styles.field}>
      <Typography variant="caption" color={colors.textSecondary}>
        {label}
      </Typography>
      <Typography variant="body1" weight="400" selectable style={monospace ? styles.monospace : undefined}>
        {text}
      </Typography>
    </View>
  );
}

export function CertificateSheet({ untrusted, onTrust, onCancel }: CertificateSheetProps) {
  const { t } = useTranslation();
  const { colors, radius } = useTheme();
  if (!untrusted) return null;
  const { certificate, previouslyTrusted } = untrusted;
  const serverAddress = `${untrusted.host}:${untrusted.port}`;
  const formatDate = (timestamp?: number) => (timestamp === undefined ? undefined : formatFullDate(timestamp));

  return (
    <Sheet
      visible
      onClose={onCancel}
      title={t(previouslyTrusted ? 'certificateTrust.changedTitle' : 'certificateTrust.title')}
      footer={
        <>
          <Button size="large" title={t('certificateTrust.cancel')} onPress={onCancel} />
          <Button size="large" variant="secondary" title={t('certificateTrust.trust')} onPress={onTrust} />
        </>
      }
    >
      <Typography variant="body1" weight="400">
        {t(previouslyTrusted ? 'certificateTrust.changedBody' : 'certificateTrust.body', { host: serverAddress })}
      </Typography>
      <View style={[styles.details, { backgroundColor: colors.surface, borderRadius: radius.md }]}>
        <CertificateField label={t('certificateTrust.fingerprint')} text={formatFingerprint(certificate.sha256)} monospace />
        <CertificateField label={t('certificateTrust.issuedTo')} text={certificate.subject} />
        <CertificateField label={t('certificateTrust.issuedBy')} text={certificate.issuer} />
        <CertificateField label={t('certificateTrust.validFrom')} text={formatDate(certificate.notBefore)} />
        <CertificateField label={t('certificateTrust.validUntil')} text={formatDate(certificate.notAfter)} />
      </View>
      <Typography variant="caption" color={colors.textSecondary}>
        {t('certificateTrust.warning')}
      </Typography>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  details: { padding: 16, gap: 12 },
  field: { gap: 2 },
  monospace: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 15 },
});
