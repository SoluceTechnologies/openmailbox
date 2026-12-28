import {
  Authentication,
  Category,
  MailboxRole,
  Security,
  ServerKind,
  type Account,
  type EmailSummary,
  type Mailbox,
  type MailCoreLike,
  type NewMessage,
  type ThreadSummary,
  type UntrustedCertificate,
} from '@openmailbox/mail-core';

import { mailCore } from '@/core/mailCore';

export const core = mailCore() as jest.Mocked<MailCoreLike>;

const DAY = 24 * 60 * 60 * 1000;
export const NOW = Date.UTC(2026, 10, 6, 10, 30);

export function makeAccount(overrides: Partial<Account> = {}): Account {
  return {
    id: 'account-1',
    email: 'alice@example.com',
    displayName: 'Alice Martin',
    username: 'alice@example.com',
    imap: { host: 'imap.example.com', port: 993, security: Security.Tls },
    smtp: { host: 'smtp.example.com', port: 465, security: Security.Tls },
    color: 0,
    authentication: Authentication.Password,
    ...overrides,
  };
}

export function makeUntrustedCertificate(overrides: Partial<UntrustedCertificate> = {}): UntrustedCertificate {
  return {
    server: ServerKind.Imap,
    host: 'imap.example.com',
    port: 993,
    certificate: {
      sha256: 'ab01cd23ef45ab01cd23ef45ab01cd23ef45ab01cd23ef45ab01cd23ef45ab01',
      subject: 'CN=mail-front.internal.svc',
      issuer: 'CN=internal-service-signer',
      notBefore: Date.UTC(2026, 0, 5, 9, 0),
      notAfter: Date.UTC(2028, 0, 5, 9, 0),
    },
    previouslyTrusted: false,
    ...overrides,
  };
}

export function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
  return {
    id: 'mailbox-inbox',
    accountId: 'account-1',
    name: 'INBOX',
    depth: 0,
    role: MailboxRole.Inbox,
    selectable: true,
    totalCount: 12,
    unreadCount: 3,
    inUnified: false,
    ...overrides,
  };
}

export function makeEmail(overrides: Partial<EmailSummary> = {}): EmailSummary {
  return {
    id: 'email-1',
    accountId: 'account-1',
    threadId: 'thread-1',
    subject: 'Lancement du projet Atlas',
    from: [{ name: 'Claire Dubois', email: 'claire@atlas.example' }],
    to: [{ name: 'Alice Martin', email: 'alice@example.com' }],
    cc: [],
    replyTo: [],
    preview: "Voici l'ordre du jour de jeudi.",
    receivedAt: NOW - DAY / 4,
    isSeen: false,
    isFlagged: false,
    isAnswered: false,
    hasAttachment: false,
    category: Category.Primary,
    ...overrides,
  };
}

export function makeNewMessage(email: EmailSummary = makeEmail(), category: Category = Category.Primary): NewMessage {
  return { mailboxId: 'mailbox-inbox', email, category };
}

export function makeThread(overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  const latest = overrides.latest ?? makeEmail();
  return {
    key: `mailbox-inbox:${latest.threadId}`,
    threadId: latest.threadId,
    mailboxId: 'mailbox-inbox',
    accountId: latest.accountId,
    latest,
    messageCount: 1,
    unreadCount: latest.isSeen ? 0 : 1,
    isFlagged: latest.isFlagged,
    hasAttachment: latest.hasAttachment,
    lastReceivedAt: latest.receivedAt,
    category: Category.Primary,
    reminded: false,
    snoozed: false,
    ...overrides,
  };
}
