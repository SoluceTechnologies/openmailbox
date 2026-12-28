import { useCallback, useMemo } from 'react';
import { Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Destination, type Mailbox, type ThreadSummary } from '@openmailbox/mail-core';

import { setThreadFlagged, setThreadRead, wholeConversation, type ThreadReference } from '@/core/actions';
import { openSource } from '@/features/attachments/openAttachment';
import { useMailboxes } from '@/core/hooks';
import { useSettingsStore } from '@/stores/settingsStore';
import type { ComposeMode } from '@/features/composer/prefill';
import { mailboxName } from '@/features/mailboxes/mailboxPresentation';
import { printThread } from '@/features/reader/printThread';
import { useReminderTarget } from '@/features/reminders/reminderTarget';
import { clearReminder } from '@/features/reminders/reminders';

import { deleteThreadsForever, moveWithUndo } from './moves';
import { availableThreadActions, deletesForGood, indexMailboxes, threadActionContext, type ThreadActionId } from './threadActions';

export function useThreadActions(
  onMove?: (thread: ThreadSummary) => void,
  onCategorize?: (thread: ThreadSummary) => void,
  referenceOf: (thread: ThreadSummary) => ThreadReference = wholeConversation,
  onSnoozed?: () => void,
) {
  const router = useRouter();
  const { t } = useTranslation();
  const mailboxes = useMailboxes();
  const index = useMemo(() => indexMailboxes(mailboxes), [mailboxes]);

  const categoriesEnabled = useSettingsStore((state) => state.categoriesEnabled);

  const actionsFor = useCallback(
    (thread: ThreadSummary) => {
      const actions = availableThreadActions(threadActionContext(thread, index));
      return categoriesEnabled ? actions : actions.filter((action) => action !== 'categorize');
    },
    [index, categoriesEnabled],
  );

  const run = useCallback(
    (action: ThreadActionId, thread: ThreadSummary, slideAway?: () => Promise<void>) => {
      const reference = referenceOf(thread);
      const compose = (mode: ComposeMode) =>
        router.push({
          pathname: '/compose',
          params: { mode, emailId: thread.latest.id, threadId: thread.threadId, mailboxId: thread.mailboxId },
        });
      const move = async (destination: Destination, label: string) => {
        await slideAway?.();
        return moveWithUndo([reference], destination, label);
      };
      const work: Promise<unknown> | void = (() => {
        switch (action) {
          case 'reply':
          case 'replyAll':
          case 'forward':
            return compose(action);
          case 'print':
            return printThread(thread);
          case 'remind':
            useReminderTarget.setState({ thread, snooze: false, onSnoozed: undefined });
            return router.push('/remind');
          case 'snooze':
            useReminderTarget.setState({ thread, snooze: true, onSnoozed });
            return router.push('/remind');
          case 'removeReminder':
          case 'unsnooze':
            return clearReminder(thread);
          case 'viewSource':
            return openSource(thread.latest.id, t('reader.source')).catch(() => Alert.alert(t('reader.loadFailed')));
          case 'flag':
          case 'unflag':
            return setThreadFlagged(reference, action === 'flag');
          case 'markRead':
          case 'markUnread':
            return setThreadRead(reference, action === 'markRead');
          case 'move':
            return onMove?.(thread);
          case 'categorize':
            return onCategorize?.(thread);
          case 'archive':
            return move(new Destination.Archive(), t('undo.archived'));
          case 'moveToInbox':
          case 'notJunk':
            return move(new Destination.Inbox(), t('undo.movedToInbox'));
          case 'junk':
            return move(new Destination.Junk(), t('undo.movedToJunk'));
          case 'delete':
            return deletesForGood(threadActionContext(thread, index))
              ? deleteThreadsForever([reference], slideAway)
              : move(new Destination.Trash(), t('undo.trashed'));
        }
      })();
      return Promise.resolve(work).catch(() => false);
    },
    [router, t, index, onMove, onCategorize, referenceOf, onSnoozed],
  );

  const moveTo = useCallback(
    (thread: ThreadSummary, mailbox: Mailbox) =>
      moveWithUndo(
        [referenceOf(thread)],
        new Destination.Mailbox({ mailboxId: mailbox.id }),
        t('undo.moved', { mailbox: mailboxName(mailbox, t) }),
      ).catch(() => undefined),
    [t, referenceOf],
  );

  const confirms = useCallback(
    (action: ThreadActionId, thread: ThreadSummary) => action === 'delete' && deletesForGood(threadActionContext(thread, index)),
    [index],
  );

  return { actionsFor, run, moveTo, confirms };
}
