import { create } from 'zustand';

interface DepartedHitsState {
  emailIds: ReadonlySet<string>;
  depart: (emailIds: string[]) => void;
  restore: (emailIds: string[]) => void;
  forget: () => void;
}

export const useDepartedHitsStore = create<DepartedHitsState>()((set) => ({
  emailIds: new Set(),
  depart: (emailIds) =>
    set((state) => (emailIds.length === 0 ? state : { emailIds: new Set([...state.emailIds, ...emailIds]) })),
  restore: (emailIds) =>
    set((state) =>
      emailIds.some((emailId) => state.emailIds.has(emailId))
        ? { emailIds: new Set([...state.emailIds].filter((emailId) => !emailIds.includes(emailId))) }
        : state,
    ),
  forget: () => set((state) => (state.emailIds.size === 0 ? state : { emailIds: new Set() })),
}));
