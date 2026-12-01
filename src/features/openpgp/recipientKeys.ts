import { openPgp, type RecipientKeysReply } from '../../../modules/openpgp';

import { keyUserIds, namesAddress } from './keyUserIds';
import { inTurn, withScreens } from './providerScreens';

export interface RecipientKey {
  address: string;
  keyIds: string[];
  /** Who the key says it belongs to. */
  owner: string;
  /** A chosen key has no user id with this address. */
  mismatch: boolean;
}

async function describe(provider: string, address: string, keyIds: string[]): Promise<RecipientKey> {
  let owner = '';
  let mismatch = false;
  for (const keyId of keyIds) {
    const reply = await inTurn(() => openPgp!.publicKey(provider, keyId));
    const userIds = reply.kind === 'publicKey' ? keyUserIds(new Uint8Array(reply.data)) : [];
    const matching = userIds.find((userId) => namesAddress(userId, address));
    // a key which can't be read counts as someone else's: better to warn
    if (!matching) mismatch = true;
    // name the stranger if there is one, else the matching user id
    if (!matching) owner = userIds[0] ?? `0x${keyId}`;
    else if (!owner) owner = matching;
  }
  return { address, keyIds, owner, mismatch };
}

const keysOf = (reply: RecipientKeysReply | null) => (reply?.kind === 'keys' && reply.keyIds.length > 0 ? reply.keyIds : null);

/** The key the provider has for an address, without showing anything. Null if it would have to ask. */
export async function findRecipientKey(provider: string, address: string): Promise<RecipientKey | null> {
  const keyIds = keysOf(await inTurn(() => openPgp!.recipientKeys(provider, address, null)));
  return keyIds ? describe(provider, address, keyIds) : null;
}

/** Like `findRecipientKey`, but lets the user pick a key in the provider when it asks to. */
export async function chooseRecipientKey(provider: string, address: string): Promise<RecipientKey | null> {
  const keyIds = keysOf(await withScreens((answered) => openPgp!.recipientKeys(provider, address, answered)));
  return keyIds ? describe(provider, address, keyIds) : null;
}
