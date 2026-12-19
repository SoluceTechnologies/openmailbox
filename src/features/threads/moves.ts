import { Alert } from 'react-native';
import type { InfiniteData } from '@tanstack/react-query';
import { Destination, type MessageMove, type ThreadPage } from '@openmailbox/mail-core';

import type { ThreadReference } from '@/core/actions';
import { mailCore } from '@/core/mailCore';
import { queryClient } from '@/core/queryClient';
import { useDepartedHitsStore } from '@/stores/departedHitsStore';
import { UNDO_VISIBLE_MS, useUndoStore } from '@/stores/undoStore';
import { haptic } from '@/utils/haptics';
import i18n from '@/utils/i18n';

export const UNDO_HOLD_MS = UNDO_VISIBLE_MS;

const threadKey = (thread: ThreadReference) => `${thread.mailboxId}:${thread.threadId}`;

export const referenceKey = (reference: ThreadReference) => `${threadKey(reference)}:${reference.emailIds?.join(',') ?? ''}`;

async function relocate(reference: ThreadReference, destination: Destination, holdMs: number): Promise<MessageMove[]> {
  if (reference.emailIds) {
    const relocation = await mailCore().moveEmails(reference.emailIds, reference.mailboxId, destination, holdMs);
    return [{ relocation, sourceMailboxId: reference.mailboxId }];
  }
  if (reference.unified) return mailCore().moveUnifiedThread(reference.mailboxId, reference.threadId, destination, holdMs);
  const relocation = await mailCore().moveThread(reference.mailboxId, reference.threadId, destination, holdMs);
  return [{ relocation, sourceMailboxId: reference.mailboxId }];
}

const searchHitIds = (threads: ThreadReference[]) => threads.flatMap((thread) => thread.emailIds ?? []);

export function hideFromLists(threads: ThreadReference[]): void {
  useDepartedHitsStore.getState().depart(searchHitIds(threads));
  const gone = new Set(threads.filter((thread) => !thread.emailIds).map(threadKey));
  if (gone.size === 0) return;
  queryClient.setQueriesData<InfiniteData<ThreadPage>>({ queryKey: ['threads'] }, (data) =>
    data
      ? { ...data, pages: data.pages.map((page) => ({ ...page, threads: page.threads.filter((thread) => !gone.has(threadKey(thread))) })) }
      : data,
  );
}

function showAgain(threads: ThreadReference[]): void {
  useDepartedHitsStore.getState().restore(searchHitIds(threads));
  queryClient.invalidateQueries({ queryKey: ['threads'] });
}

export async function moveWithUndo(threads: ThreadReference[], destination: Destination, label: string): Promise<void> {
  haptic();
  hideFromLists(threads);
  const results = await Promise.allSettled(threads.map((thread) => relocate(thread, destination, UNDO_HOLD_MS)));
  const moves = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
  const undoable = moves.filter(({ relocation }) => relocation.targetMailboxId && relocation.emailIds.length > 0);
  if (undoable.length > 0) useUndoStore.getState().show({ label, moves: undoable });
  const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (rejected) {
    showAgain(threads.filter((_thread, index) => results[index].status === 'rejected'));
    throw rejected.reason;
  }
}

export function deleteThreadsForever(threads: ThreadReference[], slideAway?: () => Promise<void>): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(i18n.t('threads.deleteForeverTitle'), i18n.t('threads.deleteForeverMessage'), [
      { text: i18n.t('common.cancel'), style: 'cancel', onPress: () => resolve(false) },
      {
        text: i18n.t('threads.deleteForever'),
        style: 'destructive',
        onPress: () => {
          Promise.resolve(slideAway?.())
            .then(() => {
              haptic();
              hideFromLists(threads);
              return Promise.all(
                threads.map((thread) => relocate(thread, new Destination.Trash(), 0)),
              );
            })
            .then(() => resolve(true))
            .catch(() => {
              showAgain(threads);
              resolve(false);
            });
        },
      },
    ]);
  });
}
