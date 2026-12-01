import { requireOptionalNativeModule } from 'expo';

export interface OpenPgpProvider {
  packageName: string;
  label: string;
}

export type SignatureStatus = 'confirmed' | 'unconfirmed' | 'keyMissing' | 'revoked' | 'expired' | 'insecure' | 'invalid';

/** `screen` identifies a provider screen which `openProviderScreen` can show. */
export type VerifyReply =
  | { kind: 'result'; status: SignatureStatus; senderMismatch: boolean; keyId: string | null; userId: string | null; screen: string | null }
  | { kind: 'interaction'; screen: string | null }
  | { kind: 'error'; message: string | null }
  | { kind: 'unavailable' };

interface OpenPgpModule {
  listProviders(): OpenPgpProvider[];
  verifyDetached(provider: string, contentPath: string, signaturePath: string, sender: string): Promise<VerifyReply>;
  openProviderScreen(screen: string): Promise<boolean>;
}

/** Android only: null on other platforms. */
export const openPgp = requireOptionalNativeModule<OpenPgpModule>('OpenPgp');
