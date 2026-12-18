import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Link, useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Check, Inbox } from 'lucide-react-native';
import type { Mailbox } from '@openmailbox/mail-core';

import { invalidateMailboxes } from '@/core/events';
import { mailCore } from '@/core/mailCore';
import { FormSection, ListRow, Sheet } from '@/ui/components';

function toggleInAllInboxes(mailbox: Mailbox) {
  mailCore()
    .setMailboxInUnified(mailbox.id, !mailbox.inUnified)
    .catch(() => undefined)
    .then(() => invalidateMailboxes(new Set()));
}

export function AllInboxesMenu({ mailbox, children }: { mailbox: Mailbox; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <Link href={`/mailbox/${mailbox.id}`} asChild>
      <Link.Trigger>
        <View>{children}</View>
      </Link.Trigger>
      <Link.Menu>
        <Link.MenuAction
          title={t('mailboxes.showInAllInboxes')}
          icon="tray.2"
          isOn={mailbox.inUnified}
          onPress={() => toggleInAllInboxes(mailbox)}
        />
      </Link.Menu>
    </Link>
  );
}

export function AllInboxesSheet({ mailbox, onClose }: { mailbox: Mailbox | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <Sheet visible={mailbox !== null} onClose={onClose} title={mailbox?.name}>
      {mailbox ? (
        <FormSection>
          <ListRow
            title={t('mailboxes.showInAllInboxes')}
            chevron={false}
            leading={<Inbox size={22} color={colors.primary} />}
            trailing={mailbox.inUnified ? <Check size={20} color={colors.primary} /> : undefined}
            accessibilityState={{ checked: mailbox.inUnified }}
            onPress={() => {
              onClose();
              toggleInAllInboxes(mailbox);
            }}
          />
        </FormSection>
      ) : null}
    </Sheet>
  );
}
