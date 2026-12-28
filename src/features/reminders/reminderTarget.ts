import { create } from 'zustand';
import type { ThreadSummary } from '@openmailbox/mail-core';

interface ReminderTarget {
  thread: ThreadSummary | null;
  snooze: boolean;
  onSnoozed?: () => void;
}

export const useReminderTarget = create<ReminderTarget>(() => ({ thread: null, snooze: false }));
