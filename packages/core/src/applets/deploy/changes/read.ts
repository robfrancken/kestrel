import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';

import { brand } from '@suite/brand';
import { SERVER_FILE_MAX_BYTES, suiteError } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';
import type { RootPrivilege } from '../jobs/privilege';
import { bashCommand, framedLines, newMarker } from '../remote';
import { isManagedPath } from './templates';

// What a change set and the Server page read before anything changes (deploy Phase 2 plan §3.1 step 1, §3.2): one
// read-only script that reports managed files (each path asked for, and with `managed` every `<exe>-` file in the
// managed folders) with their bytes, and the owner of each deploy path, the app's user, with whether sudo lets that user
// run anything without a password (§3.3, review of #284), its home and its primary group (review of #292: a worker gets
// that HOME, and its logs that group). It reads as root when
// the SSH user may (a pool or Supervisor file can be root's only), never anything under /etc/letsencrypt but the
// renewal hooks. It inserts nothing but shellQuote'd values; its output is framed with a random marker, each file's
// bytes as base64 and at most SERVER_FILE_MAX_BYTES of them, and checked again here: it is the server's own.

/** The script's first line, so tests can tell it apart. */
export const READ_HEADER = '# server files (read-only)';

/** The folders and names `managed` lists, as bash globs under `"$X"` (the executable name). */
const MANAGED_GLOBS = [
  '/etc/nginx/sites-available/"$X"-*.conf',
  '/etc/php/*/fpm/pool.d/"$X"-*.conf',
  '/etc/supervisor/conf.d/"$X"-*.conf',
  '/etc/cron.d/"$X"-*',
  '/etc/letsencrypt/renewal-hooks/deploy/"$X"-*',
];
const MAX_FILES = 500;

/**
 * A file at a managed path as the Server has it: `file` with its text and the SHA-256 of its bytes; `absent`; or
 * something {applet.deploy} never changes: a `link`, an `other` kind of file, one larger than SERVER_FILE_MAX_BYTES,
 * one this user can't read, or one that isn't UTF-8 text.
 */
export type LiveFile =
  | { kind: 'file'; text: string; hash: string }
  | { kind: 'absent' | 'link' | 'other' | 'large' | 'unreadable' | 'binary' };

export interface ServerRead {
  files: Map<string, LiveFile>;
  /** Each deploy path's owner; null when the path isn't there. */
  owners: Map<string, string | null>;
  /** The deploy paths whose owner sudo lets run anything without a password (read as root only). */
  passwordless: Set<string>;
  /** Each deploy path's owner's home (getent passwd) and primary group (id -gn); null when not reported. */
  homes: Map<string, string | null>;
  groups: Map<string, string | null>;
}

export interface ReadRequest {
  /** Read as root (sudo -n, or as it is for root), or as the SSH user when null. */
  root: RootPrivilege | null;
  paths: readonly string[];
  /** Also list every `<exe>-` file in the managed folders. */
  managed: boolean;
  /** Deploy paths whose owner to report. */
  owners: readonly string[];
}

export function readScript(marker: string, request: ReadRequest): string {
  for (const path of request.paths)
    if (!isManagedPath(path)) throw new Error(`${path} is not a managed path`);
  return [
    READ_HEADER,
    `K=${shellQuote(marker)}; X=${shellQuote(brand.executableName)}`,
    'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
    'shopt -s nullglob',
    `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`,
    request.root === 'sudo' ? 'r() { sudo -n -- "$@"; }' : 'r() { "$@"; }',
    // A name with a control character in it could frame a line of its own: never read.
    `one() { case "$1" in *[[:cntrl:]]*) return ;; esac; if [ -L "$1" ]; then say file "$1" link; ` +
      `elif [ ! -e "$1" ]; then say file "$1" absent; elif [ ! -f "$1" ]; then say file "$1" other; ` +
      `elif ! r test -r "$1"; then say file "$1" unreadable; ` +
      `else say file "$1" file "$(r head -c ${SERVER_FILE_MAX_BYTES + 1} -- "$1" | base64 | tr -d '\\n')"; fi; }`,
    // The home and group of a name with a control character in it are never reported, as `one` reads no such file.
    `owner() { local u h='' g=''; u=$(stat -c %U -- "$1" 2>/dev/null || stat -f %Su -- "$1" 2>/dev/null); ` +
      `if [ -n "$u" ]; then h=$(getent passwd -- "$u" 2>/dev/null | cut -d: -f6); g=$(id -gn -- "$u" 2>/dev/null); fi; ` +
      `case "$h$g" in *[[:cntrl:]]*) h=''; g='' ;; esac; ` +
      `say owner "$1" "$u" "$(${request.root === null ? 'true' : 'nopasswd "$u"'})" "$h" "$g"; }`,
    // As root, `sudo -l -U` lists what the owner may run; NOPASSWD in it is the owner's passwordless sudo (§3.3).
    ...(request.root === null
      ? []
      : [
          `nopasswd() { case "$1" in ''|*[!a-z0-9_-]*) return ;; esac; ` +
            `if r sudo -n -l -U "$1" 2>/dev/null | grep -q NOPASSWD; then printf nopasswd; fi; }`,
        ]),
    ...request.paths.map((path) => `one ${shellQuote(path)}`),
    ...(request.managed
      ? [
          `n=0; for f in ${MANAGED_GLOBS.join(' ')}; do n=$((n + 1)); [ "$n" -le ${MAX_FILES} ] || break; one "$f"; done`,
        ]
      : []),
    ...request.owners.map((path) => `owner ${shellQuote(path)}`),
    'true',
  ].join('\n');
}

const KINDS = new Set(['absent', 'link', 'other', 'unreadable']);

/** The read script's output. Lines for paths that aren't managed, or that don't parse, are left out. */
export function parseRead(output: string, marker: string): ServerRead {
  const files = new Map<string, LiveFile>();
  const owners = new Map<string, string | null>();
  const passwordless = new Set<string>();
  const homes = new Map<string, string | null>();
  const groups = new Map<string, string | null>();
  for (const [key, path = '', kind = '', data = '', home = '', group = ''] of framedLines(output, marker)) {
    if (key === 'owner') {
      // The engine checks each name (UNIX_NAME) and the home (a plain path) before a renderer inserts it.
      owners.set(path, kind === '' ? null : kind.slice(0, 64));
      if (data === 'nopasswd') passwordless.add(path);
      homes.set(path, home === '' ? null : home.slice(0, 4096));
      groups.set(path, group === '' ? null : group.slice(0, 64));
      continue;
    }
    if (key !== 'file' || !isManagedPath(path) || files.has(path)) continue;
    if (KINDS.has(kind)) files.set(path, { kind } as LiveFile);
    else if (kind === 'file') {
      const bytes = Buffer.from(data, 'base64');
      files.set(
        path,
        bytes.length > SERVER_FILE_MAX_BYTES
          ? { kind: 'large' }
          : !isUtf8(bytes) || bytes.includes(0)
            ? { kind: 'binary' }
            : {
                kind: 'file',
                text: bytes.toString('utf8'),
                hash: createHash('sha256').update(bytes).digest('hex'),
              },
      );
    }
  }
  return { files, owners, passwordless, homes, groups };
}

/** Reads the Server: TOOL_FAILED (never the server's stderr) when the script fails. */
export async function readServer(
  session: SshSession,
  request: ReadRequest,
  signal?: AbortSignal,
): Promise<ServerRead> {
  const marker = newMarker();
  const result = await session.exec(bashCommand(readScript(marker, request)), {
    maxOutputBytes: 32 * 1024 * 1024,
    ...(signal === undefined ? {} : { signal }),
  });
  if (result.code !== 0)
    throw suiteError('TOOL_FAILED', `Could not read the server’s files (exit ${result.code ?? 'signal'}).`);
  const read = parseRead(result.stdout, marker);
  // Every path asked for is reported; one the server left out is read as unreadable, never as absent.
  for (const path of request.paths) if (!read.files.has(path)) read.files.set(path, { kind: 'unreadable' });
  return read;
}
