import { StyleSheet } from 'react-native';
import { screen } from '@testing-library/react-native';

import { ThreadRow, type RowSurface } from '@/features/threads/components/ThreadRow';
import { lightTheme } from '@/theme';
import { formatListDate } from '@/utils/dates';
import i18n from '@/utils/i18n';

import { makeEmail, makeThread } from '../../helpers/fixtures';
import { renderWithProviders } from '../../helpers/render';

const surface = { style: {} } as unknown as RowSurface;

const styleOf = (text: string) => StyleSheet.flatten(screen.getByText(text).props.style);

describe('ThreadRow unread emphasis', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en');
  });

  it('sets an unread row apart with the date and the preview as well as the sender and subject', () => {
    const unread = makeThread({
      latest: makeEmail({ isSeen: false, subject: 'Unread subject', preview: 'Unread preview' }),
      unreadCount: 1,
    });
    renderWithProviders(<ThreadRow thread={unread} surface={surface} onOpen={() => {}} />);
    const dateStyle = styleOf(formatListDate(unread.lastReceivedAt));
    expect(styleOf('Claire Dubois').fontWeight).toBe('700');
    expect(styleOf('Unread subject').fontWeight).toBe('600');
    expect(styleOf('Unread preview').fontWeight).toBe('500');
    expect(dateStyle.fontWeight).toBe('600');
    expect(dateStyle.color).toBe(lightTheme.colors.text);
  });

  it('leaves a read row at the regular weights and date color', () => {
    const read = makeThread({
      latest: makeEmail({ isSeen: true, subject: 'Read subject', preview: 'Read preview' }),
      unreadCount: 0,
    });
    renderWithProviders(<ThreadRow thread={read} surface={surface} onOpen={() => {}} />);
    const dateStyle = styleOf(formatListDate(read.lastReceivedAt));
    expect(styleOf('Claire Dubois').fontWeight).toBe('600');
    expect(styleOf('Read subject').fontWeight).toBe('400');
    expect(styleOf('Read preview').fontWeight).toBe('400');
    expect(dateStyle.fontWeight).toBe('400');
    expect(dateStyle.color).toBe(lightTheme.colors.textSecondary);
  });
});
