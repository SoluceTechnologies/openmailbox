import { Alert } from 'react-native';
import type { TFunction } from 'i18next';

import type { RecipientKey } from './recipientKeys';

function confirmSending(title: string, message: string, t: TFunction): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(
      title,
      message,
      [
        { text: t('common.cancel'), style: 'cancel', onPress: () => resolve(false) },
        { text: t('openpgp.sendAnyway'), style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
}

/** Asks before sending a subject, which was encrypted where it came from, in the open. */
export function confirmReadableSubject(t: TFunction): Promise<boolean> {
  return confirmSending(t('openpgp.readableSubjectTitle'), t('openpgp.readableSubject'), t);
}

/** Asks before encrypting to a key which doesn't name the recipient. True if none, or confirmed. */
export function confirmMismatch(keys: RecipientKey[], t: TFunction): Promise<boolean> {
  const wrong = keys.filter((key) => key.mismatch);
  if (wrong.length === 0) return Promise.resolve(true);
  const message = wrong.map((key) => t('openpgp.keyMismatch', { address: key.address, owner: key.owner })).join('\n\n');
  return confirmSending(t('openpgp.keyMismatchTitle'), message, t);
}
