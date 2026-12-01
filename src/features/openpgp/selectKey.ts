import { openPgp } from '../../../modules/openpgp';

import { withScreens } from './providerScreens';

/** Lets the user pick, in the provider, the key for an address. Returns null if none was picked. */
export async function selectKey(provider: string, address: string): Promise<string | null> {
  const reply = await withScreens((answered) => openPgp!.selectKey(provider, address, answered));
  if (!reply || reply.kind === 'interaction') return null;
  if (reply.kind === 'key') return reply.keyId;
  throw new Error(reply.kind === 'error' && reply.message ? reply.message : 'OpenPGP app unavailable');
}
