import { useEffect, useRef, useState } from 'react';
import type { RenderedBody } from '@openmailbox/mail-core';

import { attachmentsDirectory, mailCore } from '@/core/mailCore';
import type { ComposerAttachment } from '@/features/composer/attachments';
import { useSettingsStore } from '@/stores/settingsStore';

import { openPgp } from '../../../modules/openpgp';

import { decryptMessage } from './decryptMessage';

export interface EncryptedDraft {
  body: RenderedBody;
  attachments: ComposerAttachment[];
  /** The real subject, if it was encrypted too. */
  subject: string | undefined;
}

/**
 * Decrypts an encrypted draft so that it can be edited. `onFailure` must leave the composer:
 * saving an empty composer over the draft would destroy it.
 */
export function useEncryptedDraft(emailId: string | undefined, sender: string, onFailure: () => void): EncryptedDraft | null {
  const provider = useSettingsStore((state) => state.openPgpProvider);
  const [draft, setDraft] = useState<EncryptedDraft | null>(null);
  const started = useRef(false);
  const shown = useRef(true);

  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  useEffect(() => {
    if (!emailId || started.current) return;
    started.current = true;

    const decrypt = async () => {
      if (!openPgp || provider === '') return null;
      const reply = await decryptMessage(emailId, provider, sender, () => shown.current);
      if (reply?.kind !== 'decrypted') return null;
      const mime = new Uint8Array(reply.data).slice().buffer;
      const body = await mailCore().renderDecrypted(mime);
      const attachments = await Promise.all(
        body.attachments.map(async (attachment) => ({
          // plain text on disk, like any attachment picked for a message
          path: await mailCore().saveDecryptedAttachment(mime, attachment.index, attachmentsDirectory()),
          filename: attachment.filename,
          mimeType: attachment.mimeType,
          size: attachment.size,
        })),
      );
      return { body, attachments, subject: mailCore().protectedSubject(mime) };
    };

    decrypt()
      .catch(() => null)
      .then((decrypted) => {
        if (!shown.current) return;
        if (decrypted) setDraft(decrypted);
        else onFailure();
      });
  }, [emailId, sender, provider, onFailure]);

  return draft;
}
