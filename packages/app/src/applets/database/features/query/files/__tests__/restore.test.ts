import { describe, expect, it } from 'vitest';

import { restoreFile } from '../restore';
import { textHash } from '../text-hash';

// Database 1.x §6.3: a file tab coming back from a restart, after its draft loads, against what is on disk now.

const file = (text: string, diskHash = 'h-old') => ({
  path: '/q/orders.sql',
  diskHash,
  baseline: textHash(text),
  encoding: 'utf8' as const,
  eol: 'lf' as const,
  modified: false,
});

describe('restoreFile', () => {
  it('keeps the draft, modified, with the "no longer on disk" banner when the file is gone', () => {
    expect(restoreFile({ file: file('a'), draft: 'a b', disk: null })).toEqual({
      text: 'a b',
      modified: true,
      banner: 'deleted',
      toast: null,
      refresh: false,
    });
  });

  it('is clean, with the hashes refreshed, when the disk holds the draft (also a crash after the write)', () => {
    // The payload still has the version before the save; the file and the draft have the new text.
    expect(restoreFile({ file: file('old'), draft: 'new', disk: { text: 'new', hash: 'h-new' } })).toEqual({
      text: 'new',
      modified: false,
      banner: null,
      toast: null,
      refresh: true,
    });
  });

  it('keeps unsaved changes from last time when the disk is unchanged', () => {
    expect(
      restoreFile({
        file: file('saved'),
        draft: 'saved, then edited',
        disk: { text: 'saved', hash: 'h-old' },
      }),
    ).toEqual({ text: 'saved, then edited', modified: true, banner: null, toast: null, refresh: false });
  });

  it('reloads from disk with a toast when the disk changed and the draft had no changes', () => {
    expect(
      restoreFile({ file: file('saved'), draft: 'saved', disk: { text: 'theirs', hash: 'h-theirs' } }),
    ).toEqual({
      text: 'theirs',
      modified: false,
      banner: null,
      toast: 'reloaded',
      refresh: true,
    });
  });

  it('keeps the draft, modified, with the "changed on disk" banner when both changed', () => {
    expect(
      restoreFile({ file: file('saved'), draft: 'mine', disk: { text: 'theirs', hash: 'h-theirs' } }),
    ).toEqual({ text: 'mine', modified: true, banner: 'changedOnDisk', toast: null, refresh: false });
  });
});

describe('textHash', () => {
  it('is 16 hex characters, stable, and differs on one character', () => {
    const text = 'SELECT * FROM orders WHERE id = 1;\n'.repeat(1000);
    expect(textHash(text)).toMatch(/^[0-9a-f]{16}$/);
    expect(textHash(text)).toBe(textHash(`${text}`));
    expect(textHash(text)).not.toBe(textHash(text.replace('id = 1', 'id = 2')));
    expect(textHash('')).not.toBe(textHash(' '));
    expect(textHash('ab')).not.toBe(textHash('ba'));
  });
});
