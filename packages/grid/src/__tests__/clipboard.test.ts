import { describe, expect, it } from 'vitest';

import { parseCsv } from '../clipboard/csv';
import { detectFormat, parseClipboard } from '../clipboard/parse';
import { parseTsv } from '../clipboard/tsv';

// WP 1.9 item 7 and acceptance criterion 6: clipboard text into a matrix, as spreadsheets, text editors and
// other database tools put it there.

describe('parseTsv', () => {
  it('splits rows on LF, CRLF and CR, and cells on tabs', () => {
    expect(parseTsv('a\tb\nc\td')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(parseTsv('a\tb\r\nc\td')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(parseTsv('a\rb')).toEqual([['a'], ['b']]);
  });

  it('drops one trailing newline, as spreadsheets add', () => {
    expect(parseTsv('a\tb\r\n')).toEqual([['a', 'b']]);
    expect(parseTsv('a\n')).toEqual([['a']]);
    // A second one is an empty last row.
    expect(parseTsv('a\n\n')).toEqual([['a'], ['']]);
  });

  it('keeps empty cells', () => {
    expect(parseTsv('\ta\t\n\t\t')).toEqual([
      ['', 'a', ''],
      ['', '', ''],
    ]);
  });

  it('reads quoted cells with embedded tabs, newlines and doubled quotes (Excel, Google Sheets)', () => {
    expect(parseTsv('"line 1\nline 2"\tx\n"a\tb"\t"say ""hi"""')).toEqual([
      ['line 1\nline 2', 'x'],
      ['a\tb', 'say "hi"'],
    ]);
    expect(parseTsv('"crlf\r\ninside"\r\n')).toEqual([['crlf\r\ninside']]);
  });

  it('keeps quotes that do not open a cell as text', () => {
    expect(parseTsv('5" screen\tit\'s "fine"')).toEqual([['5" screen', 'it\'s "fine"']]);
  });

  it('keeps text after a closing quote instead of dropping it', () => {
    expect(parseTsv('"a"b\tc')).toEqual([['ab', 'c']]);
  });

  it('reads an unterminated quote to the end', () => {
    expect(parseTsv('"open\tx')).toEqual([['open\tx']]);
  });

  it('empty text is an empty matrix', () => {
    expect(parseTsv('')).toEqual([]);
  });
});

describe('parseCsv', () => {
  it('splits on commas with quoted commas, newlines, doubled quotes and CRLF', () => {
    expect(parseCsv('id,name,note\r\n1,"Smith, J","said ""no""\r\ntwice"\r\n2,,x\r\n')).toEqual([
      ['id', 'name', 'note'],
      ['1', 'Smith, J', 'said "no"\r\ntwice'],
      ['2', '', 'x'],
    ]);
  });
});

describe('detectFormat and parseClipboard', () => {
  it('text with a tab outside quotes is TSV', () => {
    expect(detectFormat('a\tb,c\n1\t2,3')).toBe('tsv');
    expect(parseClipboard('a\tb,c')).toEqual({ format: 'tsv', matrix: [['a', 'b,c']] });
  });

  it('several lines with the same comma count are CSV', () => {
    expect(detectFormat('a,b\n1,"x,y"\n')).toBe('csv');
    expect(parseClipboard('a,b\n1,"x\ny"')).toEqual({
      format: 'csv',
      matrix: [
        ['a', 'b'],
        ['1', 'x\ny'],
      ],
    });
  });

  it('one line of prose with commas stays one cell', () => {
    expect(parseClipboard('Hello, world')).toEqual({ format: 'tsv', matrix: [['Hello, world']] });
  });

  it('one spreadsheet column of "Last, First" names or decimal commas stays one column', () => {
    expect(parseClipboard('Smith, John\nDoe, Jane\n')).toEqual({
      format: 'tsv',
      matrix: [['Smith, John'], ['Doe, Jane']],
    });
    expect(parseClipboard('1,5\n2,5\n')).toEqual({ format: 'tsv', matrix: [['1,5'], ['2,5']] });
  });

  it('two columns are CSV when a cell is quoted', () => {
    expect(detectFormat('"a",b\n1,2')).toBe('csv');
  });

  it('lines with different comma counts are one column of text', () => {
    expect(parseClipboard('a, b\nc')).toEqual({ format: 'tsv', matrix: [['a, b'], ['c']] });
  });
});
