import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Dimensions, Pressable, ScrollView, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useFocusEffect, useIsFocused, useIsPreview, useLocalSearchParams, useRouter, useTheme } from 'expo-router';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { useTranslation } from 'react-i18next';
import { Ellipsis, Flag, FolderInput, Forward, Reply, ReplyAll, Trash2 } from 'lucide-react-native';
import { Destination, Keyword, type EmailSummary, type ThreadSummary } from '@openmailbox/mail-core';

import { conversationInAllInboxes, setThreadRead, wholeConversation } from '@/core/actions';
import { useThreadEmails, useThreadReminder } from '@/core/hooks';
import { mailCore } from '@/core/mailCore';
import { queryClient, queryKeys } from '@/core/queryClient';
import { openSource } from '@/features/attachments/openAttachment';
import { CategoryPicker } from '@/features/categories/CategoryPicker';
import { MailboxPicker } from '@/features/mailboxes/components/MailboxPicker';
import { MESSAGE_CARD_RADIUS, MessageCard } from '@/features/reader/components/MessageCard';
import type { MessageActionId } from '@/features/reader/messageActions';
import { layoutThread, openingState } from '@/features/reader/threadLayout';
import type { ComposeMode } from '@/features/composer/prefill';
import type { VisibleInsets } from '@/features/threads/components/SwipeActions';
import { ThreadActionSheet } from '@/features/threads/components/ThreadActionSheet';
import { THREAD_ACTION_PRESENTATION, type ThreadActionId } from '@/features/threads/threadActions';
import { UNDO_HOLD_MS } from '@/features/threads/moves';
import { useThreadActions } from '@/features/threads/useThreadActions';
import { useUndoStore } from '@/stores/undoStore';
import { ActionList, EmptyState, IconButton, ScreenHeader, Sheet, Typography, ViewContainer } from '@/ui/components';
import { NATIVE_CHROME, translucentHeader } from '@/ui/nativeChrome';
import { goBack } from '@/utils/navigation';

const LEAVING_ACTIONS: ThreadActionId[] = ['delete', 'archive', 'moveToInbox', 'junk', 'notJunk', 'markUnread'];
const COMPOSE_ACTIONS: ThreadActionId[] = ['reply', 'replyAll', 'forward'];
const REPLY_MENU: ThreadActionId[] = [
  ...COMPOSE_ACTIONS, 'flag', 'unflag', 'markRead', 'markUnread', 'archive', 'moveToInbox', 'junk', 'notJunk',
];
const MORE_MENU: ThreadActionId[] = ['remind', 'removeReminder', 'print', 'viewSource'];
const BOTTOM_TOOLBAR_HEIGHT = 56;

function threadOpening(emails: EmailSummary[], openedId?: string) {
  const { expanded, pinned, target } = openingState(emails, openedId);
  return {
    expanded,
    pinned,
    emailIds: new Set(emails.map((email) => email.id)),
    unreadIds: emails.filter((email) => !email.isSeen).map((email) => email.id),
    scrollTarget: target === emails[0].id ? undefined : target,
  };
}

export default function ThreadScreen() {
  const { threadId, mailboxId, emailId: openedId, unified } = useLocalSearchParams<{ threadId: string; mailboxId?: string; emailId?: string; unified?: string }>();
  const inAllInboxes = unified === '1';
  const { t } = useTranslation();
  const router = useRouter();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const scroll = useRef<ScrollView>(null);
  const isPreview = useIsPreview();
  const focused = useIsFocused();
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const visibleInsets = useSharedValue<VisibleInsets>({ top: 0, bottom: 0 });
  useEffect(() => {
    if (NATIVE_CHROME) visibleInsets.value = { top: headerHeight, bottom: insets.bottom + BOTTOM_TOOLBAR_HEIGHT };
  }, [visibleInsets, headerHeight, insets.bottom]);
  const viewportHeight = useRef<number | null>(null);
  const pendingTarget = useRef<{ y: number; height: number } | null>(null);
  const bottomOverlap = useRef(0);
  bottomOverlap.current = insets.bottom + BOTTOM_TOOLBAR_HEIGHT;
  const headerOverlap = useRef(0);
  headerOverlap.current = isPreview ? 0 : headerHeight;
  const emailsQuery = useThreadEmails(threadId, mailboxId);
  const reminder = useThreadReminder(threadId, mailboxId);
  const emails = useMemo(() => emailsQuery.data ?? [], [emailsQuery.data]);
  const opening = useRef<ReturnType<typeof threadOpening> | null>(null);
  if (!opening.current && emails.length > 0 && !emailsQuery.isFetching) opening.current = threadOpening(emails, openedId);
  const start = opening.current;
  const [expanded, setExpanded] = useState<Set<string> | null>(null);
  const [unfolded, setUnfolded] = useState<Set<string>>(() => new Set());
  const userUnread = useRef(new Set<string>());
  const markedOpening = useRef(false);
  const scrolled = useRef(false);
  const [replyMenuVisible, setReplyMenuVisible] = useState(false);
  const [sheetVisible, setSheetVisible] = useState(false);
  const [moving, setMoving] = useState<ThreadSummary | null>(null);
  const [categorizing, setCategorizing] = useState<ThreadSummary | null>(null);
  const threadActions = useThreadActions(setMoving, setCategorizing, inAllInboxes ? conversationInAllInboxes : wholeConversation);

  const title = emails.length >= 2 ? t('reader.messageCount', { count: emails.length }) : '';
  const latest = emails[emails.length - 1];
  const flagged = emails.some((email) => email.isFlagged);
  const thread: ThreadSummary | null = useMemo(
    () =>
      latest && mailboxId
        ? {
            key: `${mailboxId}:${threadId}`,
            threadId,
            mailboxId,
            accountId: latest.accountId,
            latest,
            messageCount: emails.length,
            unreadCount: 0,
            isFlagged: flagged,
            hasAttachment: emails.some((email) => email.hasAttachment),
            lastReceivedAt: latest.receivedAt,
            category: latest.category,
            remindAt: reminder?.remindAt,
            reminded: reminder?.reminded ?? false,
          }
        : null,
    [latest, mailboxId, threadId, emails, flagged, reminder],
  );
  const expandedIds = expanded ?? start?.expanded;
  const pinned = useMemo(() => {
    const ids = new Set(start?.pinned);
    for (const email of emails) if (!start?.emailIds.has(email.id)) ids.add(email.id);
    return ids;
  }, [emails, start]);
  const items = useMemo(() => layoutThread(emails, pinned, unfolded), [emails, pinned, unfolded]);
  const gone = !emailsQuery.isLoading && emails.length === 0;
  const left = useRef(false);
  const leave = useCallback(() => {
    if (left.current) return;
    left.current = true;
    goBack();
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (gone && !isPreview) leave();
    }, [gone, isPreview, leave]),
  );

  useFocusEffect(
    useCallback(() => {
      if (!start || isPreview || markedOpening.current) return;
      markedOpening.current = true;
      if (start.unreadIds.length === 0) return;
      const markRead = mailboxId
        ? setThreadRead({ mailboxId, threadId, unified: inAllInboxes }, true)
        : mailCore().setKeywords(start.unreadIds, [Keyword.Seen], []);
      markRead.catch(() => undefined);
    }, [start, isPreview, mailboxId, threadId, inAllInboxes]),
  );

  useEffect(() => {
    if (!start || isPreview || !focused || left.current) return;
    const arrivedAndShown = emails
      .filter(
        (email) =>
          !email.isSeen &&
          !start.emailIds.has(email.id) &&
          expandedIds?.has(email.id) &&
          !userUnread.current.has(email.id),
      )
      .map((email) => email.id);
    if (arrivedAndShown.length > 0) mailCore().setKeywords(arrivedAndShown, [Keyword.Seen], []).catch(() => undefined);
  }, [emails, start, isPreview, focused, expandedIds]);

  const toggle = useCallback((emailId: string) => {
    setExpanded((current) => {
      const next = new Set(current ?? opening.current?.expanded);
      if (!next.delete(emailId)) next.add(emailId);
      return next;
    });
  }, []);

  const settleScroll = useCallback(() => {
    const target = pendingTarget.current;
    const viewport = viewportHeight.current;
    if (scrolled.current || !target || viewport === null) return;
    scrolled.current = true;
    const visibleBottom = viewport - (NATIVE_CHROME ? bottomOverlap.current : 0);
    if (target.y + target.height + headerOverlap.current <= visibleBottom) return;
    scroll.current?.scrollTo({ y: target.y - headerOverlap.current, animated: false });
  }, []);
  const scrollToCard = useCallback(
    (_emailId: string, top: number, height: number) => {
      pendingTarget.current = { y: top, height };
      settleScroll();
    },
    [settleScroll],
  );
  const onScrollLayout = useCallback(
    ({ nativeEvent: { layout } }: LayoutChangeEvent) => {
      viewportHeight.current = layout.height;
      if (!NATIVE_CHROME) visibleInsets.value = { top: layout.y, bottom: Dimensions.get('window').height - layout.y - layout.height };
      settleScroll();
    },
    [visibleInsets, settleScroll],
  );

  const compose = (mode: ComposeMode, emailId = latest?.id) => {
    setReplyMenuVisible(false);
    if (!emailId) return;
    router.push({ pathname: '/compose', params: { mode, emailId, threadId, mailboxId: mailboxId ?? '' } });
  };

  const refreshThread = () => queryClient.invalidateQueries({ queryKey: queryKeys.thread(threadId, mailboxId) });
  const setMessageKeywords = (emailIds: string[], add: Keyword[], remove: Keyword[]) =>
    mailCore().setKeywords(emailIds, add, remove).catch(() => undefined).then(refreshThread);
  const markUnread = (emailIds: string[]) => {
    for (const emailId of emailIds) userUnread.current.add(emailId);
    return setMessageKeywords(emailIds, [], [Keyword.Seen]);
  };
  const confirmDeleteForever = () =>
    new Promise<boolean>((resolve) =>
      Alert.alert(t('threads.deleteForeverTitle'), t('threads.deleteForeverMessage'), [
        { text: t('common.cancel'), style: 'cancel', onPress: () => resolve(false) },
        { text: t('threads.deleteForever'), style: 'destructive', onPress: () => resolve(true) },
      ]),
    );
  const deleteMessage = async (email: EmailSummary, slideAway?: () => Promise<void>) => {
    if (!thread) return false;
    const forever = threadActions.confirms('delete', thread);
    if (forever && !(await confirmDeleteForever())) return false;
    await slideAway?.();
    try {
      const moves = await mailCore().moveMessages([email.id], thread.mailboxId, new Destination.Trash(), forever ? 0 : UNDO_HOLD_MS);
      if (moves.length === 0 || moves.some(({ relocation }) => relocation.targetMailboxId === thread.mailboxId)) return false;
      if (!forever && moves.length === 1 && moves[0].relocation.targetMailboxId) {
        useUndoStore.getState().show({ label: t('undo.trashed'), moves });
      }
      return true;
    } catch {
      return false;
    } finally {
      refreshThread();
    }
  };
  const leaveAfter = async (work: Promise<unknown>) => {
    if ((await work) !== false) leave();
  };
  const runMessageAction = (action: MessageActionId, email: EmailSummary, slideAway?: () => Promise<void>): unknown => {
    switch (action) {
      case 'reply':
      case 'replyAll':
      case 'forward':
        return compose(action, email.id);
      case 'viewSource':
        return openSource(email.id, t('reader.source')).catch(() => Alert.alert(t('reader.loadFailed')));
      case 'markRead':
        return setMessageKeywords([email.id], [Keyword.Seen], []);
      case 'markUnread':
        return markUnread([email.id]);
      case 'markUnreadFromHere': {
        const from = emails.findIndex((candidate) => candidate.id === email.id);
        return from < 0 ? undefined : markUnread(emails.slice(from).map((candidate) => candidate.id));
      }
      case 'flag':
        return setMessageKeywords([email.id], [Keyword.Flagged], []);
      case 'unflag':
        return setMessageKeywords([email.id], [], [Keyword.Flagged]);
      case 'delete':
        return deleteMessage(email, slideAway);
      case 'archive':
        return thread ? leaveAfter(threadActions.run('archive', thread)) : undefined;
    }
  };
  const latestMessageAction = useRef(runMessageAction);
  latestMessageAction.current = runMessageAction;
  const onMessageAction = useCallback(
    (action: MessageActionId, email: EmailSummary, slideAway?: () => Promise<void>) => latestMessageAction.current(action, email, slideAway),
    [],
  );

  const onAction = (action: ThreadActionId, target: ThreadSummary) => {
    const work = threadActions.run(action, target);
    if (!LEAVING_ACTIONS.includes(action)) return;
    if (threadActions.confirms(action, target)) leaveAfter(work).catch(() => undefined);
    else leave();
  };

  const actions: ThreadActionId[] = thread ? [...threadActions.actionsFor(thread), ...(emails.length === 1 ? (['viewSource'] as const) : [])] : [];
  const canArchive = actions.includes('archive');
  const runMenuAction = (action: ThreadActionId) => {
    if (COMPOSE_ACTIONS.includes(action)) compose(action as ComposeMode);
    else if (thread) onAction(action, thread);
  };
  const toolbarIcon = (label: string, icon: ReactNode, onPress: () => void, disabled = false) => (
    <IconButton variant="plain" size={44} accessibilityLabel={label} onPress={onPress} disabled={disabled}>
      {icon}
    </IconButton>
  );

  return (
    <ViewContainer grouped>
      <SafeAreaView edges={NATIVE_CHROME ? [] : ['top']} style={styles.flex}>
        {NATIVE_CHROME ? null : <ScreenHeader onBack={goBack} title={title} />}
        {gone ? (
          <EmptyState title={t('reader.threadGone')} />
        ) : !start ? (
          <EmptyState loading title="" />
        ) : (
          <ScrollView
            ref={scroll}
            style={styles.flex}
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={styles.content}
            onLayout={onScrollLayout}
          >
            {items.map((item) =>
              item.kind === 'fold' ? (
                <Pressable
                  key={`fold:${item.key}`}
                  accessibilityRole="button"
                  onPress={() => setUnfolded((current) => new Set([...current, ...item.emailIds]))}
                  style={[styles.fold, { backgroundColor: colors.card }]}
                >
                  <Typography color="primary">{t('reader.moreMessages', { count: item.emailIds.length })}</Typography>
                </Pressable>
              ) : (
                <MessageCard
                  key={item.email.id}
                  email={item.email}
                  expanded={expandedIds?.has(item.email.id) ?? false}
                  isLast={item.email === latest}
                  canArchive={canArchive}
                  onToggle={toggle}
                  onAction={onMessageAction}
                  onLayout={item.email.id === start?.scrollTarget ? scrollToCard : undefined}
                  visibleInsets={visibleInsets}
                />
              ),
            )}
          </ScrollView>
        )}
      </SafeAreaView>
      {NATIVE_CHROME ? null : (
      <View style={[styles.toolbar, { paddingBottom: Math.max(insets.bottom, 8), backgroundColor: colors.tabBar, borderTopColor: colors.tabBarBorder }]}>
        {toolbarIcon(t('threads.move'), <FolderInput size={22} color={colors.primary} />, () => thread && setMoving(thread), !thread)}
        {toolbarIcon(
          flagged ? t('threads.unflag') : t('threads.flag'),
          <Flag size={22} color={colors.primary} fill={flagged ? colors.primary : 'transparent'} />,
          () => thread && onAction(flagged ? 'unflag' : 'flag', thread),
          !thread,
        )}
        {toolbarIcon(t('compose.reply'), <Reply size={22} color={colors.primary} />, () => setReplyMenuVisible(true), !latest)}
        {toolbarIcon(t('threads.more'), <Ellipsis size={22} color={colors.primary} />, () => setSheetVisible(true), !thread)}
        {toolbarIcon(t('threads.delete'), <Trash2 size={22} color={colors.danger} />, () => thread && onAction('delete', thread), !thread)}
      </View>
      )}
      <Sheet visible={replyMenuVisible} onClose={() => setReplyMenuVisible(false)} title={t('compose.reply')}>
        <ActionList
          actions={[
            { key: 'reply', title: t('compose.reply'), icon: <Reply />, onPress: () => compose('reply') },
            { key: 'replyAll', title: t('compose.replyAll'), icon: <ReplyAll />, onPress: () => compose('replyAll') },
            { key: 'forward', title: t('compose.forward'), icon: <Forward />, onPress: () => compose('forward') },
          ]}
        />
      </Sheet>
      <ThreadActionSheet
        thread={sheetVisible ? thread : null}
        actions={actions}
        onAction={onAction}
        onClose={() => setSheetVisible(false)}
      />
      <MailboxPicker
        accountId={moving?.accountId}
        excludeMailboxId={moving?.mailboxId}
        visible={moving !== null}
        onSelect={(target) => {
          if (!moving) return;
          threadActions.moveTo(moving, target);
          leave();
        }}
        onClose={() => setMoving(null)}
      />
      <CategoryPicker sender={categorizing?.latest.from[0]} onClose={() => setCategorizing(null)} />
      {NATIVE_CHROME && !isPreview ? (
        <>
          <Stack.Screen options={{ headerShown: true, title, ...translucentHeader(colors.groupedBackground), headerBackButtonDisplayMode: 'minimal' }} />
          <Stack.Toolbar placement="right">
            <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel={t('threads.more')} disabled={!thread}>
              {MORE_MENU.filter((action) => actions.includes(action)).map((action) => (
                <Stack.Toolbar.MenuAction key={action} icon={THREAD_ACTION_PRESENTATION[action].symbol} onPress={() => runMenuAction(action)}>
                  {t(THREAD_ACTION_PRESENTATION[action].label)}
                </Stack.Toolbar.MenuAction>
              ))}
            </Stack.Toolbar.Menu>
          </Stack.Toolbar>
          <Stack.Toolbar placement="bottom">
            <Stack.Toolbar.Button icon="folder" accessibilityLabel={t('threads.move')} disabled={!thread} onPress={() => thread && setMoving(thread)} />
            <Stack.Toolbar.Menu icon="arrowshape.turn.up.left" accessibilityLabel={t('compose.reply')} disabled={!latest}>
              {REPLY_MENU.filter((action) => actions.includes(action) || (!thread && COMPOSE_ACTIONS.includes(action))).map((action) => (
                <Stack.Toolbar.MenuAction key={action} icon={THREAD_ACTION_PRESENTATION[action].symbol} onPress={() => runMenuAction(action)}>
                  {t(THREAD_ACTION_PRESENTATION[action].label)}
                </Stack.Toolbar.MenuAction>
              ))}
            </Stack.Toolbar.Menu>
            <Stack.Toolbar.Spacer />
            <Stack.Toolbar.Button
              icon="square.and.pencil"
              accessibilityLabel={t('compose.newMessage')}
              onPress={() => router.push({ pathname: '/compose', params: latest ? { accountId: latest.accountId } : {} })}
            />
            <Stack.Toolbar.Button
              icon="trash"
              accessibilityLabel={t('threads.delete')}
              tintColor={colors.danger}
              disabled={!thread}
              onPress={() => thread && onAction('delete', thread)}
            />
          </Stack.Toolbar>
        </>
      ) : null}
    </ViewContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingBottom: 40 },
  fold: {
    marginVertical: 4,
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: 'center',
    borderRadius: MESSAGE_CARD_RADIUS,
  },
  toolbar: { flexDirection: 'row', justifyContent: 'space-around', paddingTop: 4, borderTopWidth: StyleSheet.hairlineWidth },
});
