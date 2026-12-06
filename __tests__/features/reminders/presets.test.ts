import { reminderPresets } from '@/features/reminders/presets';

const presets = (now: Date) => reminderPresets(now).map(({ id, at }) => [id, at.toString()]);

describe('reminder presets', () => {
  it('offers an hour later, tonight, tomorrow morning and next Monday morning', () => {
    expect(presets(new Date(2026, 11, 5, 10, 30, 42))).toEqual([
      ['inAnHour', new Date(2026, 11, 5, 11, 30).toString()],
      ['tonight', new Date(2026, 11, 5, 21, 0).toString()],
      ['tomorrow', new Date(2026, 11, 6, 8, 0).toString()],
      ['nextWeek', new Date(2026, 11, 7, 8, 0).toString()],
    ]);
  });

  it('leaves tonight out from eight in the evening', () => {
    expect(presets(new Date(2026, 11, 5, 20, 0)).map(([id]) => id)).toEqual(['inAnHour', 'tomorrow', 'nextWeek']);
  });

  it('moves next week to the following Monday on a Monday', () => {
    const nextWeek = reminderPresets(new Date(2026, 11, 7, 9, 0)).find(({ id }) => id === 'nextWeek');
    expect(nextWeek?.at).toEqual(new Date(2026, 11, 14, 8, 0));
  });

  it('leaves next week out on a Sunday, when it is tomorrow morning', () => {
    expect(presets(new Date(2026, 11, 6, 9, 0)).map(([id]) => id)).toEqual(['inAnHour', 'tonight', 'tomorrow']);
  });

  it('crosses months and years', () => {
    const tomorrow = reminderPresets(new Date(2026, 11, 31, 22, 0)).find(({ id }) => id === 'tomorrow');
    expect(tomorrow?.at).toEqual(new Date(2027, 0, 1, 8, 0));
  });
});
