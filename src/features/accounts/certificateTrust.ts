import { ServerKind, type ServerEndpoint, type UntrustedCertificate } from '@openmailbox/mail-core';

export interface ServerEndpoints {
  imap: ServerEndpoint;
  smtp: ServerEndpoint;
}

const sameHost = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

export function trustEndpoints(servers: ServerEndpoints, untrusted: UntrustedCertificate): ServerEndpoints {
  const trust = (endpoint: ServerEndpoint, server: ServerKind): ServerEndpoint => {
    const serverFailed = untrusted.server === server;
    const sameHostNotYetTrusted = !endpoint.trustedCertificate && sameHost(endpoint.host, untrusted.host);
    return serverFailed || sameHostNotYetTrusted ? { ...endpoint, trustedCertificate: untrusted.certificate.sha256 } : endpoint;
  };
  return { imap: trust(servers.imap, ServerKind.Imap), smtp: trust(servers.smtp, ServerKind.Smtp) };
}

export function keepTrust(previous: ServerEndpoint, next: ServerEndpoint): ServerEndpoint {
  const sameServer = sameHost(previous.host, next.host) && previous.port === next.port;
  return { ...next, trustedCertificate: sameServer ? previous.trustedCertificate : undefined };
}

export function formatFingerprint(sha256: string): string {
  return sha256.toUpperCase().match(/.{1,2}/g)?.join(':') ?? '';
}
