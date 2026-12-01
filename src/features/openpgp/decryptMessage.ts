import { Directory } from 'expo-file-system';

import { attachmentsDirectory, decryptedDirectory, mailCore } from '@/core/mailCore';
import { fileUri } from '@/features/attachments/openAttachment';

import { openPgp, type DecryptReply } from '../../../modules/openpgp';

/** A password screen can follow a permission screen, but not forever. */
const MAX_SCREENS = 3;

let previous: Promise<unknown> = Promise.resolve();

/**
 * Downloads an encrypted message and has the provider decrypt it, showing its screens as needed.
 * Messages are decrypted one at a time: the provider can only show one screen.
 *
 * Returns null if the user left a screen without completing it, or if `wanted` said no.
 */
export function decryptMessage(emailId: string, provider: string, sender: string, wanted: () => boolean): Promise<DecryptReply | null> {
  const next = previous.catch(() => undefined).then(() => (wanted() ? decryptNow(emailId, provider, sender) : null));
  previous = next;
  return next;
}

async function decryptNow(emailId: string, provider: string, sender: string): Promise<DecryptReply | null> {
  let answered: string | null = null;
  for (let screens = 0; ; screens++) {
    // downloaded again for every try: the module deletes it once read
    const path = await mailCore().saveEncryptedPart(emailId, attachmentsDirectory());
    const reply: DecryptReply = await openPgp!.decrypt(provider, path, sender, answered);
    if (reply.kind !== 'interaction' || !reply.screen || screens === MAX_SCREENS) return reply;
    if (!(await openPgp!.openProviderScreen(reply.screen))) return null;
    answered = reply.screen;
  }
}

/** Removes attachments of decrypted messages which were written to open them. */
export function forgetDecryptedFiles(): void {
  try {
    const directory = new Directory(fileUri(decryptedDirectory()));
    if (directory.exists) directory.delete();
  } catch {
    // an open viewer may still hold a file: the next message cleans up
  }
}
