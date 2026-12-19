import { Mail, type LucideIcon } from 'lucide-react-native';
import type { EmailSummary } from '@openmailbox/mail-core';

import { THREAD_ACTION_PRESENTATION, type SFSymbol } from '@/features/threads/threadActions';

export type MessageActionId =
  | 'reply'
  | 'replyAll'
  | 'forward'
  | 'markRead'
  | 'markUnread'
  | 'markUnreadFromHere'
  | 'flag'
  | 'unflag'
  | 'viewSource'
  | 'delete';

export function availableMessageActions(email: Pick<EmailSummary, 'isSeen' | 'isFlagged'>, isLast: boolean): MessageActionId[] {
  const actions: MessageActionId[] = ['reply', 'replyAll', 'forward', email.isSeen ? 'markUnread' : 'markRead'];
  if (!isLast) actions.push('markUnreadFromHere');
  actions.push(email.isFlagged ? 'unflag' : 'flag', 'viewSource', 'delete');
  return actions;
}

export const MESSAGE_ACTION_PRESENTATION: Record<
  MessageActionId,
  { label: string; Icon: LucideIcon; symbol: SFSymbol; destructive?: boolean }
> = {
  reply: THREAD_ACTION_PRESENTATION.reply,
  replyAll: THREAD_ACTION_PRESENTATION.replyAll,
  forward: THREAD_ACTION_PRESENTATION.forward,
  markRead: THREAD_ACTION_PRESENTATION.markRead,
  markUnread: THREAD_ACTION_PRESENTATION.markUnread,
  markUnreadFromHere: { label: 'reader.markUnreadFromHere', Icon: Mail, symbol: 'envelope.badge' },
  flag: THREAD_ACTION_PRESENTATION.flag,
  unflag: THREAD_ACTION_PRESENTATION.unflag,
  viewSource: THREAD_ACTION_PRESENTATION.viewSource,
  delete: THREAD_ACTION_PRESENTATION.delete,
};
