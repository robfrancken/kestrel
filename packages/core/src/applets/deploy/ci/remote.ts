import { brand } from '@suite/brand';
import { DEPLOY_CI_SCRIPT_MAX_BYTES, ENVIRONMENT_KEY_PATTERN, suiteError } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { framedLines } from '#core/servers/frame';
import { assign, newMarker, runRemote, runWithInput, withSignal } from '#core/servers/remote';
import {
  ciComment,
  ciJumpComment,
  hostKeyLine,
  jumpLineEnvironment,
  keyLineEnvironment,
  PLAIN_HOME,
} from './render';

// Push-to-deploy on the Server (deploy Phase 4 plan §3.6; DEPLOY-43, review focus 6), in the deploy user's own session:
// root writes nothing under a home (DEPLOY-37). The read reports the home, whether the login has sudo (the
// `deployUserSudo` warning), the installed script, the environment's key line in ~/.ssh/authorized_keys, and the
// Server's host keys for the workflow to pin; it inserts only checked values and frames every line with a random
// marker; every line ending in the environment's comment comes back, so a line someone widened reads as changed, never
// as none. The write takes the key line and the script on stdin, never on argv: the script goes to
// ~/.<exe>/ci/deploy-<env>.sh (0700), and the key line replaces the lines with its comment in authorized_keys (0600),
// each through a temporary file renamed over it. A link where any of them goes stops it before anything is written.
//
// 2.69.0: on a jump host, in its login's own session, the same read and write without a script: the login's line for
// the key (comment `<exe>-cijump-<env>`), which only opens tunnels, and the jump host's host keys for the CI to pin.

/** The scripts' first lines, so tests can tell them apart. */
export const CI_READ_HEADER = '# push-to-deploy read (read-only)';
export const CI_WRITE_HEADER = '# push-to-deploy write';

const exe = brand.executableName;
const KEY_LINES_MAX = 8;
const HOST_KEYS_MAX = 8;

export interface CiRead {
  home: string;
  /** The login is root, or has passwordless sudo. */
  sudo: boolean;
  /** The installed script's text; null when there is none (or one larger than any {brand} writes). */
  script: string | null;
  /** Every line in authorized_keys ending in the environment's comment, as found: a changed one too (review of #411). */
  keyLines: string[];
  /** The environment's key line, when it is the only one and exactly as {brand} writes it; else null. */
  keyLine: string | null;
  /** The Server's host keys, each `<type> <blob>`. */
  hostKeys: string[];
}

const environmentOf = (environmentKey: string): string => {
  if (!ENVIRONMENT_KEY_PATTERN.test(environmentKey)) throw new Error('Not an environment key');
  return environmentKey;
};

/** Lines of `~/.ssh/authorized_keys` without the environment's own (awk, so no pattern character matters). */
const KEEP_OTHERS =
  `keep() { [ -f "$K" ] || return 0; awk -v c="$C" ` +
  `'length($0) < length(c) || substr($0, length($0) - length(c) + 1) != c' "$K"; }`;

/** The comment of the environment's line: a Server's, or (`jump`) a jump host login's. */
const commentOf = (environmentKey: string, jump: boolean): string =>
  ` ${jump ? ciJumpComment(environmentOf(environmentKey)) : ciComment(environmentOf(environmentKey))}`;

export function ciReadScript(marker: string, environmentKey: string, jump = false): string {
  return [
    CI_READ_HEADER,
    assign('M', marker),
    ...(jump ? [] : [assign('S', `.${exe}/ci/deploy-${environmentOf(environmentKey)}.sh`)]),
    assign('C', commentOf(environmentKey, jump)),
    `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$M" "$*"; }`,
    `first() { head -c 4096 | head -n 1 | tr -d '\\000-\\037\\177'; }`,
    't() { if command -v timeout >/dev/null 2>&1; then timeout 5 "$@"; else "$@"; fi; }',
    `say home "$(printf '%s' "$HOME" | first)"`,
    ...(jump
      ? []
      : [
          'if [ "$(id -u)" = 0 ] || t sudo -n true 2>/dev/null </dev/null; then say sudo yes; fi',
          'f="$HOME/$S"',
          `if [ -f "$f" ] && [ ! -L "$f" ]; then say script "$(head -c ${DEPLOY_CI_SCRIPT_MAX_BYTES + 1} -- "$f" | base64 | tr -d '\\n')"; fi`,
        ]),
    'K="$HOME/.ssh/authorized_keys"',
    `if [ -f "$K" ] && [ ! -L "$K" ]; then awk -v c="$C" 'length($0) >= length(c) && substr($0, length($0) - length(c) + 1) == c' "$K" | ` +
      `head -n ${KEY_LINES_MAX} | while IFS= read -r l; do say key "$(printf '%s' "$l" | first)"; done; fi`,
    `for f in /etc/ssh/ssh_host_*_key.pub; do if [ -f "$f" ]; then say hostkey "$(head -c 4096 -- "$f" | first)"; fi; done`,
    'true',
  ].join('\n');
}

export function parseCiRead(output: string, marker: string, environmentKey: string, jump = false): CiRead {
  const read: CiRead = { home: '', sudo: false, script: null, keyLines: [], keyLine: null, hostKeys: [] };
  let scriptSeen = false;
  for (const [key = '', value = ''] of framedLines(output, marker)) {
    if (key === 'home' && read.home === '') read.home = value;
    else if (key === 'sudo') read.sudo = value === 'yes';
    else if (key === 'script' && !scriptSeen) {
      scriptSeen = true;
      const bytes = Buffer.from(value, 'base64');
      read.script = bytes.length > DEPLOY_CI_SCRIPT_MAX_BYTES ? '' : bytes.toString('utf8');
    } else if (key === 'key' && read.keyLines.length < KEY_LINES_MAX) read.keyLines.push(value);
    else if (key === 'hostkey' && read.hostKeys.length < HOST_KEYS_MAX) {
      const line = hostKeyLine(value);
      if (line !== null && !read.hostKeys.includes(line)) read.hostKeys.push(line);
    }
  }
  const [only] = read.keyLines;
  const environment = jump ? jumpLineEnvironment : keyLineEnvironment;
  if (read.keyLines.length === 1 && only !== undefined && environment(only) === environmentKey)
    read.keyLine = only;
  if (!PLAIN_HOME.test(read.home))
    throw suiteError(
      'TOOL_FAILED',
      'The deploy user’s home folder on the server isn’t a plain absolute path.',
    );
  return read;
}

export async function readCi(
  session: SshSession,
  environmentKey: string,
  signal?: AbortSignal,
  jump = false,
): Promise<CiRead> {
  const marker = newMarker();
  const output = await runRemote(session, ciReadScript(marker, environmentKey, jump), 'read push-to-deploy', {
    ...withSignal(signal),
    maxOutputBytes: 2 * DEPLOY_CI_SCRIPT_MAX_BYTES,
  });
  return parseCiRead(output, marker, environmentKey, jump);
}

/** A jump host login's line for the environment, and the jump host's host keys (2.69.0); never a script. */
export const readCiJump = (
  session: SshSession,
  environmentKey: string,
  signal?: AbortSignal,
): Promise<CiRead> => readCi(session, environmentKey, signal, true);

/**
 * The write: `install` takes the key line then the script on stdin; without it, the line and the script go. On a jump
 * host (`jump`), the line alone, never a script.
 */
export function ciWriteScript(environmentKey: string, install: boolean, jump = false): string {
  const keys = 't=$(mktemp "$h/.authorized_keys.XXXXXX")';
  return [
    CI_WRITE_HEADER,
    ...(jump ? [] : [assign('D', `.${exe}`)]),
    assign('E', environmentOf(environmentKey)),
    assign('C', commentOf(environmentKey, jump)),
    assign('I', install ? 'yes' : ''),
    'set -eu',
    'umask 077',
    ...(jump
      ? [
          'h="$HOME/.ssh"; K="$h/authorized_keys"',
          'for p in "$h" "$K"; do if [ -L "$p" ]; then exit 3; fi; done',
        ]
      : [
          'd="$HOME/$D"; c="$d/ci"; s="$c/deploy-$E.sh"; h="$HOME/.ssh"; K="$h/authorized_keys"',
          'for p in "$d" "$c" "$s" "$h" "$K"; do if [ -L "$p" ]; then exit 3; fi; done',
        ]),
    KEEP_OTHERS,
    'if [ -z "$I" ]; then',
    ...(jump ? [] : ['  rm -f -- "$s"']),
    `  if [ -f "$K" ]; then ${keys}; keep > "$t"; chmod 600 "$t"; mv -f -- "$t" "$K"; fi`,
    '  exit 0',
    'fi',
    'IFS= read -r line',
    ...(jump
      ? ['mkdir -p -- "$h"', 'chmod 700 "$h"']
      : [
          'mkdir -p -- "$c" "$h"',
          'chmod 700 "$d" "$c" "$h"',
          't=$(mktemp "$c/.deploy.XXXXXX"); cat > "$t"; chmod 700 "$t"; mv -f -- "$t" "$s"',
        ]),
    `${keys}; { keep; printf '%s\\n' "$line"; } > "$t"; chmod 600 "$t"; mv -f -- "$t" "$K"`,
  ].join('\n');
}

/** Installs `change` (the key line and the script), or with null takes the environment's line and script away. */
export async function writeCi(
  session: SshSession,
  environmentKey: string,
  change: { keyLine: string; script: string } | null,
  signal?: AbortSignal,
): Promise<void> {
  if (change !== null && keyLineEnvironment(change.keyLine) !== environmentKey)
    throw new Error('Not the environment’s key line');
  const input = change === null ? '' : `${change.keyLine}\n${change.script}`;
  const code = await runWithInput(session, ciWriteScript(environmentKey, change !== null), input, signal);
  failed(code);
}

/** A jump host login's line (2.69.0): installs `keyLine`, or with null takes the environment's line away. */
export async function writeCiJump(
  session: SshSession,
  environmentKey: string,
  keyLine: string | null,
  signal?: AbortSignal,
): Promise<void> {
  if (keyLine !== null && jumpLineEnvironment(keyLine) !== environmentKey)
    throw new Error('Not the environment’s jump host line');
  const code = await runWithInput(
    session,
    ciWriteScript(environmentKey, keyLine !== null, true),
    keyLine === null ? '' : `${keyLine}\n`,
    signal,
  );
  failed(code);
}

function failed(code: number | null): void {
  if (code === 3)
    throw suiteError(
      'TOOL_FAILED',
      'A folder or file push-to-deploy writes in the deploy user’s home is a link, so nothing was written.',
      {
        hint: 'Make ~/.ssh, ~/.ssh/authorized_keys and the CI folder plain folders and files, then try again.',
      },
    );
  if (code !== 0)
    throw suiteError(
      'TOOL_FAILED',
      `Could not write push-to-deploy on the server (exit ${code ?? 'signal'}).`,
    );
}
