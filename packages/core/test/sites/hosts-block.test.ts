import { describe, expect, it } from 'vitest';

import { SystemChangeError } from '#core/applets/sites/system/elevate';
import { editHostsBlock, stripHostsBlock } from '#core/applets/sites/system/hosts';

// The hosts block (sites Phase 3 plan §3.2.2, Q7, Review focus 2): `.test` names for main sites between {brand}'s two
// marker lines. Apply and Undo touch only the block and keep every other byte, the file's line endings included; a
// file whose markers were edited by hand is left alone (changedOutside).

const MARKER = 'App sites';

describe('editHostsBlock', () => {
  it('appends the block, one line per name, sorted and once each', () => {
    const before = '127.0.0.1 localhost\n::1 localhost\n';

    expect(editHostsBlock(before, ['shop.test', 'blog.test', 'shop.test'], MARKER)).toBe(
      `${before}# BEGIN App sites\n127.0.0.1 blog.test\n127.0.0.1 shop.test\n# END App sites\n`,
    );
  });

  it('keeps CRLF line endings CRLF', () => {
    const before = '127.0.0.1 localhost\r\n';

    const after = editHostsBlock(before, ['shop.test'], MARKER);

    expect(after).toBe(`${before}# BEGIN App sites\r\n127.0.0.1 shop.test\r\n# END App sites\r\n`);
    expect(editHostsBlock(after, null, MARKER)).toBe(before);
  });

  it('puts the block on its own line in a file without a trailing newline', () => {
    expect(editHostsBlock('127.0.0.1 localhost', ['shop.test'], MARKER)).toBe(
      '127.0.0.1 localhost\n# BEGIN App sites\n127.0.0.1 shop.test\n# END App sites\n',
    );
    expect(editHostsBlock('', ['shop.test'], MARKER)).toBe(
      '# BEGIN App sites\n127.0.0.1 shop.test\n# END App sites\n',
    );
  });

  it('replaces an existing block in place, keeping every byte around it', () => {
    const head = '127.0.0.1 localhost\n# my own comment\t\n';
    const tail = '10.0.0.5   nas.lan   # keep\n\n';
    const before = `${head}# BEGIN App sites\n127.0.0.1 old.test\n# END App sites\n${tail}`;

    expect(editHostsBlock(before, ['shop.test'], MARKER)).toBe(
      `${head}# BEGIN App sites\n127.0.0.1 shop.test\n# END App sites\n${tail}`,
    );
  });

  it('removes only the block, leaving every other byte', () => {
    const head = '127.0.0.1 localhost\n';
    const tail = '10.0.0.5 nas.lan\n';

    expect(
      editHostsBlock(`${head}# BEGIN App sites\n127.0.0.1 shop.test\n# END App sites\n${tail}`, null, MARKER),
    ).toBe(`${head}${tail}`);
    expect(editHostsBlock(`${head}${tail}`, null, MARKER)).toBe(`${head}${tail}`);
  });

  it('refuses a block whose markers were edited by hand: duplicated, missing one, or out of order', () => {
    const begin = '# BEGIN App sites\n';
    const end = '# END App sites\n';
    for (const text of [
      `${begin}${end}${begin}${end}`,
      `${begin}127.0.0.1 shop.test\n`,
      `127.0.0.1 shop.test\n${end}`,
      `${end}${begin}`,
    ]) {
      const error = (() => {
        try {
          editHostsBlock(text, ['shop.test'], MARKER);
        } catch (caught) {
          return caught;
        }
        return null;
      })();
      expect(error, JSON.stringify(text)).toBeInstanceOf(SystemChangeError);
      expect((error as SystemChangeError).problem).toBe('changedOutside');
    }
  });

  it('keeps lone-CR line endings CR', () => {
    expect(editHostsBlock('127.0.0.1 localhost\r', ['shop.test'], MARKER)).toBe(
      '127.0.0.1 localhost\r# BEGIN App sites\r127.0.0.1 shop.test\r# END App sites\r',
    );
  });

  it('refuses a name outside *.test', () => {
    for (const name of ['example.com', 'shop.test\n10.0.0.1 bank.com', 'shop.localhost', '-.test', 'test'])
      expect(() => editHostsBlock('', [name], MARKER), JSON.stringify(name)).toThrow();
  });
});

describe('stripHostsBlock (Undo)', () => {
  it('removes the markers and the recorded lines only, keeping lines the user added inside', () => {
    const head = '127.0.0.1 localhost\n';
    const edited = `${head}# BEGIN App sites\n127.0.0.1 shop.test\n10.0.0.9 mine.test # added by hand\n127.0.0.1 blog.test\n# END App sites\n`;

    expect(stripHostsBlock(edited, ['shop.test', 'blog.test'], MARKER)).toBe(
      `${head}10.0.0.9 mine.test # added by hand\n`,
    );
  });

  it('gives back exactly the file it was given, a missing final newline included', () => {
    for (const before of ['127.0.0.1 localhost', '127.0.0.1 localhost\n', '', '127.0.0.1 localhost\r\n']) {
      const missing = before !== '' && !/[\r\n]$/.test(before);
      const applied = editHostsBlock(before, ['shop.test'], MARKER);
      expect(stripHostsBlock(applied, ['shop.test'], MARKER, missing), JSON.stringify(before)).toBe(before);
    }
  });

  it('leaves a file with no block as it is, and refuses markers edited by hand', () => {
    expect(stripHostsBlock('127.0.0.1 localhost\n', ['shop.test'], MARKER)).toBe('127.0.0.1 localhost\n');
    expect(() => stripHostsBlock('# BEGIN App sites\n', ['shop.test'], MARKER)).toThrow(SystemChangeError);
  });
});
