import { useCallback, useDeferredValue, useEffect, useMemo, useState, type ComponentProps } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useRouter, useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { FlashList } from '@shopify/flash-list';
import { ChevronRight, Reply, Search } from 'lucide-react-native';
import { type SearchHit, type ThreadSummary } from '@openmailbox/mail-core';

import { shownMessage } from '@/core/actions';
import { useSearch } from '@/core/hooks';
import { useDepartedHitsStore } from '@/stores/departedHitsStore';
import { ContactAvatar } from '@/features/avatars/ContactAvatar';
import { isBusinessCategory } from '@/features/avatars/isBusinessCategory';
import { MailboxPicker } from '@/features/mailboxes/components/MailboxPicker';
import { SwipeableThreadRow } from '@/features/threads/components/SwipeableThreadRow';
import { ThreadActionSheet } from '@/features/threads/components/ThreadActionSheet';
import type { RowSurface } from '@/features/threads/components/ThreadRow';
import { SelectionToolbar } from '@/features/threads/components/SelectionToolbar';
import { useThreadActions } from '@/features/threads/useThreadActions';
import { everySelected, selectedAmong, useThreadSelection } from '@/features/threads/useThreadSelection';
import { Button, Checkbox, Chip, EmptyState, Typography } from '@/ui/components';
import { NATIVE_CHROME } from '@/ui/nativeChrome';
import { SegmentedPicker } from '@/ui/SegmentedPicker';
import { displayName } from '@/utils/addresses';
import { formatListDate } from '@/utils/dates';
import { highlightParts, snippetAround } from '@/utils/highlight';

type Scope = 'all' | 'current';

const threadOfHit = ({ email, mailboxId }: SearchHit): ThreadSummary => ({
  key: `${mailboxId}:${email.id}`,
  threadId: email.threadId,
  mailboxId,
  accountId: email.accountId,
  latest: email,
  messageCount: 1,
  unreadCount: email.isSeen ? 0 : 1,
  isFlagged: email.isFlagged,
  hasAttachment: email.hasAttachment,
  lastReceivedAt: email.receivedAt,
  category: email.category,
  reminded: false,
});

function Highlighted({ text, query, ...rest }: { text: string; query: string } & ComponentProps<typeof Typography>) {
  const { colors } = useTheme();
  return (
    <Typography {...rest}>
      {highlightParts(text, query).map((part, index) =>
        part.match ? (
          <Typography key={index} style={{ backgroundColor: colors.highlight }}>
            {part.text}
          </Typography>
        ) : (
          part.text
        ),
      )}
    </Typography>
  );
}

function SearchResultRow({
  thread,
  query,
  surface,
  onOpen,
  selected,
}: {
  thread: ThreadSummary;
  query: string;
  surface: RowSurface;
  onOpen: (thread: ThreadSummary) => void;
  selected?: boolean;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const email = thread.latest;
  const sender = email.from[0];
  const senderName = displayName(sender) || t('threads.unknownSender');

  return (
    <Animated.View style={surface.style}>
      <Pressable
        accessibilityRole="button"
        onPress={() => onOpen(thread)}
        accessibilityActions={surface.accessibilityActions}
        onAccessibilityAction={surface.onAccessibilityAction}
        style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.pressed : 'transparent' }]}
      >
        {selected !== undefined ? (
          <View style={styles.checkbox}>
            <Checkbox checked={selected} onPress={() => onOpen(thread)} accessibilityLabel={senderName} />
          </View>
        ) : null}
        <View style={styles.indicator}>
          {!email.isSeen ? (
            <View style={[styles.unreadDot, { backgroundColor: colors.primary }]} />
          ) : email.isAnswered ? (
            <Reply size={15} strokeWidth={2.5} color={colors.primary} />
          ) : null}
        </View>
        <ContactAvatar email={email.originalSender ?? sender?.email} name={senderName} size={40} business={isBusinessCategory(email.category)} />
        <View style={[styles.content, { borderBottomColor: colors.border }]}>
          <View style={styles.line}>
            <Highlighted
              text={senderName}
              query={query}
              numberOfLines={1}
              style={[styles.sender, { color: colors.text, fontWeight: email.isSeen ? '600' : '700' }]}
            />
            <Typography style={[styles.date, { color: colors.textSecondary }]}>{formatListDate(email.receivedAt)}</Typography>
            <ChevronRight size={14} color={colors.textTertiary} />
          </View>
          <Highlighted
            text={email.subject || t('reader.noSubject')}
            query={query}
            numberOfLines={1}
            style={[styles.subject, { color: colors.text }]}
          />
          <Highlighted
            text={snippetAround(email.preview ?? '', query)}
            query={query}
            numberOfLines={2}
            style={[styles.preview, { color: colors.textSecondary }]}
          />
        </View>
      </Pressable>
    </Animated.View>
  );
}

interface SearchResultsProps {
  query: string;
  currentMailboxIds?: string[];
}

export function SearchResults({ query, currentMailboxIds }: SearchResultsProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const { colors } = useTheme();
  const [scope, setScope] = useState<Scope>('all');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const deferredQuery = useDeferredValue(query);
  const results = useSearch(deferredQuery, scope === 'current' && currentMailboxIds ? currentMailboxIds : undefined, unreadOnly);
  const departed = useDepartedHitsStore((state) => state.emailIds);
  useEffect(() => () => useDepartedHitsStore.getState().forget(), [deferredQuery]);
  const threads = useMemo(
    () => (results.data ?? []).filter((hit) => !departed.has(hit.email.id)).map(threadOfHit),
    [results.data, departed],
  );
  const [sheetThread, setSheetThread] = useState<ThreadSummary | null>(null);
  const [moving, setMoving] = useState<ThreadSummary | null>(null);
  const { run, actionsFor, moveTo } = useThreadActions(setMoving, undefined, shownMessage);
  const actionsOf = useCallback((thread: ThreadSummary) => actionsFor(thread).filter((action) => action !== 'categorize'), [actionsFor]);
  const selection = useThreadSelection();
  const { active: selecting, selected, toggle } = selection;
  const selectedThreads = selectedAmong(selected, threads);
  const allSelected = everySelected(selected, threads);

  const open = useCallback(
    (thread: ThreadSummary) =>
      router.push({ pathname: '/thread/[threadId]', params: { threadId: thread.threadId, mailboxId: thread.mailboxId } }),
    [router],
  );

  const renderItem = useCallback(
    ({ item }: { item: ThreadSummary }) => {
      const actions = actionsOf(item);
      const onOpen = selecting ? toggle : open;
      const checked = selecting ? selected.has(item.key) : undefined;
      return (
        <SwipeableThreadRow
          thread={item}
          canArchive={actions.includes('archive')}
          menuActions={selecting ? undefined : actions}
          onOpen={onOpen}
          onAction={run}
          onMore={setSheetThread}
          selected={checked}
        >
          {(surface) => <SearchResultRow thread={item} query={deferredQuery} surface={surface} onOpen={onOpen} selected={checked} />}
        </SwipeableThreadRow>
      );
    },
    [actionsOf, open, run, deferredQuery, selecting, selected, toggle],
  );

  return (
    <>
      <FlashList
        data={threads}
        keyExtractor={(thread) => thread.key}
        renderItem={renderItem}
        extraData={selected}
        contentContainerStyle={selecting && !NATIVE_CHROME ? styles.aboveToolbar : undefined}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        ListHeaderComponent={
          <View style={styles.header}>
            {currentMailboxIds ? (
              <View style={styles.scope}>
                <SegmentedPicker
                  accessibilityLabel={t('search.title')}
                  value={scope}
                  onChange={(nextScope) => {
                    selection.clear();
                    setScope(nextScope);
                  }}
                  options={[
                    { value: 'all', label: t('search.allMailboxes') },
                    { value: 'current', label: t('search.currentMailbox') },
                  ]}
                />
              </View>
            ) : null}
            <View style={styles.filter}>
              <Chip
                small
                active={unreadOnly}
                accessibilityLabel={t('threads.filters.unread')}
                onPress={() => {
                  selection.clear();
                  setUnreadOnly((current) => !current);
                }}
              >
                {t('threads.filters.unread')}
              </Chip>
            </View>
            {threads.length > 0 || selecting ? (
              <View style={[styles.section, { borderBottomColor: colors.border }]}>
                <Typography weight="600" numberOfLines={1} style={[styles.sectionTitle, { color: colors.textSecondary }]}>
                  {selecting ? t('threads.selectedCount', { count: selectedThreads.length }) : t('search.topResults')}
                </Typography>
                {selecting && threads.length > 0 ? (
                  <Button
                    variant="link"
                    inline
                    hitSlop={12}
                    style={styles.sectionButton}
                    title={allSelected ? t('threads.deselectAll') : t('threads.selectAll')}
                    onPress={() => selection.toggleAll(threads)}
                  />
                ) : null}
                <Button
                  variant="link"
                  inline
                  hitSlop={12}
                  style={styles.sectionButton}
                  title={selecting ? t('threads.selectDone') : t('threads.select')}
                  onPress={selecting ? selection.end : selection.start}
                />
              </View>
            ) : null}
            {selecting && NATIVE_CHROME ? <SelectionToolbar inline threads={selectedThreads} onDone={selection.end} referenceOf={shownMessage} /> : null}
          </View>
        }
        ListEmptyComponent={
          deferredQuery.trim().length > 1 && !results.isFetching ? (
            <EmptyState icon={<Search />} title={t('search.noResults')} description={t('search.localOnly')} />
          ) : null
        }
      />
      <ThreadActionSheet
        thread={sheetThread}
        actions={sheetThread ? actionsOf(sheetThread) : []}
        onAction={run}
        onClose={() => setSheetThread(null)}
      />
      <MailboxPicker
        accountId={moving?.accountId}
        excludeMailboxId={moving?.mailboxId}
        visible={moving !== null}
        onSelect={(target) => moving && moveTo(moving, target)}
        onClose={() => setMoving(null)}
      />
      {selecting && !NATIVE_CHROME ? <SelectionToolbar threads={selectedThreads} onDone={selection.end} referenceOf={shownMessage} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  header: { paddingTop: 8 },
  scope: { paddingHorizontal: 16, paddingBottom: 8 },
  filter: { paddingHorizontal: 16, paddingBottom: 16 },
  section: { flexDirection: 'row', alignItems: 'center', gap: 16, marginHorizontal: 16, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  sectionTitle: { flex: 1, fontSize: 15 },
  sectionButton: { minHeight: 0, paddingVertical: 0, paddingHorizontal: 0 },
  aboveToolbar: { paddingBottom: 120 },
  row: { flexDirection: 'row', alignItems: 'flex-start', paddingTop: 12 },
  checkbox: { paddingLeft: 14, paddingTop: 20 },
  indicator: { width: 22, alignItems: 'center', paddingTop: 16 },
  unreadDot: { width: 9, height: 9, borderRadius: 4.5 },
  content: { flex: 1, marginLeft: 10, paddingRight: 16, paddingBottom: 12, gap: 1, borderBottomWidth: StyleSheet.hairlineWidth },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sender: { flex: 1, fontSize: 16, lineHeight: 21 },
  date: { fontSize: 14, fontWeight: '400' },
  subject: { fontSize: 15, lineHeight: 20, fontWeight: '400' },
  preview: { fontSize: 14, lineHeight: 19, fontWeight: '400' },
});
