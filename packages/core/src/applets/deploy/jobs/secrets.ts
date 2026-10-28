import { withBrand } from '@suite/brand';
import { suiteError } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';
import type { SecretFile } from '../changes/area';
import { secretWriteArgv } from '../changes/script';
import { refusal } from '../refusals';
import { runWithInput } from '../remote';
import type { RootPrivilege } from './privilege';

// A change set's secret files, written before its job (deploy Phase 4 plan §3.5, review focus 5): a heartbeat's URL
// goes over the session's stdin into a file of root's, 0600, never into a command line, the run folder, a job log or a
// record. Each file is one script of fixed text and shellQuote'd paths, run as the login: its folder made as the
// heartbeat area's own (`install -d -m 0755`), and refused unless it is root's and written by no one else, then the
// file refused when it is a link or anything but a regular file, then the two argv script.ts allows (secretWriteArgv),
// root's `tee` alone reading stdin. Its exit says whether the file was new, which the job needs: a failed job removes
// a file it made, and keeps one it replaced (a Replace keeps the new URL, the one the user approved).

/** The script's first line, so tests can tell it apart. */
export const SECRET_WRITE_HEADER = '# heartbeat file (write-only)';

/** The script's exits: written over a file that was there, written new, and refused. */
const REPLACED = 0;
const CREATED = 10;
const REFUSED = 3;

const argvText = (argv: readonly string[]): string => argv.map((arg) => shellQuote(arg)).join(' ');

export function secretWriteScript(path: string, root: RootPrivilege): string {
  const [empty, tee] = secretWriteArgv(path);
  const folder = path.slice(0, path.lastIndexOf('/'));
  return [
    SECRET_WRITE_HEADER,
    `D=${shellQuote(folder)}; F=${shellQuote(path)}`,
    root === 'sudo' ? 'r() { sudo -n -- "$@"; }' : 'r() { "$@"; }',
    // The text stays on fd 3 for tee alone: nothing else reads it.
    'exec 3<&0 </dev/null',
    `if r test -L "$D" || { r test -e "$D" && ! r test -d "$D"; }; then exit ${REFUSED}; fi`,
    `r ${argvText(['install', '-d', '-m', '0755', '--', folder])} || exit 1`,
    `if ! r test -O "$D" || [ -n "$(r find "$D" -maxdepth 0 \\( -perm -020 -o -perm -002 \\))" ]; then exit ${REFUSED}; fi`,
    `if r test -L "$F" || { r test -e "$F" && ! r test -f "$F"; }; then exit ${REFUSED}; fi`,
    'new=1; if r test -e "$F"; then new=0; fi',
    `r ${argvText(empty)} || exit 1`,
    `r ${argvText(tee)} <&3 >/dev/null || exit 1`,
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
    const code = await runWithInput(session, secretWriteScript(file.path, root), file.text, signal);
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
