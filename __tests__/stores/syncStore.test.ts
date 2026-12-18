import { SyncErrorKind, SyncStatus } from '@openmailbox/mail-core';

import { useSyncStore } from '@/stores/syncStore';

import { makeUntrustedCertificate } from '../helpers/fixtures';

describe('sync store', () => {
  it('tracks the status and password state of each account separately', () => {
    const { setStatus, setAuthRequired } = useSyncStore.getState();
    setStatus('account-1', new SyncStatus.Syncing());
    setStatus('account-2', new SyncStatus.Idle({ lastSyncedAt: 5 }));
    setAuthRequired('account-2', true);

    const state = useSyncStore.getState();
    expect(SyncStatus.Syncing.instanceOf(state.statuses['account-1'])).toBe(true);
    expect(SyncStatus.Idle.instanceOf(state.statuses['account-2'])).toBe(true);
    expect(state.authRequired).toEqual({ 'account-2': true });
  });

  it('keeps the certificate to review until the account syncs, it is trusted or the account goes', () => {
    const untrusted = makeUntrustedCertificate();
    const { setStatus, forgetUntrustedCertificate } = useSyncStore.getState();
    const storedCertificate = () => useSyncStore.getState().untrustedCertificates['account-1'];
    setStatus('account-1', new SyncStatus.Failed({ kind: SyncErrorKind.UntrustedCertificate, message: 'untrusted', certificate: untrusted }));
    expect(storedCertificate()).toBe(untrusted);

    setStatus('account-1', new SyncStatus.Syncing());
    setStatus('account-1', new SyncStatus.Failed({ kind: SyncErrorKind.Network, message: 'timeout' }));
    expect(storedCertificate()).toBe(untrusted);

    setStatus('account-1', new SyncStatus.Idle({ lastSyncedAt: 5 }));
    expect(storedCertificate()).toBeUndefined();

    setStatus('account-1', new SyncStatus.Failed({ kind: SyncErrorKind.UntrustedCertificate, message: 'untrusted', certificate: untrusted }));
    forgetUntrustedCertificate('account-1');
    expect(storedCertificate()).toBeUndefined();
  });

  it('keeps the same certificates object when a status carries none', () => {
    const certificatesBefore = useSyncStore.getState().untrustedCertificates;
    useSyncStore.getState().setStatus('account-2', new SyncStatus.Syncing());
    expect(useSyncStore.getState().untrustedCertificates).toBe(certificatesBefore);
  });
});
