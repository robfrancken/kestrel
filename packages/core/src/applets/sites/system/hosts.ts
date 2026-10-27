import { suiteError, TEST_NAME_PATTERN } from '@suite/contracts';

import { DNS_LABEL } from './ca';
import { SystemChangeError } from './elevate';

// The hosts block (sites Phase 3 plan §3.2.2, Q7): `127.0.0.1 <name>` lines for main sites' `.test` names between
// {brand}'s two marker lines. Writing or removing it keeps every other byte of the file, its line endings included. A
// file whose markers were edited by hand (a duplicate, one missing, out of order) is left alone: changedOutside.

const LABEL = new RegExp(`^${DNS_LABEL}$`);

/** A `.test` name the hosts file may carry. */
export const isHostsName = (name: string): boolean =>
  name.length <= 253 && TEST_NAME_PATTERN.test(name) && name.split('.').every((label) => LABEL.test(label));

/** `text` with the block holding `names` (written in place, or appended), or with no block when `names` is null. */
export function editHostsBlock(text: string, names: readonly string[] | null, marker: string): string {
  if (names !== null && !names.every(isHostsName))
    throw suiteError('INVALID_INPUT', 'Only .test names go in the hosts file');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];
  const bare = lines.map((line) => line.replace(/[\r\n]+$/, '').trim());
  const begins = bare.flatMap((line, index) => (line === `# BEGIN ${marker}` ? [index] : []));
  const ends = bare.flatMap((line, index) => (line === `# END ${marker}` ? [index] : []));
  const [begin] = begins;
  const [end] = ends;
  if (begins.length > 1 || ends.length > 1 || begins.length !== ends.length || (begin ?? 0) > (end ?? 0))
    throw new SystemChangeError('changedOutside', 'The hosts file’s block was edited by hand');
  const block =
    names === null
      ? ''
      : [
          `# BEGIN ${marker}`,
          ...[...new Set(names)].sort().map((name) => `127.0.0.1 ${name}`),
          `# END ${marker}`,
        ]
          .map((line) => line + eol)
          .join('');
  if (begin !== undefined && end !== undefined)
    return lines.slice(0, begin).join('') + block + lines.slice(end + 1).join('');
  if (block === '') return text;
  return text === '' || /[\r\n]$/.test(text) ? text + block : text + eol + block;
}
