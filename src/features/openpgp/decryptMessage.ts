import { Directory } from 'expo-file-system';

import { attachmentsDirectory, decryptedDirectory, mailCore } from '@/core/mailCore';
import { fileUri } from '@/features/attachments/openAttachment';

import { openPgp, type DecryptReply } from '../../../modules/openpgp';

import { withScreens } from './providerScreens';

/**
 * Downloads an encrypted message and has the provider decrypt it, showing its screens as needed.
 *
 * Returns null if the user left a screen without completing it, or if `wanted` said no.
 */
export function decryptMessage(emailId: string, provider: string, sender: string, wanted: () => boolean): Promise<DecryptReply | null> {
  return withScreens(async (answered) => {
    // downloaded again for every try: the module deletes it once read
    const path = await mailCore().saveEncryptedPart(emailId, attachmentsDirectory());
    return openPgp!.decrypt(provider, path, sender, answered);
  }, wanted);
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
