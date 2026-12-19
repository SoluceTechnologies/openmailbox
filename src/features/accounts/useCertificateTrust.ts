import { useRef, useState } from 'react';
import { CoreError, type ServerKind, type UntrustedCertificate } from '@openmailbox/mail-core';

import { keepTrust, serverPinnedByCopy, trustEndpoints, type ServerEndpoints } from './certificateTrust';

interface CertificateTrustOptions {
  savedEndpoints: ServerEndpoints | null;
  editedEndpoints: ServerEndpoints | null;
  retry: () => Promise<void>;
}

export function useCertificateTrust({ savedEndpoints, editedEndpoints, retry }: CertificateTrustOptions) {
  const [untrusted, setUntrusted] = useState<UntrustedCertificate | null>(null);
  const trustedEndpoints = useRef(savedEndpoints);
  const serverPinnedWithoutReview = useRef<ServerKind | null>(null);

  const withTrustedCertificates = (endpoints: ServerEndpoints): ServerEndpoints => {
    const trusted = trustedEndpoints.current;
    if (!trusted) return { imap: endpoints.imap, smtp: endpoints.smtp };
    return { imap: keepTrust(trusted.imap, endpoints.imap), smtp: keepTrust(trusted.smtp, endpoints.smtp) };
  };

  const reviewFailure = (failure: unknown): boolean => {
    if (!CoreError.UntrustedCertificate.instanceOf(failure)) return false;
    const { certificate } = failure.inner;
    setUntrusted(certificate.server === serverPinnedWithoutReview.current ? { ...certificate, previouslyTrusted: false } : certificate);
    return true;
  };

  const trust = async () => {
    if (!untrusted || !editedEndpoints) return;
    const endpoints = withTrustedCertificates(editedEndpoints);
    const stillUnreviewed = serverPinnedWithoutReview.current === untrusted.server ? null : serverPinnedWithoutReview.current;
    serverPinnedWithoutReview.current = serverPinnedByCopy(endpoints, untrusted) ?? stillUnreviewed;
    trustedEndpoints.current = trustEndpoints(endpoints, untrusted);
    setUntrusted(null);
    await retry();
  };

  return { untrusted, withTrustedCertificates, reviewFailure, trust, cancel: () => setUntrusted(null) };
}
