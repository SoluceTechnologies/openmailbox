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

/** Replies meaning there is no result yet, or never will be. */
export type PendingReply = { kind: 'interaction'; screen: string | null } | { kind: 'error'; message: string | null } | { kind: 'unavailable' };

export type KeyReply = { kind: 'key'; keyId: string } | PendingReply;
export type SignReply = { kind: 'signed'; signature: Uint8Array; micalg: string } | PendingReply;
export type EncryptReply = { kind: 'encrypted'; data: Uint8Array } | PendingReply;

export type RecipientKeysReply = { kind: 'keys'; keyIds: string[] } | PendingReply;
export type PublicKeyReply = { kind: 'publicKey'; data: Uint8Array } | PendingReply;

interface OpenPgpModule {
  listProviders(): OpenPgpProvider[];
  checkAccess(provider: string): Promise<AccessReply>;
  verifyDetached(provider: string, contentPath: string, signaturePath: string, sender: string): Promise<VerifyReply>;
  decrypt(provider: string, path: string, sender: string, answered: string | null): Promise<DecryptReply>;
  openProviderScreen(screen: string): Promise<boolean>;
  selectKey(provider: string, address: string, answered: string | null): Promise<KeyReply>;
  sign(provider: string, content: Uint8Array, keyId: string, answered: string | null): Promise<SignReply>;
  encrypt(
    provider: string,
    content: Uint8Array,
    keyId: string,
    sign: boolean,
    recipientKeyIds: string[],
    answered: string | null,
  ): Promise<EncryptReply>;
  recipientKeys(provider: string, address: string, answered: string | null): Promise<RecipientKeysReply>;
  publicKey(provider: string, keyId: string): Promise<PublicKeyReply>;
}

/** Android only: null on other platforms. */
export const openPgp = requireOptionalNativeModule<OpenPgpModule>('OpenPgp');
