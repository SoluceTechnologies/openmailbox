import { create } from 'zustand';

interface DecryptedSubjects {
  /**
   * Subjects which came out of encrypted messages, by email id. Held in memory while the app
   * runs, so lists can show them after the message was closed. Never persisted.
   */
  subjects: Record<string, string>;
  show: (emailId: string, subject: string) => void;
}

export const useDecryptedSubjectStore = create<DecryptedSubjects>((set) => ({
  subjects: {},
  show: (emailId, subject) => set((state) => ({ subjects: { ...state.subjects, [emailId]: subject } })),
}));

/** The subject to display for an email: the decrypted one once it is known. */
export function useShownSubject(email: { id: string; subject?: string } | undefined): string | undefined {
  const decrypted = useDecryptedSubjectStore((state) => state.subjects[email?.id ?? '']);
  return decrypted || email?.subject;
}
