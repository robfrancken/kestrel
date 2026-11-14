import { createHash } from 'node:crypto';

import { appletName, brand } from '@suite/brand';

// The managed header (deploy Phase 2 plan §3.2, D9): the first line of every file {applet.deploy} writes,
//
//   # <exe>-managed v1 sha256:<64 hex> · {brand} {applet.deploy} · <Project name> · <environment key> · do not edit: …
//
// with `;` for the PHP-FPM pool and Supervisor's ini files, and `//` for apt's (deploy Phase 3 plan §1.2 item 13).
// The body is everything after that line, and the hash is SHA-256 of its UTF-8 bytes, so drift is a hand edit of the
// body. Only `<exe>-managed v1 sha256:<hash>` is read as the header: the rest of the line is for people, with the
// display names read at render time, so a rename of the product or the Project changes no hash. The header comes
// first: the renewal hook (PR 11) has no `#!` line, as certbot runs its hooks through the shell, which reads a file
// without one as a shell script. A body that starts with `#!` (the monitor login's read helper, which sudo runs
// itself; monitor applet design §4.8) keeps that line first, and the header follows it: the hash still covers the
// whole body.

export interface HeaderLabel {
  project: string;
  environmentKey: string;
}

export interface ManagedText {
  hash: string;
  body: string;
  /** The Project and environment the header names, for people; null for a Server-level file. */
  label: HeaderLabel | null;
}

const VERSION = 'v1';
const SEPARATOR = ' · ';
const DO_NOT_EDIT = 'do not edit: edits show as drift';
const LABEL_MAX = 200;
const ENVIRONMENT_MAX = 100;
const escaped = brand.executableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HEADER = new RegExp(`^(?:[#;]|//) ${escaped}-managed ${VERSION} sha256:([0-9a-f]{64})(.*)$`);

/** Control characters (a newline would end the header) become spaces, and the text is cut to `max`. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]+/g;
const oneLine = (text: string, max: number): string => text.replace(CONTROL, ' ').trim().slice(0, max);

export const bodyHash = (body: string): string => createHash('sha256').update(body, 'utf8').digest('hex');

/**
 * `;` in the ini files (PHP-FPM pools and Supervisor programs), `//` in apt's configuration, and `#` in nginx, cron,
 * shell, sshd, systemd and apt source files.
 */
export function commentOf(path: string): '#' | ';' | '//' {
  if (path.startsWith('/etc/php/') || path.startsWith('/etc/supervisor/')) return ';';
  return path.startsWith('/etc/apt/apt.conf.d/') ? '//' : '#';
}

/** The body's `#!` line, newline included, or '' without one. */
function shebangOf(text: string): string {
  const end = text.indexOf('\n');
  return text.startsWith('#!') && end !== -1 ? text.slice(0, end + 1) : '';
}

/** The file text {applet.deploy} writes at `path`: the header for `body`, then `body` (after its `#!` line). */
export function stampHeader(path: string, body: string, label: HeaderLabel | null): string {
  const people = [`${brand.name} ${appletName('deploy')}`];
  if (label !== null)
    people.push(oneLine(label.project, LABEL_MAX), oneLine(label.environmentKey, ENVIRONMENT_MAX));
  people.push(DO_NOT_EDIT);
  const line = `${commentOf(path)} ${brand.executableName}-managed ${VERSION} sha256:${bodyHash(body)}`;
  const shebang = shebangOf(body);
  return `${shebang}${line}${SEPARATOR}${people.join(SEPARATOR)}\n${body.slice(shebang.length)}`;
}

/**
 * The header and body of a file's text, or null when its first line (its second after a `#!` line) isn't a managed
 * header.
 */
export function parseManaged(text: string): ManagedText | null {
  // After a `#!` line, the header is the second line, and the body that line and the rest.
  const shebang = shebangOf(text);
  const rest = text.slice(shebang.length);
  const end = rest.indexOf('\n');
  const first = end === -1 ? rest : rest.slice(0, end);
  const match = HEADER.exec(first.replace(/\r$/, ''));
  if (!match) return null;
  // ` · <brand> <applet> · <Project> · <environment> · do not edit…`, read from the right: a Project's name may hold
  // the separator.
  const parts = (match[2] ?? '').split(SEPARATOR);
  const label =
    parts.length >= 5
      ? {
          project: oneLine(parts.slice(2, -2).join(SEPARATOR), LABEL_MAX),
          environmentKey: oneLine(parts.at(-2) ?? '', ENVIRONMENT_MAX),
        }
      : null;
  return { hash: match[1] as string, body: shebang + (end === -1 ? '' : rest.slice(end + 1)), label };
}
