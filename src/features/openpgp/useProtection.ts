import { useState } from 'react';

import { useSettingsStore } from '@/stores/settingsStore';

import { openPgp } from '../../../modules/openpgp';

import type { ProtectOptions } from './protect';
import { selectKey } from './selectKey';

/**
 * Whether the message being written gets signed or encrypted, and with which key.
 *
 * `answersEncrypted` turns encryption on by default, for replies to and drafts of encrypted mail.
 */
export function useProtection(address: string, answersEncrypted: boolean) {
  const provider = useSettingsStore((state) => state.openPgpProvider);
  const key = useSettingsStore((state) => state.openPgpKeys[address.toLowerCase()]);
  const setKey = useSettingsStore((state) => state.setOpenPgpKey);
  const hideSubject = useSettingsStore((state) => state.openPgpEncryptSubject);
  const [signChoice, setSignChoice] = useState<boolean>();
  const [encryptChoice, setEncryptChoice] = useState<boolean>();

  const available = Boolean(openPgp) && provider !== '';
  const encrypt = available && (encryptChoice ?? answersEncrypted);
  // encrypted mail is signed too unless switched off: encryption alone doesn't say who wrote it
  const sign = available && (signChoice ?? (encrypt || (key?.signByDefault ?? false)));

  /** The sender's key, asking for it if none was chosen yet. Null if the user didn't choose. */
  const ownKey = async (): Promise<string | null> => {
    if (key) return key.keyId;
    const keyId = await selectKey(provider, address);
    if (keyId) setKey(address, { keyId, signByDefault: false });
    return keyId;
  };

  return {
    available,
    sign,
    encrypt,
    hideSubject,
    toggleSign: () => setSignChoice(!sign),
    toggleEncrypt: () => {
      setEncryptChoice(!encrypt);
      // switching encryption on brings signing with it, even if it was switched off before
      if (!encrypt) setSignChoice(undefined);
    },
    ownKey,
    /** What to protect with, or null if the user didn't choose a key. */
    options: async (): Promise<Omit<ProtectOptions, 'recipientKeyIds'> | null> => {
      const keyId = await ownKey();
      return keyId ? { provider, keyId, sign, encrypt, hideSubject } : null;
    },
  };
}
