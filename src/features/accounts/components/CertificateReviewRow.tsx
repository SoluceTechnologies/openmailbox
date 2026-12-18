import { useState } from 'react';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ShieldAlert } from 'lucide-react-native';
import type { UntrustedCertificate } from '@openmailbox/mail-core';

import { mailCore } from '@/core/mailCore';
import { useSyncStore } from '@/stores/syncStore';
import { ListRow } from '@/ui/components';

import { describeCoreError } from '../coreErrors';
import { CertificateSheet } from './CertificateSheet';

interface CertificateReviewRowProps {
  accountId: string;
  untrusted: UntrustedCertificate;
  onError: (message: string) => void;
}

export function CertificateReviewRow({ accountId, untrusted, onError }: CertificateReviewRowProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [reviewing, setReviewing] = useState(false);

  const trust = async () => {
    setReviewing(false);
    try {
      await mailCore().trustCertificate(accountId, untrusted.server, untrusted.certificate.sha256);
      useSyncStore.getState().forgetUntrustedCertificate(accountId);
    } catch (failure) {
      onError(describeCoreError(failure, t));
    }
  };

  return (
    <>
      <ListRow
        title={t('accounts.reviewCertificate')}
        leading={<ShieldAlert size={20} color={colors.danger} />}
        chevron={false}
        onPress={() => setReviewing(true)}
      />
      <CertificateSheet untrusted={reviewing ? untrusted : null} onTrust={trust} onCancel={() => setReviewing(false)} />
    </>
  );
}
