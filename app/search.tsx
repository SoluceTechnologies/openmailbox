import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useTheme } from 'expo-router';
import type { SearchBarCommands } from 'react-native-screens';
import { useTranslation } from 'react-i18next';

import { SearchResults, useSearchResults } from '@/features/search/SearchResults';
import { NativeSelectionToolbar, SelectionToolbar, useSelectionActions } from '@/features/threads/components/SelectionToolbar';
import { everySelected, selectedAmong, useThreadSelection } from '@/features/threads/useThreadSelection';
import { NATIVE_CHROME, translucentHeader } from '@/ui/nativeChrome';
import { IconButton, ScreenHeader, TextField, ViewContainer } from '@/ui/components';
import { goBack } from '@/utils/navigation';

export default function SearchScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { query: initialQuery = '' } = useLocalSearchParams<{ query?: string }>();
  const [query, setQuery] = useState(initialQuery);
  const searchBar = useRef<SearchBarCommands>(null);
  const search = useSearchResults(query);
  const selection = useThreadSelection();
  const selectedThreads = selectedAmong(selection.selected, search.threads);
  const selectionActions = useSelectionActions(selectedThreads, selection.end);
  const allSelected = selection.active && everySelected(selection.selected, search.threads);
  const toggleAll = () => selection.toggleAll(search.threads);
  const selectLabel = selection.active ? t('threads.selectDone') : t('threads.select');
  const toggleSelecting = selection.active ? selection.end : selection.start;
  const nothingToSelect = !selection.active && search.threads.length === 0;

  useEffect(() => {
    if (selection.active || !query) return;
    const frame = requestAnimationFrame(() => searchBar.current?.setText(query));
    return () => cancelAnimationFrame(frame);
  }, [selection.active]);

  if (NATIVE_CHROME) {
    return (
      <ViewContainer>
        <SearchResults search={search} selection={selection} />
        {selectionActions.picker}
        <Stack.Screen
          options={{
            headerShown: true,
            title: t('search.title'),
            ...translucentHeader(colors.background),
            headerBackButtonDisplayMode: 'minimal',
            headerBackVisible: !selection.active,
          }}
        />
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button onPress={toggleSelecting} disabled={nothingToSelect}>
            {selectLabel}
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
        {selection.active ? (
          <>
            <Stack.Toolbar placement="left">
              <Stack.Toolbar.Button onPress={toggleAll}>{allSelected ? t('threads.deselectAll') : t('threads.selectAll')}</Stack.Toolbar.Button>
            </Stack.Toolbar>
            <NativeSelectionToolbar actions={selectionActions} />
          </>
        ) : (
          <Stack.SearchBar
            ref={searchBar}
            placeholder={t('search.placeholder')}
            autoFocus={!initialQuery}
            hideWhenScrolling={false}
            hideNavigationBar={false}
            onChangeText={(event) => setQuery(event.nativeEvent.text)}
            onCancelButtonPress={goBack}
          />
        )}
      </ViewContainer>
    );
  }

  return (
    <ViewContainer>
      <SafeAreaView edges={['top']} style={styles.flex}>
        <ScreenHeader
          onBack={selection.active ? undefined : goBack}
          title={t('search.title')}
          left={
            selection.active ? (
              <IconButton glass round size={40} label={allSelected ? t('threads.deselectAll') : t('threads.selectAll')} onPress={toggleAll} />
            ) : undefined
          }
          right={<IconButton glass round size={40} label={selectLabel} onPress={toggleSelecting} disabled={nothingToSelect} />}
        />
        <View style={styles.field}>
          <TextField
            value={query}
            onChangeText={setQuery}
            editable={!selection.active}
            autoFocus={!initialQuery}
            autoCorrect={false}
            returnKeyType="search"
            placeholder={t('search.placeholder')}
            accessibilityLabel={t('search.placeholder')}
          />
        </View>
        <SearchResults search={search} selection={selection} />
      </SafeAreaView>
      {selection.active ? <SelectionToolbar threads={selectedThreads} onDone={selection.end} /> : null}
    </ViewContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  field: { paddingHorizontal: 16, paddingBottom: 8 },
});
