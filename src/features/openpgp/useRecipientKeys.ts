import { useEffect, useRef, useState } from 'react';

import { useSettingsStore } from '@/stores/settingsStore';

import { openPgp } from '../../../modules/openpgp';

import { chooseRecipientKey, findRecipientKey, type RecipientKey } from './recipientKeys';

/** Undefined while looking, null when no key was found. */
export type Found = RecipientKey | null | undefined;

/** The keys of the recipients of the message being written. */
export function useRecipientKeys(addresses: string[]) {
  const provider = useSettingsStore((state) => state.openPgpProvider);
  const [found, setFound] = useState<Record<string, Found>>({});
  // picked by hand in this composer: the provider doesn't remember such a choice
  const chosen = useRef<Record<string, RecipientKey>>({});
  const asked = useRef(new Set<string>());
  const available = Boolean(openPgp) && provider !== '';
  const list = [...new Set(addresses.map((address) => address.toLowerCase()))];

  useEffect(() => {
    if (!available) return;
    for (const address of list) {
      if (asked.current.has(address)) continue;
      asked.current.add(address);
      findRecipientKey(provider, address)
        .catch(() => null)
        .then((key) => setFound((current) => ({ ...current, [address]: chosen.current[address] ?? key })));
    }
  }, [available, provider, list.join(' ')]);

  const choose = async (address: string): Promise<RecipientKey | null> => {
    const key = await chooseRecipientKey(provider, address);
    if (key) {
      chosen.current[address.toLowerCase()] = key;
      setFound((current) => ({ ...current, [address.toLowerCase()]: key }));
    }
    return key;
  };

  return {
    recipients: list.map((address) => ({ address, key: found[address] })),
    everyoneHasKey: list.length > 0 && list.every((address) => found[address] && !found[address]!.mismatch),
    choose,
    /**
     * A key for each address, looked up again and asked for where missing.
     * Null if the user didn't choose one: then nothing must be sent.
     */
    forSending: async (to: string[]): Promise<RecipientKey[] | null> => {
      const keys: RecipientKey[] = [];
      for (const address of new Set(to.map((value) => value.toLowerCase()))) {
        const key = chosen.current[address] ?? (await findRecipientKey(provider, address)) ?? (await choose(address));
        if (!key) return null;
        keys.push(key);
      }
      return keys;
    },
  };
}
