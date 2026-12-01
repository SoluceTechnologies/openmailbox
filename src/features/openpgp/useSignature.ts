import { useQuery } from '@tanstack/react-query';

import { attachmentsDirectory, mailCore } from '@/core/mailCore';
import { queryKeys } from '@/core/queryClient';
import { useSettingsStore } from '@/stores/settingsStore';

import { openPgp, type VerifyReply } from '../../../modules/openpgp';

/**
 * Checks the signature of a message with the chosen provider.
 * The result is never stored: a key can be revoked or expire at any time.
 */
export function useSignature(emailId: string, sender: string) {
  const provider = useSettingsStore((state) => state.openPgpProvider);

  const check = useQuery({
    queryKey: queryKeys.signature(emailId, provider, sender),
    queryFn: async (): Promise<VerifyReply> => {
      const files = await mailCore().saveSignedParts(emailId, attachmentsDirectory());
      return openPgp!.verifyDetached(provider, files.contentPath, files.signaturePath, sender);
    },
    enabled: Boolean(openPgp) && provider !== '',
    staleTime: 0,
    gcTime: 60_000,
  });

  return { enabled: Boolean(openPgp) && provider !== '', check };
}
