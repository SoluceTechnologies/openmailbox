import { openPgp } from '../../../modules/openpgp';

/**
 * Asks the provider to let this app use it, showing its screen if needed, so that the question
 * doesn't come up later while reading mail. Returns whether access is granted.
 */
export async function requestAccess(provider: string): Promise<boolean> {
  try {
    const reply = await openPgp!.checkAccess(provider);
    if (reply.kind === 'granted') return true;
    if (reply.kind !== 'interaction' || !reply.screen) return false;
    return await openPgp!.openProviderScreen(reply.screen);
  } catch {
    return false;
  }
}
