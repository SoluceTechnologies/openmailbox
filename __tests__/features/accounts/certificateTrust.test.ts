import { Security, ServerKind, type ServerEndpoint, type UntrustedCertificate } from '@openmailbox/mail-core';

import { formatFingerprint, keepTrust, trustEndpoints } from '@/features/accounts/certificateTrust';

import { makeUntrustedCertificate } from '../../helpers/fixtures';

const untrustedCertificate = (overrides: Partial<UntrustedCertificate> = {}) =>
  makeUntrustedCertificate({ host: 'mail.example.org', ...overrides });
const SHA256 = untrustedCertificate().certificate.sha256;

const imap: ServerEndpoint = { host: 'mail.example.org', port: 993, security: Security.Tls };
const smtp: ServerEndpoint = { host: 'Mail.Example.org', port: 465, security: Security.Tls };

describe('trustEndpoints', () => {
  it('pins a failing incoming server and the same host outgoing one', () => {
    expect(trustEndpoints({ imap, smtp }, untrustedCertificate())).toEqual({
      imap: { ...imap, trustedCertificate: SHA256 },
      smtp: { ...smtp, trustedCertificate: SHA256 },
    });
  });

  it('pins only a failing outgoing server, since the incoming one was verified first', () => {
    expect(trustEndpoints({ imap, smtp }, untrustedCertificate({ server: ServerKind.Smtp, port: 465 }))).toEqual({
      imap,
      smtp: { ...smtp, trustedCertificate: SHA256 },
    });
  });

  it('leaves another host alone', () => {
    const outgoing = { ...smtp, host: 'smtp.example.org', trustedCertificate: 'previous' };
    const servers = trustEndpoints({ imap, smtp: outgoing }, untrustedCertificate());
    expect(servers.imap.trustedCertificate).toBe(SHA256);
    expect(servers.smtp).toEqual(outgoing);

    const failingOutgoing = trustEndpoints(
      { imap: { ...imap, host: 'imap.example.org' }, smtp: outgoing },
      untrustedCertificate({ server: ServerKind.Smtp, host: 'smtp.example.org', port: 465 }),
    );
    expect(failingOutgoing.smtp.trustedCertificate).toBe(SHA256);
    expect(failingOutgoing.imap.trustedCertificate).toBeUndefined();
  });

  it('keeps the certificate a same host server already trusts', () => {
    const servers = trustEndpoints(
      { imap: { ...imap, trustedCertificate: 'imap-certificate' }, smtp: { ...smtp, trustedCertificate: 'imap-certificate' } },
      untrustedCertificate({ server: ServerKind.Smtp, port: 465, previouslyTrusted: true }),
    );
    expect(servers.smtp.trustedCertificate).toBe(SHA256);
    expect(servers.imap.trustedCertificate).toBe('imap-certificate');
  });
});

describe('keepTrust', () => {
  const trustedEndpoint: ServerEndpoint = { ...imap, trustedCertificate: SHA256 };

  it('drops the pin when host or port change', () => {
    expect(keepTrust(trustedEndpoint, { ...trustedEndpoint, host: 'imap.example.org' }).trustedCertificate).toBeUndefined();
    expect(keepTrust(trustedEndpoint, { ...trustedEndpoint, port: 143 }).trustedCertificate).toBeUndefined();
    expect(keepTrust(trustedEndpoint, { ...imap, host: 'MAIL.example.org' }).trustedCertificate).toBe(SHA256);
  });

  it('keeps it for security changes', () => {
    expect(keepTrust(trustedEndpoint, { ...imap, security: Security.StartTls })).toEqual({
      ...imap,
      security: Security.StartTls,
      trustedCertificate: SHA256,
    });
  });
});

describe('formatFingerprint', () => {
  it('groups pairs', () => {
    expect(formatFingerprint('ab01cd')).toBe('AB:01:CD');
    expect(formatFingerprint(SHA256).replace(/\n/g, ':')).toHaveLength(95);
  });

  it('breaks rows only between bytes, eight bytes per row', () => {
    const rows = formatFingerprint('0123456789abcdef'.repeat(4)).split('\n');
    expect(rows).toHaveLength(4);
    rows.forEach((row) => expect(row).toMatch(/^([0-9A-F]{2}:){7}[0-9A-F]{2}$/));
  });
});
