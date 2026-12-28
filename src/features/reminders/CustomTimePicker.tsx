import { useState } from 'react';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { DatePicker, Host } from '@expo/ui/swift-ui';
import { datePickerStyle } from '@expo/ui/swift-ui/modifiers';
import { CalendarClock, Check } from 'lucide-react-native';

import { FormSection, ListRow } from '@/ui/components';
import { formatReminderTime } from '@/utils/dates';

export interface CustomTimePickerProps {
  minimum: Date;
  initial: Date;
  onPick: (at: Date) => void;
  setLabel: string;
}

export function CustomTimePicker({ minimum, initial, onPick, setLabel }: CustomTimePickerProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState(initial);

  return (
    <FormSection>
      <ListRow
        title={t('reminders.custom')}
        leading={<CalendarClock size={22} color={colors.primary} />}
        chevron={!open}
        onPress={() => setOpen(!open)}
      />
      {open ? (
        <Host key={selection.toDateString()} matchContents={{ vertical: true }} style={{ width: '100%' }}>
          <DatePicker
            selection={selection}
            range={{ start: minimum }}
            displayedComponents={['date', 'hourAndMinute']}
            onDateChange={setSelection}
            modifiers={[datePickerStyle('graphical')]}
          />
        </Host>
      ) : null}
      {open ? (
        <ListRow
          title={setLabel}
          detail={formatReminderTime(selection.getTime())}
          leading={<Check size={22} color={colors.primary} />}
          chevron={false}
          onPress={() => onPick(selection)}
        />
      ) : null}
    </FormSection>
  );
}
