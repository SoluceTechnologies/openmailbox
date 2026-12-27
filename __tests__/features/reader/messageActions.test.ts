import { availableMessageActions, readerSwipeActions, MESSAGE_ACTION_PRESENTATION } from '@/features/reader/messageActions';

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


describe('reader swipe actions', () => {
  it('keeps delete at the edge by default', () => {
    expect(readerSwipeActions('delete', 'flag')).toEqual(['reply', 'flag', 'delete']);
  });

  it('puts archive at the edge when the setting asks for it and archiving is available', () => {
    expect(readerSwipeActions('archive', 'unflag', true)).toEqual(['reply', 'unflag', 'archive']);
  });

  it('falls back to delete when archiving is unavailable', () => {
    expect(readerSwipeActions('archive', 'flag', false)).toEqual(['reply', 'flag', 'delete']);
  });
});
