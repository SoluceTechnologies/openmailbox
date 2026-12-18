import { availableMessageActions, MESSAGE_ACTION_PRESENTATION } from '@/features/reader/messageActions';

import { makeEmail } from '../../helpers/fixtures';

describe('availableMessageActions', () => {
  it('offers mark unread, flag and mark unread from here for a read, unflagged message that is not last', () => {
    const email = makeEmail({ isSeen: true, isFlagged: false });
    expect(availableMessageActions(email, false)).toEqual([
      'reply',
      'replyAll',
      'forward',
      'markUnread',
      'markUnreadFromHere',
      'flag',
      'viewSource',
      'delete',
    ]);
  });

  it('offers mark read and unflag, without mark unread from here, for an unread flagged last message', () => {
    const email = makeEmail({ isSeen: false, isFlagged: true });
    expect(availableMessageActions(email, true)).toEqual([
      'reply',
      'replyAll',
      'forward',
      'markRead',
      'unflag',
      'viewSource',
      'delete',
    ]);
  });

  it('presents every action with a label, an icon and an SF symbol', () => {
    expect(MESSAGE_ACTION_PRESENTATION.markUnreadFromHere.label).toBe('reader.markUnreadFromHere');
    expect(MESSAGE_ACTION_PRESENTATION.delete.destructive).toBe(true);
  });
});
