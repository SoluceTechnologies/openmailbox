import { useState, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Destination, type ThreadSummary } from '@openmailbox/mail-core';

import { setThreadFlagged, setThreadRead, wholeConversation, type ThreadReference } from '@/core/actions';
import { useMailboxes } from '@/core/hooks';
import { MailboxPicker } from '@/features/mailboxes/components/MailboxPicker';
import { mailboxName } from '@/features/mailboxes/mailboxPresentation';
import { ActionList, IconButton, Sheet } from '@/ui/components';

import { deleteThreadsForever, moveWithUndo, referenceKey } from '../moves';
import {
  availableThreadActions,
  deletesForGood,
  indexMailboxes,
  THREAD_ACTION_PRESENTATION,
  threadActionContext,
  type ThreadActionId,
} from '../threadActions';

export type MarkAction = 'markRead' | 'markUnread' | 'flag' | 'unflag';

export interface SelectionActions {
  empty: boolean;
  canMove: boolean;
  canArchive: boolean;
  mark: (action: MarkAction) => void;
  move: () => void;
  archive: () => void;
  remove: () => void;
  picker: ReactElement;
}

const distinct = <Item,>(items: Item[], keyOf: (item: Item) => string) => [...new Map(items.map((item) => [keyOf(item), item])).values()];

export function useSelectionActions(
  selected: ThreadSummary[],
  onDone: () => void,
  referenceOf: (thread: ThreadSummary) => ThreadReference = wholeConversation,
): SelectionActions {
  const { t } = useTranslation();
  const threads = distinct(selected, (thread) => referenceKey(referenceOf(thread)));
  const references = threads.map(referenceOf);
  const marked = distinct(references, (reference) => reference.emailIds?.join(',') ?? referenceKey(reference));
  const mailboxes = useMailboxes();
  const [moving, setMoving] = useState(false);

  const index = indexMailboxes(mailboxes);
  const contexts = threads.map((thread) => threadActionContext(thread, index));
  const accountIds = new Set(threads.map((thread) => thread.accountId));
  const empty = threads.length === 0;
  const finish = (work: Promise<unknown>) => {
    work.catch(() => undefined);
    onDone();
  };
  const each = (action: (reference: ThreadReference) => Promise<void>) => finish(Promise.all(marked.map(action)));

  const remove = async () => {
    const forGood = references.filter((_, position) => deletesForGood(contexts[position]));
    const toTrash = references.filter((_, position) => !deletesForGood(contexts[position]));
    if (forGood.length > 0 && !(await deleteThreadsForever(forGood))) return;
    onDone();
    if (toTrash.length > 0) await moveWithUndo(toTrash, new Destination.Trash(), t('undo.trashed'));
  };

  return {
    empty,
    canMove: !empty && accountIds.size === 1,
    canArchive: !empty && contexts.every((context) => availableThreadActions(context).includes('archive')),
    mark: (action) =>
      each((reference) =>
        action === 'markRead' || action === 'markUnread'
          ? setThreadRead(reference, action === 'markRead')
          : setThreadFlagged(reference, action === 'flag'),
      ),
    move: () => setMoving(true),
    archive: () => finish(moveWithUndo(references, new Destination.Archive(), t('undo.archived'))),
    remove: () => {
      remove().catch(() => undefined);
    },
    picker: (
      <MailboxPicker
        accountId={threads[0]?.accountId}
        excludeMailboxId={threads[0]?.mailboxId}
        visible={moving}
        onClose={() => setMoving(false)}
        onSelect={(mailbox) =>
          finish(
            moveWithUndo(references, new Destination.Mailbox({ mailboxId: mailbox.id }), t('undo.moved', { mailbox: mailboxName(mailbox, t) })),
          )
        }
      />
    ),
  };
}

interface SelectionToolbarProps {
  threads: ThreadSummary[];
  onDone: () => void;
  inline?: boolean;
  referenceOf?: (thread: ThreadSummary) => ThreadReference;
}

export function SelectionToolbar({ threads, onDone, inline = false, referenceOf }: SelectionToolbarProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [marking, setMarking] = useState(false);
  const actions = useSelectionActions(threads, onDone, referenceOf);
  const mark = (action: MarkAction) => () => {
    setMarking(false);
    actions.mark(action);
  };

  const button = (action: ThreadActionId, onPress: () => void, disabled: boolean, label = t(THREAD_ACTION_PRESENTATION[action].label)) => {
    const { Icon, destructive } = THREAD_ACTION_PRESENTATION[action];
    return (
      <IconButton variant="plain" size={44} accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}>
        <Icon size={24} color={destructive ? colors.danger : colors.primary} />
      </IconButton>
    );
  };

  return (
    <>
      <View
        style={
          inline
            ? [styles.row, { borderBottomColor: colors.border }]
            : [styles.row, styles.bar, { paddingBottom: Math.max(insets.bottom, 12), backgroundColor: colors.background, borderTopColor: colors.border }]
        }
      >
        {button('flag', () => setMarking(true), actions.empty, t('threads.mark'))}
        {button('move', actions.move, !actions.canMove)}
        {button('archive', actions.archive, !actions.canArchive)}
        {button('delete', actions.remove, actions.empty)}
      </View>
      <Sheet visible={marking} onClose={() => setMarking(false)} title={t('threads.mark')}>
        <ActionList
          actions={[
            { key: 'read', title: t('threads.markRead'), onPress: mark('markRead') },
            { key: 'unread', title: t('threads.markUnread'), onPress: mark('markUnread') },
            { key: 'flag', title: t('threads.flag'), onPress: mark('flag') },
            { key: 'unflag', title: t('threads.unflag'), onPress: mark('unflag') },
          ]}
        />
      </Sheet>
      {actions.picker}
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, borderBottomWidth: 0, borderTopWidth: StyleSheet.hairlineWidth },
});
