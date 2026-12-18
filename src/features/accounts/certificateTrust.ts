import { ServerKind, type ServerEndpoint, type UntrustedCertificate } from '@openmailbox/mail-core';

export interface ServerEndpoints {
  imap: ServerEndpoint;
  smtp: ServerEndpoint;
}

const sameHost = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

export function serverPinnedByCopy(servers: ServerEndpoints, untrusted: UntrustedCertificate): ServerKind | null {
  if (untrusted.server !== ServerKind.Imap) return null;
  return !servers.smtp.trustedCertificate && sameHost(servers.smtp.host, untrusted.host) ? ServerKind.Smtp : null;
}

export function trustEndpoints(servers: ServerEndpoints, untrusted: UntrustedCertificate): ServerEndpoints {
  const copyTarget = serverPinnedByCopy(servers, untrusted);
  const trust = (endpoint: ServerEndpoint, server: ServerKind): ServerEndpoint =>
    untrusted.server === server || copyTarget === server
      ? { ...endpoint, trustedCertificate: untrusted.certificate.sha256 }
      : endpoint;
  return { imap: trust(servers.imap, ServerKind.Imap), smtp: trust(servers.smtp, ServerKind.Smtp) };
}

export function keepTrust(previous: ServerEndpoint, next: ServerEndpoint): ServerEndpoint {
  const sameServer = sameHost(previous.host, next.host) && previous.port === next.port;
  return { ...next, trustedCertificate: sameServer ? previous.trustedCertificate : undefined };
}

const BYTES_PER_ROW = 8;

export function formatFingerprint(sha256: string): string {
  const bytes = sha256.toUpperCase().match(/.{1,2}/g) ?? [];
  const rows: string[] = [];
  for (let start = 0; start < bytes.length; start += BYTES_PER_ROW) {
    rows.push(bytes.slice(start, start + BYTES_PER_ROW).join(':'));
  }
  return rows.join('\n');
}
