import { StyleSheet } from 'react-native';
import { screen } from '@testing-library/react-native';

import { ThreadRow, type RowSurface } from '@/features/threads/components/ThreadRow';
import i18n from '@/utils/i18n';

import { makeThread } from '../../helpers/fixtures';
import { renderWithProviders } from '../../helpers/render';

const surface = { style: {} } as unknown as RowSurface;

describe('ThreadRow account indicator', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en');
  });

  it('shows the account as a vertical edge bar instead of a dot', () => {
    renderWithProviders(<ThreadRow thread={makeThread()} surface={surface} accountAccent="#af52de" onOpen={() => {}} />);
    const bar = StyleSheet.flatten(screen.getByTestId('account-indicator').props.style);
    expect(bar).toMatchObject({ position: 'absolute', left: 0, width: 3, backgroundColor: '#af52de' });
    screen.unmount();
    renderWithProviders(<ThreadRow thread={makeThread()} surface={surface} onOpen={() => {}} />);
    expect(screen.queryByTestId('account-indicator')).toBeNull();
  });
});
