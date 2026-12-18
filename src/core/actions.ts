import { Keyword, type Draft, type ThreadSummary } from '@openmailbox/mail-core';

import { mailCore } from './mailCore';

export type ThreadReference = Pick<ThreadSummary, 'mailboxId' | 'threadId'> & { emailIds?: string[]; unified?: boolean };

export const wholeConversation = (thread: ThreadSummary): ThreadReference => thread;

export const conversationInAllInboxes = (thread: ThreadSummary): ThreadReference => ({
  mailboxId: thread.mailboxId,
  threadId: thread.threadId,
  unified: true,
});

export const shownMessage = (thread: ThreadSummary): ThreadReference => ({
  mailboxId: thread.mailboxId,
  threadId: thread.threadId,
  emailIds: [thread.latest.id],
});

function setKeywordsOf(reference: ThreadReference, add: Keyword[], remove: Keyword[]): Promise<void> {
  if (reference.emailIds) return mailCore().setKeywords(reference.emailIds, add, remove);
  return reference.unified
    ? mailCore().setUnifiedThreadKeywords(reference.mailboxId, reference.threadId, add, remove)
    : mailCore().setThreadKeywords(reference.mailboxId, reference.threadId, add, remove);
}

export function setThreadRead(thread: ThreadReference, read: boolean): Promise<void> {
  const keywords = [Keyword.Seen];
  return setKeywordsOf(thread, read ? keywords : [], read ? [] : keywords);
}

export function setThreadFlagged(thread: ThreadReference, flagged: boolean): Promise<void> {
  const keywords = [Keyword.Flagged];
  return setKeywordsOf(thread, flagged ? keywords : [], flagged ? [] : keywords);
}

export function sendDraft(draft: Draft): Promise<void> {
  return mailCore().send(draft);
}

export function saveDraft(draft: Draft): Promise<void> {
  return mailCore().saveDraft(draft);
}
