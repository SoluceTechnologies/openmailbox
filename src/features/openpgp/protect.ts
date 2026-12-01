import { Protection, type Draft, type PreparedMessage } from '@openmailbox/mail-core';

import { mailCore } from '@/core/mailCore';

import { openPgp, type PendingReply } from '../../../modules/openpgp';

import { withScreens } from './providerScreens';

export interface ProtectOptions {
  provider: string;
  /** The sender's own key. */
  keyId: string;
  sign: boolean;
  encrypt: boolean;
  /** Encrypt the subject too. Only means something when encrypting. */
  hideSubject: boolean;
  /** Keys of everyone else who must be able to read an encrypted message. */
  recipientKeyIds: string[];
}

const bytes = (data: Uint8Array): ArrayBuffer => new Uint8Array(data).slice().buffer;

function failure(reply: PendingReply): Error {
  return new Error(reply.kind === 'error' && reply.message ? reply.message : 'The OpenPGP app could not do this');
}

async function encryptTo(prepared: PreparedMessage, options: ProtectOptions, sign: boolean, recipientKeyIds: string[]) {
  const content = new Uint8Array(prepared.content);
  const reply = await withScreens((answered) =>
    openPgp!.encrypt(options.provider, content, options.keyId, sign, recipientKeyIds, answered),
  );
  if (!reply || reply.kind === 'interaction') return null;
  if (reply.kind !== 'encrypted') throw failure(reply);
  return bytes(reply.data);
}

async function protect(prepared: PreparedMessage, options: ProtectOptions): Promise<Protection | null> {
  if (options.encrypt) {
    // without recipient keys only the sender could read the message
    if (options.recipientKeyIds.length === 0) throw new Error('No key for the recipients');
    const encrypted = await encryptTo(prepared, options, options.sign, options.recipientKeyIds);
    return encrypted ? new Protection.Encrypted({ encrypted }) : null;
  }
  const content = new Uint8Array(prepared.content);
  const reply = await withScreens((answered) => openPgp!.sign(options.provider, content, options.keyId, answered));
  if (!reply || reply.kind === 'interaction') return null;
  if (reply.kind !== 'signed') throw failure(reply);
  return new Protection.Signed({ signature: bytes(reply.signature), micalg: reply.micalg });
}

/**
 * Sends signed and/or encrypted. Nothing is sent unless that worked: there is no unprotected fallback.
 *
 * Returns false if the user backed out of a provider screen.
 */
export async function sendProtected(draft: Draft, options: ProtectOptions): Promise<boolean> {
  const prepared = await mailCore().prepareProtected(draft, false, options.encrypt && options.hideSubject);
  const protection = await protect(prepared, options);
  if (!protection) return false;
  await mailCore().sendProtected(draft, prepared, protection);
  return true;
}

/** Saves a draft encrypted to the sender's own key only, so the server never sees its text. */
export async function saveEncryptedDraft(draft: Draft, options: Omit<ProtectOptions, 'recipientKeyIds'>): Promise<boolean> {
  const prepared = await mailCore().prepareProtected(draft, true, options.hideSubject);
  const encrypted = await encryptTo(prepared, { ...options, recipientKeyIds: [] }, false, []);
  if (!encrypted) return false;
  await mailCore().saveEncryptedDraft(draft, prepared, encrypted);
  return true;
}
