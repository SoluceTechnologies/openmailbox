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
  onError: (message: string | null) => void;
}

export function CertificateReviewRow({ accountId, untrusted, onError }: CertificateReviewRowProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [reviewing, setReviewing] = useState(false);
  const [trusting, setTrusting] = useState(false);

  const trust = async () => {
    setReviewing(false);
    setTrusting(true);
    try {
      await mailCore().trustCertificate(accountId, untrusted.server, untrusted.certificate.sha256);
      const stored = useSyncStore.getState().untrustedCertificates[accountId];
      const storedIsTheTrustedOne = stored?.server === untrusted.server && stored.certificate.sha256 === untrusted.certificate.sha256;
      if (storedIsTheTrustedOne) useSyncStore.getState().forgetUntrustedCertificate(accountId);
      onError(null);
    } catch (failure) {
      onError(describeCoreError(failure, t));
    } finally {
      setTrusting(false);
    }
  };

  return (
    <>
      <ListRow
        title={t('accounts.reviewCertificate')}
        leading={<ShieldAlert size={20} color={colors.danger} />}
        chevron={false}
        disabled={trusting}
        onPress={() => setReviewing(true)}
      />
      <CertificateSheet untrusted={reviewing ? untrusted : null} onTrust={trust} onCancel={() => setReviewing(false)} />
    </>
  );
}
