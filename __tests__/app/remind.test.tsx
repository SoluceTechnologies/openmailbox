import { fireEvent, screen } from '@testing-library/react-native';

import RemindScreen from '../../app/remind';
import { useReminderTarget } from '@/features/reminders/reminderTarget';
import { clearReminder, setReminder } from '@/features/reminders/reminders';
import i18n from '@/utils/i18n';

import { makeThread, NOW } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => mockRouter,
}));
jest.mock('@/features/reminders/reminders', () => ({
  setReminder: jest.fn(async () => undefined),
  clearReminder: jest.fn(async () => undefined),
}));

describe('remind sheet', () => {
  beforeAll(async () => {
    jest.useFakeTimers({ now: NOW });
    await i18n.changeLanguage('en');
  });

  afterAll(() => jest.useRealTimers());

  beforeEach(() => jest.clearAllMocks());

  it('sets the chosen preset on the thread and closes', () => {
    const thread = makeThread();
    useReminderTarget.setState({ thread });
    renderWithProviders(<RemindScreen />);

    fireEvent.press(screen.getByRole('button', { name: /^Tomorrow/ }));

    const tomorrowMorning = new Date(NOW);
    tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
    tomorrowMorning.setHours(8, 0, 0, 0);
    expect(setReminder).toHaveBeenCalledWith(thread, tomorrowMorning);
    expect(mockRouter.back).toHaveBeenCalled();
    expect(screen.queryByText('Remove Reminder')).toBeNull();
  });

  it('removes an existing reminder', () => {
    const thread = makeThread({ remindAt: NOW + 3_600_000 });
    useReminderTarget.setState({ thread });
    renderWithProviders(<RemindScreen />);

    fireEvent.press(screen.getByRole('button', { name: 'Remove Reminder' }));

    expect(clearReminder).toHaveBeenCalledWith(thread);
    expect(mockRouter.back).toHaveBeenCalled();
  });
});
