import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Reply } from 'lucide-react-native';
import { Button, Host, Menu } from '@expo/ui/swift-ui';
import { labelStyle } from '@expo/ui/swift-ui/modifiers';
import type { EmailSummary } from '@openmailbox/mail-core';

import {
  availableMessageActions,
  MESSAGE_ACTION_PRESENTATION,
  type MessageActionId,
} from '@/features/reader/messageActions';
import { Select } from '@/ui/components';
import { NATIVE_CHROME } from '@/ui/nativeChrome';

interface MessageMenuProps {
  email: EmailSummary;
  isLast: boolean;
  onAction: (action: MessageActionId) => void;
}

function MessageMenuComponent({ email, isLast, onAction }: MessageMenuProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { isSeen, isFlagged } = email;

  const actions = useMemo(
    () => availableMessageActions({ isSeen, isFlagged }, isLast),
    [isSeen, isFlagged, isLast],
  );

  if (!NATIVE_CHROME) {
    return (
      <Select<MessageActionId | null>
        value={null}
        variant="icon"
        accessibilityLabel={t('reader.messageActions')}
        trigger={<Reply size={20} color={colors.primary} />}
        options={actions.map((action) => {
          const { label, Icon, destructive } = MESSAGE_ACTION_PRESENTATION[action];
          return {
            value: action,
            label: t(label),
            leading: (size: number) => (
              <View style={[styles.icon, { width: size }]}>
                <Icon size={20} color={destructive ? colors.notification : colors.text} />
              </View>
            ),
          };
        })}
        onChange={(action) => action && onAction(action)}
      />
    );
  }

  return (
    <Host matchContents>
      <Menu systemImage="arrowshape.turn.up.left" label={t('reader.messageActions')} modifiers={[labelStyle('iconOnly')]}>
        {actions.map((action) => {
          const { label, symbol, destructive } = MESSAGE_ACTION_PRESENTATION[action];
          return (
            <Button
              key={action}
              systemImage={symbol}
              label={t(label)}
              role={destructive ? 'destructive' : undefined}
              onPress={() => onAction(action)}
            />
          );
        })}
      </Menu>
    </Host>
  );
}

export const MessageMenu = memo(MessageMenuComponent);

const styles = StyleSheet.create({
  icon: { alignItems: 'center' },
});
