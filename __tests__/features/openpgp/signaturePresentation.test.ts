import { presentSignature } from '@/features/openpgp/signaturePresentation';

import type { SignatureStatus, VerifyReply } from '../../../modules/openpgp';

const result = (status: SignatureStatus, senderMismatch = false, screen: string | null = null): VerifyReply => ({
  kind: 'result',
  status,
  senderMismatch,
  keyId: '0123456789ABCDEF',
  userId: 'Alice <alice@example.com>',
  screen,
});

describe('presentSignature', () => {
  it('only reassures for a good signature with a confirmed key from the sender', () => {
    expect(presentSignature(result('confirmed'))).toEqual({ title: 'openpgp.verified', tone: 'good' });
    expect(presentSignature(result('unconfirmed')).tone).toBe('neutral');
  });

  it('warns when the key does not belong to the sender', () => {
    expect(presentSignature(result('confirmed', true))).toEqual({ title: 'openpgp.senderMismatch', tone: 'warning' });
    expect(presentSignature(result('unconfirmed', true)).tone).toBe('warning');
  });

  it.each(['revoked', 'expired', 'insecure', 'invalid'] as const)('warns about a %s signature', (status) => {
    expect(presentSignature(result(status))).toEqual({ title: `openpgp.${status}`, tone: 'warning' });
  });

  it('warns about a status it does not know', () => {
    expect(presentSignature(result('surprise' as SignatureStatus)).tone).toBe('warning');
  });

  it('offers the provider screen to get a missing key or to give permission', () => {
    expect(presentSignature(result('keyMissing', false, 's1')).action).toEqual({ label: 'openpgp.getKey', screen: 's1' });
    expect(presentSignature({ kind: 'interaction', screen: 's2' }).action).toEqual({ label: 'openpgp.allow', screen: 's2' });
    expect(presentSignature(result('keyMissing')).action).toBeUndefined();
  });
});
