import { useState, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Destination, type ThreadSummary } from '@openmailbox/mail-core';

import { setThreadFlagged, setThreadRead } from '@/core/actions';
import { useMailboxes } from '@/core/hooks';
import { MailboxPicker } from '@/features/mailboxes/components/MailboxPicker';
import { mailboxName } from '@/features/mailboxes/mailboxPresentation';
import { ActionList, IconButton, Sheet } from '@/ui/components';

import { deleteThreadsForever, moveWithUndo, threadKey } from '../moves';
import {
  availableThreadActions,
  deletesForGood,
  indexMailboxes,
  THREAD_ACTION_PRESENTATION,
  threadActionContext,
  type ThreadActionId,
} from '../threadActions';

export type MarkAction = 'markRead' | 'markUnread' | 'flag' | 'unflag';

const MARK_ACTIONS: MarkAction[] = ['markRead', 'markUnread', 'flag', 'unflag'];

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

export function useSelectionActions(selected: ThreadSummary[], onDone: () => void): SelectionActions {
  const { t } = useTranslation();
  const threads = [...new Map(selected.map((thread) => [threadKey(thread), thread])).values()];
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
  const each = (action: (thread: ThreadSummary) => Promise<void>) => finish(Promise.all(threads.map(action)));

  const remove = async () => {
    const forGood = threads.filter((_, position) => deletesForGood(contexts[position]));
    const toTrash = threads.filter((_, position) => !deletesForGood(contexts[position]));
    if (forGood.length > 0) await deleteThreadsForever(forGood);
    if (toTrash.length > 0) await moveWithUndo(toTrash, new Destination.Trash(), t('undo.trashed'));
  };

  return {
    empty,
    canMove: !empty && accountIds.size === 1,
    canArchive: !empty && contexts.every((context) => availableThreadActions(context).includes('archive')),
    mark: (action) =>
      each((thread) =>
        action === 'markRead' || action === 'markUnread'
          ? setThreadRead(thread, action === 'markRead')
          : setThreadFlagged(thread, action === 'flag'),
      ),
    move: () => setMoving(true),
    archive: () => finish(moveWithUndo(threads, new Destination.Archive(), t('undo.archived'))),
    remove: () => finish(remove()),
    picker: (
      <MailboxPicker
        accountId={threads[0]?.accountId}
        excludeMailboxId={threads[0]?.mailboxId}
        visible={moving}
        onClose={() => setMoving(false)}
        onSelect={(mailbox) =>
          finish(
            moveWithUndo(threads, new Destination.Mailbox({ mailboxId: mailbox.id }), t('undo.moved', { mailbox: mailboxName(mailbox, t) })),
          )
        }
      />
    ),
  };
}

export function NativeSelectionToolbar({ actions }: { actions: SelectionActions }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <Stack.Toolbar placement="bottom">
      <Stack.Toolbar.Menu icon="flag.badge.ellipsis" accessibilityLabel={t('threads.mark')} disabled={actions.empty}>
        {MARK_ACTIONS.map((action) => (
          <Stack.Toolbar.MenuAction key={action} icon={THREAD_ACTION_PRESENTATION[action].symbol} onPress={() => actions.mark(action)}>
            {t(THREAD_ACTION_PRESENTATION[action].label)}
          </Stack.Toolbar.MenuAction>
        ))}
      </Stack.Toolbar.Menu>
      <Stack.Toolbar.Spacer />
      <Stack.Toolbar.Button
        icon={THREAD_ACTION_PRESENTATION.move.symbol}
        accessibilityLabel={t('threads.move')}
        disabled={!actions.canMove}
        onPress={actions.move}
      />
      <Stack.Toolbar.Spacer />
      {actions.canArchive ? (
        <Stack.Toolbar.Button icon={THREAD_ACTION_PRESENTATION.archive.symbol} accessibilityLabel={t('threads.archive')} onPress={actions.archive} />
      ) : null}
      <Stack.Toolbar.Button
        icon={THREAD_ACTION_PRESENTATION.delete.symbol}
        accessibilityLabel={t('threads.delete')}
        tintColor={colors.danger}
        disabled={actions.empty}
        onPress={actions.remove}
      />
    </Stack.Toolbar>
  );
}

interface SelectionToolbarProps {
  threads: ThreadSummary[];
  onDone: () => void;
}

export function SelectionToolbar({ threads, onDone }: SelectionToolbarProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [marking, setMarking] = useState(false);
  const actions = useSelectionActions(threads, onDone);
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
        style={[
          styles.bar,
          { paddingBottom: Math.max(insets.bottom, 12), backgroundColor: colors.background, borderTopColor: colors.border },
        ]}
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
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingTop: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
