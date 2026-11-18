import { createHash } from 'node:crypto';

import { MONITOR_ERROR_TITLE_MAX, type MonitorLogKind } from '@suite/contracts';

import { normalizeMessage, normalizePath } from './normalize';
import type { Fingerprint, LoggedException, ParsedEntry, StackFrame } from './types';

// Monitor applet design §4.5, Fingerprints: an entry at error level and above (a stored 5xx access line is one) gets a
// group key, the first 32 hex characters of a SHA-256 over its kind and parts:
// - an exception (Laravel, a PHP fatal error): its class, normalized message, and first in-app frame (a file under
//   the app root, outside vendor/) as file and call, never the line, so an edit above it doesn't split the group;
// - an nginx error: its level, the normalized message without its client, server and request parts, and the upstream;
// - a 5xx access line: its method, normalized path and status;
// - a failed queue job: its class;
// - anything else: its unit or program and its normalized message.
// The parts go in as a JSON array, so no two lists of parts give the same text. Takes a redacted entry.

const CULPRIT_MAX = 1024;
const RELEASE = /\/releases\/([^/\s]{1,64})\//;

/** `text` within `max` UTF-16 units, ending in … when cut, never with half a surrogate pair. */
function shortened(text: string, max: number): string {
  if (text.length <= max) return text;
  const kept = text.slice(0, max - 1);
  return `${/[\uD800-\uDBFF]$/.test(kept) ? kept.slice(0, -1) : kept}…`;
}

function make(
  kind: MonitorLogKind,
  parts: string[],
  title: string,
  culprit: string | null = null,
  release: string | null = null,
): Fingerprint {
  const key = createHash('sha256')
    .update(JSON.stringify([kind, ...parts]))
    .digest('hex')
    .slice(0, 32);
  return { key, title: shortened(title, MONITOR_ERROR_TITLE_MAX), culprit, release };
}

/** The app's folder above its releases: `/var/www/shop` for `/var/www/shop/current` or `…/releases/42`. */
function appBase(appRoot: string | null): string | null {
  if (appRoot === null) return null;
  return appRoot.replace(/\/+$/, '').replace(/\/(?:current|releases\/[^/]{1,64})$/, '');
}

/** A file inside the app, without the app's folder and its release or `current` folder; else without its release. */
function appPath(file: string, base: string | null): string {
  if (base !== null && file.startsWith(`${base}/`))
    return file.slice(base.length + 1).replace(/^(?:current|releases\/[^/]{1,64})\//, '');
  return file.replace(RELEASE, '/');
}

const inApp = (file: string, base: string | null): boolean =>
  !file.includes('/vendor/') && (base === null || file.startsWith(`${base}/`));

function exceptionPrint(kind: MonitorLogKind, thrown: LoggedException, appRoot: string | null): Fingerprint {
  const base = appBase(appRoot);
  const where: StackFrame = { file: thrown.file, line: thrown.line, call: null };
  const frame = [where, ...thrown.frames].find((f) => f.file !== null && inApp(f.file, base));
  const file = frame ? appPath(frame.file!, base) : '';
  const culprit = frame ? shortened(frame.line === null ? file : `${file}:${frame.line}`, CULPRIT_MAX) : null;
  const release = RELEASE.exec(frame?.file ?? thrown.file ?? '')?.[1] ?? null;
  return make(
    kind,
    [thrown.class, normalizeMessage(thrown.message), frame?.call ? `${file}:${frame.call}` : file],
    `${thrown.class}: ${thrown.message}`,
    culprit,
    release,
  );
}

/** An upstream's scheme and host, or its socket: `http://127.0.0.1:8000`, `fastcgi://unix:/run/php/fpm.sock:`. */
const upstreamOf = (upstream: string | null): string =>
  upstream === null
    ? ''
    : (/^\w{1,16}:\/\/(?:unix:[^:\s]{0,1024}:|[^/\s]{0,1024})/.exec(upstream)?.[0] ?? upstream);

export function fingerprint(
  entry: ParsedEntry,
  kind: MonitorLogKind,
  appRoot: string | null,
): Fingerprint | null {
  if (entry.level < 4) return null;
  if (entry.exception) return exceptionPrint(kind, entry.exception, appRoot);
  if (entry.access) {
    const { method, path, status } = entry.access;
    const normalized = normalizePath(path);
    return make(kind, [method, normalized, String(status)], `${method} ${normalized} ${status}`);
  }
  if (entry.nginx) {
    const parts = entry.message.lastIndexOf(', client: ');
    const message = normalizeMessage(parts < 0 ? entry.message : entry.message.slice(0, parts));
    return make(kind, [String(entry.level), message, upstreamOf(entry.nginx.upstream)], message);
  }
  if (kind === 'worker' && entry.unit !== null) return make(kind, [entry.unit], entry.unit);
  const message = normalizeMessage(entry.message);
  return make(kind, [entry.unit === null ? '' : normalizeMessage(entry.unit), message], message);
}
