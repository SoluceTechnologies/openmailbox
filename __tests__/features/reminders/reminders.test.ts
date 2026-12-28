import * as Notifications from 'expo-notifications';

import { mailCore } from '@/core/mailCore';
import { clearReminder, setReminder, snoozeThread, surfaceReminders } from '@/features/reminders/reminders';
import i18n from '@/utils/i18n';

import { makeEmail, makeThread } from '../../helpers/fixtures';

const core = mailCore() as unknown as Record<string, jest.Mock>;
const notifications = Notifications as unknown as Record<string, jest.Mock>;

describe('reminders', () => {
  const thread = makeThread({
    latest: makeEmail({ id: 'email-9', from: [{ name: 'Claire Dubois', email: 'claire@example.com' }], subject: 'Project Atlas' }),
  });

  beforeAll(() => i18n.changeLanguage('en'));

  beforeEach(() => {
    jest.clearAllMocks();
    core.clearThreadReminders.mockResolvedValue([]);
    core.pendingReminders.mockResolvedValue([]);
    notifications.getAllScheduledNotificationsAsync.mockResolvedValue([]);
  });

  it('replaces the reminder of the thread and schedules its notification', async () => {
    core.clearThreadReminders.mockResolvedValue(['email-3']);
    const at = new Date(Date.now() + 3_600_000);

    await setReminder(thread, at);

    expect(core.clearThreadReminders).toHaveBeenCalledWith(thread.threadId);
    expect(notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('reminder-email-3');
    expect(core.setReminder).toHaveBeenCalledWith('email-9', at.getTime());
    expect(notifications.scheduleNotificationAsync).toHaveBeenCalledWith({
      identifier: 'reminder-email-9',
      content: {
        title: '⏰ Reminder · Claire Dubois',
        body: 'Project Atlas',
        sound: true,
        data: { accountId: thread.accountId, mailboxId: thread.mailboxId, threadId: thread.threadId, emailId: 'email-9' },
      },
      trigger: { type: 'date', date: at },
    });
  });

  it('snoozes the thread in its mailbox and notifies about the message the core chose', async () => {
    core.snoozeThread.mockResolvedValue('email-7');
    const until = new Date(Date.now() + 3_600_000);

    await snoozeThread(thread, until);

    expect(core.snoozeThread).toHaveBeenCalledWith(thread.mailboxId, thread.threadId, until.getTime());
    expect(core.setReminder).not.toHaveBeenCalled();
    expect(notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: 'reminder-email-7', trigger: { type: 'date', date: until } }),
    );
  });

  it('surfaces a reminder set in the past right away instead of scheduling it', async () => {
    await setReminder(thread, new Date(Date.now() - 1_000));

    expect(core.surfaceDueReminders).toHaveBeenCalled();
    expect(notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it('cancels the notifications of a cleared thread', async () => {
    core.clearThreadReminders.mockResolvedValue(['email-9']);

    await clearReminder(thread);

    expect(notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('reminder-email-9');
  });

  it('drops the scheduled reminders whose mail is gone but keeps the pending ones and new mail', async () => {
    core.pendingReminders.mockResolvedValue(['email-1']);
    notifications.getAllScheduledNotificationsAsync.mockResolvedValue([
      { identifier: 'reminder-email-1' },
      { identifier: 'reminder-email-2' },
      { identifier: 'mail-summary' },
    ]);

    await surfaceReminders();

    expect(core.surfaceDueReminders).toHaveBeenCalled();
    expect(notifications.cancelScheduledNotificationAsync.mock.calls).toEqual([['reminder-email-2']]);
  });
});
