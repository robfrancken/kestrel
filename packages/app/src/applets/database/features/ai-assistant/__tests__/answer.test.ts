import { describe, expect, it } from 'vitest';

import { answerBlocks, answerSections, extractSql } from '../composables/answer';

// WP 5.17 PR 7 (plan §3.7.3): what the assistant takes from an answer, which is only ever text.

describe('extractSql', () => {
  it('takes the first sql fence', () => {
    expect(extractSql('Here:\n```sql\nSELECT 1;\n```\nand\n```sql\nSELECT 2;\n```')).toBe('SELECT 1;');
  });

  it('reads the fence language in any case', () => {
    expect(extractSql('```SQL\nselect 1\n```')).toBe('select 1');
  });

  it('takes a fence without a language when there is no sql fence', () => {
    expect(extractSql('```\nSELECT 3;\n```\nThe third.')).toBe('SELECT 3;');
  });

  it('takes the whole text, trimmed, when there is no fence', () => {
    expect(extractSql('  SELECT 4;\n')).toBe('SELECT 4;');
  });

  it('gives an empty string for an empty answer or an empty fence', () => {
    expect(extractSql('   ')).toBe('');
    expect(extractSql('```sql\n```')).toBe('');
  });

  it('ignores a fence in another language', () => {
    expect(extractSql('```python\nprint(1)\n```\n```sql\nSELECT 5;\n```')).toBe('SELECT 5;');
  });
});

describe('answerBlocks', () => {
  it('splits text and fenced code, keeping each fence’s language', () => {
    expect(answerBlocks('Before\n```sql\nSELECT 1;\n```\nAfter')).toEqual([
      { kind: 'text', text: 'Before', lang: null },
      { kind: 'code', text: 'SELECT 1;', lang: 'sql' },
      { kind: 'text', text: 'After', lang: null },
    ]);
  });

  it('shows a fence still streaming as code', () => {
    expect(answerBlocks('```sql\nSELECT')).toEqual([{ kind: 'code', text: 'SELECT', lang: 'sql' }]);
  });

  it('keeps markup as plain characters', () => {
    const answer = '<img src=x onerror=alert(1)> [link](https://example.com) ![i](https://example.com/i.png)';
    expect(answerBlocks(answer)).toEqual([{ kind: 'text', text: answer, lang: null }]);
  });
});

describe('answerSections', () => {
  it('splits at the instructions’ headings', () => {
    const answer = '## What it does\nReads.\n\n## Performance\nFine.\n\n## Risks\nNone.';
    expect(answerSections(answer)).toEqual([
      { title: 'What it does', body: 'Reads.' },
      { title: 'Performance', body: 'Fine.' },
      { title: 'Risks', body: 'None.' },
    ]);
  });

  it('is one section without headings', () => {
    expect(answerSections('Just text.')).toEqual([{ title: null, body: 'Just text.' }]);
  });

  it('keeps text before the first heading, and never splits inside a fence', () => {
    expect(answerSections('Intro\n## A\n```sql\n## not a heading\n```')).toEqual([
      { title: null, body: 'Intro' },
      { title: 'A', body: '```sql\n## not a heading\n```' },
    ]);
  });
});
