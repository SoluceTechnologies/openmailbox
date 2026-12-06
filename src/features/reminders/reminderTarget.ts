import { create } from 'zustand';
import type { ThreadSummary } from '@openmailbox/mail-core';

export const useReminderTarget = create<{ thread: ThreadSummary | null }>(() => ({ thread: null }));
