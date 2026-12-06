import { useState } from 'react';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { DatePickerDialog, Host, TimePickerDialog } from '@expo/ui/jetpack-compose';
import { CalendarClock } from 'lucide-react-native';

import { FormSection, ListRow } from '@/ui/components';
import { uses24HourClock } from '@/utils/dates';

import type { CustomTimePickerProps } from './CustomTimePicker';

export function CustomTimePicker({ minimum, initial, onPick }: CustomTimePickerProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [day, setDay] = useState<Date | null>(null);
  const [picking, setPicking] = useState<'date' | 'time' | null>(null);

  return (
    <FormSection>
      <ListRow
        title={t('reminders.custom')}
        leading={<CalendarClock size={22} color={colors.primary} />}
        onPress={() => setPicking('date')}
      />
      {picking === 'date' ? (
        <Host matchContents>
          <DatePickerDialog
            initialDate={initial.toISOString()}
            selectableDates={{ start: new Date(minimum.getFullYear(), minimum.getMonth(), minimum.getDate()) }}
            color={colors.primary}
            onDateSelected={(selected) => {
              setDay(new Date(selected.getUTCFullYear(), selected.getUTCMonth(), selected.getUTCDate()));
              setPicking('time');
            }}
            onDismissRequest={() => setPicking(null)}
          />
        </Host>
      ) : null}
      {picking === 'time' && day ? (
        <Host matchContents>
          <TimePickerDialog
            initialDate={initial.toISOString()}
            is24Hour={uses24HourClock()}
            color={colors.primary}
            onDateSelected={(time) => {
              setPicking(null);
              onPick(new Date(day.getFullYear(), day.getMonth(), day.getDate(), time.getHours(), time.getMinutes()));
            }}
            onDismissRequest={() => setPicking(null)}
          />
        </Host>
      ) : null}
    </FormSection>
  );
}
