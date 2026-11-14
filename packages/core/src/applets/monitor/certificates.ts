import {
  MONITOR_CERTIFICATE_NAMES_MAX,
  MONITOR_CERTIFICATES_MAX,
  type MonitorCertificate,
  type MonitorCertificates,
} from '@suite/contracts';

import type { HardeningRead } from './remote/hardening';

// The certificates nginx serves (monitor applet design §4.8, MON-27): each TLS server block's certificate file, read
// on the server with `openssl x509` (remote/hardening.ts), so {brand} never reaches the app's domains. Of what openssl
// prints, the expiry, the issuer's name (someone else's text: shown as text only, never in a notification, a log or an
// error) and at most 20 names are kept. A certificate under /etc/letsencrypt has Certbot's renewal timer's last run.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NOT_AFTER = /^notAfter=([A-Z][a-z]{2}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4}) GMT$/;
const DNS_NAME = /^(?:\*\.)?[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*$/;
const ISSUER_MAX = 256;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;

/** An RFC 2253 name's attribute (`CN=R11,O=Let's Encrypt,C=US`), its escapes undone. */
function attribute(name: string, key: string): string | null {
  for (const part of name.split(/(?<!\\),/)) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === key)
      return part
        .slice(at + 1)
        .replace(/\\(.)/g, '$1')
        .trim();
  }
  return null;
}

/** What `openssl x509 -noout -enddate -issuer -nameopt RFC2253 -ext subjectAltName` printed; null without an expiry. */
export function parseCertificate(
  lines: readonly string[],
): Pick<MonitorCertificate, 'expiresAt' | 'issuer' | 'names'> | null {
  let expiresAt: string | null = null;
  let issuer: string | null = null;
  let names: string[] = [];
  for (const [at, line] of lines.entries()) {
    const end = NOT_AFTER.exec(line);
    if (end) {
      const [, month = '', day, hours, minutes, seconds, year] = end;
      const time = Date.UTC(
        Number(year),
        MONTHS.indexOf(month),
        Number(day),
        Number(hours),
        Number(minutes),
        Number(seconds),
      );
      if (MONTHS.includes(month) && Number.isFinite(time)) expiresAt = new Date(time).toISOString();
    } else if (line.startsWith('issuer=')) {
      const name = line.slice('issuer='.length);
      const text = attribute(name, 'CN') ?? attribute(name, 'O');
      issuer = text === null ? null : text.replace(CONTROL, '').slice(0, ISSUER_MAX) || null;
    } else if (/Subject Alternative Name:\s*$/.test(line))
      names = (lines[at + 1] ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.startsWith('DNS:'))
        .map((entry) => entry.slice('DNS:'.length))
        .filter((name) => name.length <= 253 && DNS_NAME.test(name))
        .slice(0, MONITOR_CERTIFICATE_NAMES_MAX);
  }
  return expiresAt === null ? null : { expiresAt, issuer, names };
}

/** Each TLS server block's certificate, by its first name; one nginx can't name a host for is left out. */
export function certificatesOf(read: HardeningRead, now: number): MonitorCertificates {
  const { facts, apps } = read;
  const timer = facts.timers.find((t) => t.timer === 'certbot') ?? facts.timers[0] ?? null;
  const certificates = new Map<string, MonitorCertificate>();
  for (const server of facts.servers) {
    const serverName = server.names[0];
    const path = server.certificates[0];
    if (!server.tls || serverName === undefined || path === undefined || certificates.has(serverName))
      continue;
    const lines = apps.certificates.get(path);
    const parsed = lines ? parseCertificate(lines) : null;
    certificates.set(serverName, {
      serverName,
      checkedName: serverName,
      expiresAt: parsed?.expiresAt ?? null,
      issuer: parsed?.issuer ?? null,
      names: parsed?.names ?? [],
      error: parsed ? null : 'unreadable',
      renewal:
        path.startsWith('/etc/letsencrypt/') && timer
          ? { timer: timer.timer, lastRunAt: timer.lastRunAt, ok: timer.ok }
          : { timer: null, lastRunAt: null, ok: null },
    });
  }
  return {
    checkedAt: new Date(now).toISOString(),
    certificates: [...certificates.values()].slice(0, MONITOR_CERTIFICATES_MAX),
  };
}
