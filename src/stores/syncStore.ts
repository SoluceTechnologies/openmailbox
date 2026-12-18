import { create } from 'zustand';
import { SyncStatus, type UntrustedCertificate } from '@openmailbox/mail-core';

interface SyncStoreState {
  statuses: Record<string, SyncStatus>;
  authRequired: Record<string, boolean>;
  untrustedCertificates: Record<string, UntrustedCertificate>;
  setStatus: (accountId: string, status: SyncStatus) => void;
  setAuthRequired: (accountId: string, required: boolean) => void;
  forgetUntrustedCertificate: (accountId: string) => void;
}

function withoutAccount<Entry>(entries: Record<string, Entry>, accountId: string): Record<string, Entry> {
  const { [accountId]: _removed, ...others } = entries;
  return others;
}

export const useSyncStore = create<SyncStoreState>()((set) => ({
  statuses: {},
  authRequired: {},
  untrustedCertificates: {},
  setStatus: (accountId, status) =>
    set((state) => {
      const statuses = { ...state.statuses, [accountId]: status };
      if (SyncStatus.Failed.instanceOf(status) && status.inner.certificate) {
        return { statuses, untrustedCertificates: { ...state.untrustedCertificates, [accountId]: status.inner.certificate } };
      }
      if (SyncStatus.Idle.instanceOf(status) && state.untrustedCertificates[accountId]) {
        return { statuses, untrustedCertificates: withoutAccount(state.untrustedCertificates, accountId) };
      }
      return { statuses };
    }),
  setAuthRequired: (accountId, required) =>
    set((state) => ({ authRequired: { ...state.authRequired, [accountId]: required } })),
  forgetUntrustedCertificate: (accountId) =>
    set((state) => ({ untrustedCertificates: withoutAccount(state.untrustedCertificates, accountId) })),
}));
