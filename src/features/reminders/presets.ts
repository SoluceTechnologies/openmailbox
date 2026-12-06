export type ReminderPresetId = 'inAnHour' | 'tonight' | 'tomorrow' | 'nextWeek';

export interface ReminderPreset {
  id: ReminderPresetId;
  at: Date;
}

const EVENING = 21;
const LATEST_FOR_TONIGHT = 20;
const MORNING = 8;
const MONDAY = 1;

function at(base: Date, dayOffset: number, hour: number): Date {
  const date = new Date(base);
  date.setDate(date.getDate() + dayOffset);
  date.setHours(hour, 0, 0, 0);
  return date;
}

export function reminderPresets(now: Date): ReminderPreset[] {
  const inAnHour = new Date(now);
  inAnHour.setSeconds(0, 0);
  inAnHour.setMinutes(inAnHour.getMinutes() + 60);
  const daysToMonday = (MONDAY - now.getDay() + 7) % 7 || 7;
  const presets: ReminderPreset[] = [
    { id: 'inAnHour', at: inAnHour },
    ...(now.getHours() < LATEST_FOR_TONIGHT ? [{ id: 'tonight' as const, at: at(now, 0, EVENING) }] : []),
    { id: 'tomorrow', at: at(now, 1, MORNING) },
    { id: 'nextWeek', at: at(now, daysToMonday, MORNING) },
  ];
  return presets.filter((preset, index) => presets.findIndex((other) => other.at.getTime() === preset.at.getTime()) === index);
}
