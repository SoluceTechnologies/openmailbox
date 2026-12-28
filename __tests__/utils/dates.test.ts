import dayjs from 'dayjs';

import { applyTimeFormat, formatDay, formatFullDate, formatListDate, formatReminderTime, formatTime, uses24HourClock } from '@/utils/dates';
import i18n, { dayjsLocale } from '@/utils/i18n';

const NOW = new Date(2026, 10, 6, 15, 30);

describe('dates', () => {
  beforeAll(async () => {
    jest.useFakeTimers({ now: NOW });
    await i18n.changeLanguage('en');
  });

  afterAll(() => jest.useRealTimers());

  it('shows the time for messages received today', () => {
    expect(formatListDate(new Date(2026, 10, 6, 9, 5).getTime())).toBe('9:05 AM');
  });

  it('says Yesterday for the day before', () => {
    expect(formatListDate(new Date(2026, 10, 5, 23, 59).getTime())).toBe('Yesterday');
  });

  it('shows the weekday within the last week', () => {
    expect(formatListDate(new Date(2026, 10, 2, 12, 0).getTime())).toBe('Monday');
  });

  it('shows the date for older messages', () => {
    expect(formatListDate(new Date(2026, 9, 20, 12, 0).getTime())).toBe('10/20/2026');
  });

  it('shows day-first dates for older messages in the United Kingdom', () => {
    dayjs.locale(dayjsLocale('en', 'GB'));
    expect(formatListDate(new Date(2026, 9, 20, 12, 0).getTime())).toBe('20/10/2026');
    dayjs.locale(dayjsLocale('en', 'US'));
    expect(formatListDate(new Date(2026, 9, 20, 12, 0).getTime())).toBe('10/20/2026');
  });

  it('formats the full date and time for the reader', () => {
    expect(formatFullDate(new Date(2026, 10, 6, 9, 5).getTime())).toBe('November 6, 2026 9:05 AM');
    expect(formatTime(new Date(2026, 10, 6, 21, 42).getTime())).toBe('9:42 PM');
  });

  describe('in Finnish', () => {
    beforeAll(() => dayjs.locale(dayjsLocale('fi', 'FI')));
    afterAll(() => dayjs.locale('en'));

    it('writes dates and times without leading zeros', () => {
      expect(formatListDate(new Date(2026, 9, 4, 12, 0).getTime())).toBe('4.10.2026');
      expect(formatTime(new Date(2026, 9, 4, 8, 5).getTime())).toBe('8.05');
      expect(formatFullDate(new Date(2026, 9, 4, 8, 5).getTime())).toBe('4. lokakuuta 2026, klo 8.05');
      expect(formatDay(new Date(2026, 9, 4, 8, 5).getTime())).toBe('Su 4.10.2026');
    });

    it('writes the day of a reminder in numbers', () => {
      expect(formatReminderTime(new Date(2026, 10, 9, 8, 0).getTime())).toBe('ma 9.11. klo 8.00');
    });
  });

  describe('time format', () => {
    afterEach(() => {
      dayjs.locale('en');
      applyTimeFormat('system');
    });

    it('tells the native time pickers which clock to use', () => {
      expect(uses24HourClock()).toBe(false);
      applyTimeFormat('24h');
      expect(uses24HourClock()).toBe(true);
      dayjs.locale('fr');
      applyTimeFormat('12h');
      expect(uses24HourClock()).toBe(false);
    });

    it('shows a 24-hour clock in English when asked', () => {
      applyTimeFormat('24h');
      expect(formatTime(new Date(2026, 10, 6, 21, 42).getTime())).toBe('21:42');
      expect(formatFullDate(new Date(2026, 10, 6, 9, 5).getTime())).toBe('November 6, 2026 09:05');
    });

    it('shows a 12-hour clock in a 24-hour language and keeps its own wording', () => {
      dayjs.locale('pt');
      applyTimeFormat('12h');
      expect(formatTime(new Date(2026, 10, 6, 21, 42).getTime())).toBe('9:42 PM');
      expect(formatFullDate(new Date(2026, 10, 6, 21, 42).getTime())).toBe('6 de novembro de 2026 às 9:42 PM');
    });

    it('keeps the language format when it already uses the chosen clock', () => {
      dayjs.locale('ru');
      applyTimeFormat('24h');
      expect(formatTime(new Date(2026, 10, 6, 9, 5).getTime())).toBe('9:05');
    });
  });
});
