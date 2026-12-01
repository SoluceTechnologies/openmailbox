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

export type SignatureReply = Extract<VerifyReply, { kind: 'result' }>;

export type DecryptReply =
  | { kind: 'decrypted'; data: Uint8Array; signature: SignatureReply | null }
  | { kind: 'interaction'; screen: string | null }
  | { kind: 'error'; message: string | null }
  | { kind: 'unavailable' };

export type AccessReply = { kind: 'granted' } | { kind: 'interaction'; screen: string | null } | { kind: 'unavailable' };

interface OpenPgpModule {
  listProviders(): OpenPgpProvider[];
  checkAccess(provider: string): Promise<AccessReply>;
  verifyDetached(provider: string, contentPath: string, signaturePath: string, sender: string): Promise<VerifyReply>;
  decrypt(provider: string, path: string, sender: string, answered: string | null): Promise<DecryptReply>;
  openProviderScreen(screen: string): Promise<boolean>;
}

/** Android only: null on other platforms. */
export const openPgp = requireOptionalNativeModule<OpenPgpModule>('OpenPgp');
