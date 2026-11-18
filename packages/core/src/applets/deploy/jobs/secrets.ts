import { withBrand } from '@suite/brand';
import { suiteError } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { rootFunction } from '#core/servers/root-reads';
import { shellQuote } from '#core/util/shell-quote';
import type { SecretFile } from '../changes/area';
import { secretFileArgv } from '../changes/script';
import { refusal } from '../refusals';
import { runRemote, runWithInput, withSignal } from '#core/servers/remote';
import type { RootPrivilege } from './privilege';

// A change set's secret files, written before its job (deploy Phase 4 plan §3.5, review focus 5): a heartbeat's URL
// goes over the session's stdin into a file of root's, 0600, never into a command line, the run folder, a job log or a
// record. Each file is one script of fixed text and shellQuote'd paths, run as the login: its folder made as the
// heartbeat area's own (`install -d -m 0755`), and refused unless it is root's and written by no one else, then the
// file and the `.new` file beside it refused when either is a link or anything but a regular file, then the argv
// script.ts allows (secretFileArgv): the `.new` file filled by root's `tee`, which alone reads stdin, its size
// compared with the text's, and moved in place in one rename, so the file is never half written (security review of
// #416). Its exit says whether the file was new, which the job needs: a failed job removes a file it made, and keeps
// one it replaced (a Replace keeps the new URL, the one the user approved). A job that doesn't start at all has the
// files it made removed here (removeSecretFiles).

/** The scripts' first lines, so tests can tell them apart. */
export const SECRET_WRITE_HEADER = '# heartbeat file (write-only)';
export const SECRET_REMOVE_HEADER = '# heartbeat files (removed)';

/** The script's exits: written over a file that was there, written new, and refused. */
const REPLACED = 0;
const CREATED = 10;
const REFUSED = 3;

const argvText = (argv: readonly string[]): string => argv.map((arg) => shellQuote(arg)).join(' ');
const asRoot = (root: RootPrivilege): string => rootFunction(root, 'kept');
/** A link, or something there that isn't a regular file. */
const notAFile = (name: string): string =>
  `r test -L "$${name}" || { r test -e "$${name}" && ! r test -f "$${name}"; }`;

/** Writes `bytes` bytes from stdin to `path` as root. */
export function secretWriteScript(path: string, bytes: number, root: RootPrivilege): string {
  if (!Number.isSafeInteger(bytes) || bytes < 1) throw new Error('A secret file holds some text');
  const { empty, fill, move, discard } = secretFileArgv(path);
  const folder = path.slice(0, path.lastIndexOf('/'));
  return [
    SECRET_WRITE_HEADER,
    `D=${shellQuote(folder)}; F=${shellQuote(path)}; N=${shellQuote(`${path}.new`)}`,
    asRoot(root),
    // The text stays on fd 3 for tee alone: nothing else reads it.
    'exec 3<&0 </dev/null',
    `if r test -L "$D" || { r test -e "$D" && ! r test -d "$D"; }; then exit ${REFUSED}; fi`,
    `r ${argvText(['install', '-d', '-m', '0755', '--', folder])} || exit 1`,
    `if ! r test -O "$D" || [ -n "$(r find "$D" -maxdepth 0 \\( -perm -020 -o -perm -002 \\))" ]; then exit ${REFUSED}; fi`,
    `if ${notAFile('F')} || ${notAFile('N')}; then exit ${REFUSED}; fi`,
    'new=1; if r test -e "$F"; then new=0; fi',
    `r ${argvText(empty)} || exit 1`,
    // Every byte arrived, or the file stays as it was and nothing is left beside it.
    `if ! r ${argvText(fill)} <&3 >/dev/null || [ -z "$(r find "$N" -maxdepth 0 -type f -size ${bytes}c)" ]; then r ${argvText(discard)}; exit 1; fi`,
    `r ${argvText(move)} || { r ${argvText(discard)}; exit 1; }`,
    `[ "$new" = 0 ] || exit ${CREATED}`,
    `exit ${REPLACED}`,
    '',
  ].join('\n');
}

/**
 * Writes each file over `session`, in order, and answers whether each was new. INVALID_INPUT `notManaged` for a link,
 * or a file or folder that isn't root's alone; TOOL_FAILED otherwise. Neither names what the file holds.
 */
export async function writeSecretFiles(
  session: SshSession,
  root: RootPrivilege,
  files: readonly SecretFile[],
  signal?: AbortSignal,
): Promise<{ path: string; isNew: boolean }[]> {
  const written: { path: string; isNew: boolean }[] = [];
  for (const file of files) {
    const script = secretWriteScript(file.path, Buffer.byteLength(file.text, 'utf8'), root);
    const code = await runWithInput(session, script, file.text, signal);
    if (code === REFUSED)
      throw refusal(
        'INVALID_INPUT',
        'notManaged',
        withBrand(
          `${file.path} on the Server is a link, or not root’s alone: {brand} writes no heartbeat there`,
        ),
        'Remove it, then try again.',
      );
    if (code !== REPLACED && code !== CREATED)
      throw suiteError(
        'TOOL_FAILED',
        `Could not write ${file.path} on the server (exit ${code ?? 'signal'}).`,
      );
    written.push({ path: file.path, isNew: code === CREATED });
  }
  return written;
}

/** Removes `paths` as root, when the job they were written for didn't start; TOOL_FAILED when that fails. */
export async function removeSecretFiles(
  session: SshSession,
  root: RootPrivilege,
  paths: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  const script = [
    SECRET_REMOVE_HEADER,
    asRoot(root),
    ...paths.map((path) => `r ${argvText(secretFileArgv(path).remove)} || exit 1`),
    '',
  ].join('\n');
  await runRemote(session, script, 'remove the heartbeat files', withSignal(signal));
}
