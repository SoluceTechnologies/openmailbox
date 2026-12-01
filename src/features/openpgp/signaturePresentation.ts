import type { VerifyReply } from '../../../modules/openpgp';

export type SignatureTone = 'good' | 'neutral' | 'warning';

export interface SignaturePresentation {
  title: string;
  tone: SignatureTone;
  /** Label of the button which opens the provider, if there is something to do there. */
  action?: { label: string; screen: string };
}

/** What to say about a reply. Only a good signature from the sender may look reassuring. */
export function presentSignature(reply: VerifyReply): SignaturePresentation {
  if (reply.kind === 'unavailable') return { title: 'openpgp.unavailable', tone: 'neutral' };
  if (reply.kind === 'error') return { title: 'openpgp.failed', tone: 'neutral' };
  if (reply.kind === 'interaction') {
    return {
      title: 'openpgp.needsPermission',
      tone: 'neutral',
      action: reply.screen ? { label: 'openpgp.allow', screen: reply.screen } : undefined,
    };
  }
  if (reply.status === 'keyMissing') {
    return {
      title: 'openpgp.keyMissing',
      tone: 'neutral',
      action: reply.screen ? { label: 'openpgp.getKey', screen: reply.screen } : undefined,
    };
  }
  if (reply.status === 'revoked') return { title: 'openpgp.revoked', tone: 'warning' };
  if (reply.status === 'expired') return { title: 'openpgp.expired', tone: 'warning' };
  if (reply.status === 'insecure') return { title: 'openpgp.insecure', tone: 'warning' };
  if (reply.status !== 'confirmed' && reply.status !== 'unconfirmed') return { title: 'openpgp.invalid', tone: 'warning' };
  if (reply.senderMismatch) return { title: 'openpgp.senderMismatch', tone: 'warning' };
  return reply.status === 'confirmed' ? { title: 'openpgp.verified', tone: 'good' } : { title: 'openpgp.unconfirmed', tone: 'neutral' };
}
