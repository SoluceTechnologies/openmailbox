import type { EmailSummary } from '@openmailbox/mail-core';

export type ThreadItem =
  | { kind: 'message'; email: EmailSummary }
  | { kind: 'fold'; key: string; emailIds: string[] };

const PINNED_TAIL = 3;

export function openingState(emails: EmailSummary[], openedId?: string) {
  const pinned = new Set<string>();
  const expanded = new Set<string>();
  if (emails.length === 0) return { expanded, pinned, target: undefined };
  const latestId = emails[emails.length - 1].id;
  let firstUnreadId: string | undefined;
  for (let index = 0; index < emails.length; index++) {
    const email = emails[index];
    if (!email.isSeen) {
      pinned.add(email.id);
      firstUnreadId ??= email.id;
    }
    if (index === 0 || index >= emails.length - PINNED_TAIL) pinned.add(email.id);
  }
  if (firstUnreadId !== undefined) expanded.add(firstUnreadId);
  expanded.add(latestId);
  if (openedId === undefined) return { expanded, pinned, target: firstUnreadId ?? latestId };
  expanded.add(openedId);
  pinned.add(openedId);
  const opened = emails.find((email) => email.id === openedId);
  return { expanded, pinned, target: opened?.isSeen ? openedId : (firstUnreadId ?? latestId) };
}

export function layoutThread(
  emails: EmailSummary[],
  pinned: Set<string>,
  unfolded: Set<string>,
): ThreadItem[] {
  const items: ThreadItem[] = [];
  let run: EmailSummary[] = [];
  const flush = () => {
    if (run.length >= 3 && !unfolded.has(run[0].id)) {
      items.push({ kind: 'fold', key: run[0].id, emailIds: run.map((email) => email.id) });
    } else {
      for (const email of run) items.push({ kind: 'message', email });
    }
    run = [];
  };
  for (const email of emails) {
    if (pinned.has(email.id)) {
      flush();
      items.push({ kind: 'message', email });
    } else {
      run.push(email);
    }
  }
  flush();
  return items;
}
