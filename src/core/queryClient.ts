import { QueryClient } from '@tanstack/react-query';
import type { Category, ThreadFilter } from '@openmailbox/mail-core';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: Infinity,
      gcTime: 5 * 60_000,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
  },
});

export const UNIFIED_SCOPE = 'unified';

export const queryKeys = {
  accounts: ['accounts'] as const,
  mailboxes: ['mailboxes'] as const,
  threads: (scope: string, { keepThreadIds: _kept, ...filter }: ThreadFilter, category?: Category) =>
    ['threads', scope, filter, category ?? null] as const,
  newestUnread: (scope: string, accountId: string | null = null) => ['newestUnread', scope, accountId] as const,
  thread: (threadId: string, mailboxId: string | undefined) => ['thread', threadId, mailboxId ?? null] as const,
  threadReminder: (threadId: string, mailboxId: string) => ['thread', threadId, mailboxId, 'reminder'] as const,
  body: (emailId: string) => ['body', emailId] as const,
  savedMessage: (path: string) => ['savedMessage', path] as const,
  search: (query: string, mailboxIds: string[]) => ['search', query, mailboxIds.join(',')] as const,
};

queryClient.setQueryDefaults(queryKeys.accounts, { gcTime: Infinity });
