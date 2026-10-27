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

interface ParsedHosts {
  /** Every line with its own ending. */
  lines: string[];
  /** The file's line ending: CRLF, a lone CR, or LF. */
  eol: string;
  /** The marker lines' indexes, when there is a block. */
  block: { begin: number; end: number } | null;
}

/** Splits the file into lines and finds the block; throws changedOutside when its markers were edited by hand. */
function parseHosts(text: string, marker: string): ParsedHosts {
  const eol = text.includes('\r\n') ? '\r\n' : text.includes('\r') ? '\r' : '\n';
  const lines = text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];
  const bare = lines.map((line) => line.replace(/[\r\n]+$/, '').trim());
  const begins = bare.flatMap((line, index) => (line === `# BEGIN ${marker}` ? [index] : []));
  const ends = bare.flatMap((line, index) => (line === `# END ${marker}` ? [index] : []));
  const [begin] = begins;
  const [end] = ends;
  if (begins.length > 1 || ends.length > 1 || begins.length !== ends.length || (begin ?? 0) > (end ?? 0))
    throw new SystemChangeError('changedOutside', 'The hosts file’s block was edited by hand');
  return { lines, eol, block: begin !== undefined && end !== undefined ? { begin, end } : null };
}

/** Whether `text` holds {brand}'s block (markers edited by hand count as one). */
export function hasHostsBlock(text: string, marker: string): boolean {
  try {
    return parseHosts(text, marker).block !== null;
  } catch {
    return true;
  }
}

/** `text` with the block holding `names` (written in place, or appended), or with no block when `names` is null. */
export function editHostsBlock(text: string, names: readonly string[] | null, marker: string): string {
  if (names !== null && !names.every(isHostsName))
    throw suiteError('INVALID_INPUT', 'Only .test names go in the hosts file');
  const { lines, eol, block: found } = parseHosts(text, marker);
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
  if (found !== null)
    return lines.slice(0, found.begin).join('') + block + lines.slice(found.end + 1).join('');
  if (block === '') return text;
  return text === '' || /[\r\n]$/.test(text) ? text + block : text + eol + block;
}

/**
 * Undo: `text` without {brand}'s markers and the `127.0.0.1 <name>` lines it wrote for `names`; any other line the
 * user put inside stays where it was. `addedNewline`: the apply put a line ending before the block because the file
 * had none at its end, so it goes too.
 */
export function stripHostsBlock(
  text: string,
  names: readonly string[],
  marker: string,
  addedNewline = false,
): string {
  const { lines, block } = parseHosts(text, marker);
  if (block === null) return text;
  const ours = new Set(names.map((name) => `127.0.0.1 ${name}`));
  const kept = lines
    .slice(block.begin + 1, block.end)
    .filter((line) => !ours.has(line.replace(/[\r\n]+$/, '').trim()));
  const after = lines.slice(block.end + 1).join('');
  let before = lines.slice(0, block.begin).join('');
  if (addedNewline && kept.length === 0 && after === '') before = before.replace(/(?:\r\n|\n|\r)$/, '');
  return before + kept.join('') + after;
}
