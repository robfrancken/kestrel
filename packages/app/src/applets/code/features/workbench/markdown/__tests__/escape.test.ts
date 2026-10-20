import { describe, expect, it } from 'vitest';

import { fence, inlineText, tableCell } from '../escape';

// Query-lens design §6.3 and the C8b plan's Review Focus 5: the run's own text can't break the document.

describe('fence', () => {
  it('is one backtick longer than the longest run inside, and at least three', () => {
    expect(fence('return 1;', 'php')).toBe('```php\nreturn 1;\n```');
    expect(fence('echo "```";', 'php')).toBe('````php\necho "```";\n````');
    expect(fence('a ````` b\n``')).toBe('``````\na ````` b\n``\n``````');
  });

  it('keeps a trailing newline as it is', () => {
    expect(fence('line\n', 'text')).toBe('```text\nline\n```');
  });
});

describe('inlineText', () => {
  it('escapes inline syntax and makes tags plain text', () => {
    expect(inlineText('*bold* _it_ `code` [x](y) ~s~ a|b \\')).toBe(
      '\\*bold\\* \\_it\\_ \\`code\\` \\[x\\](y) \\~s\\~ a\\|b \\\\',
    );
    expect(inlineText('<img src=x onerror="alert(1)"> & co')).toBe(
      '&lt;img src=x onerror="alert(1)"&gt; &amp; co',
    );
  });

  it('cannot start a heading, a list or a numbered item, and stays on one line', () => {
    expect(inlineText('# title')).toBe('\\# title');
    expect(inlineText('- item')).toBe('\\- item');
    expect(inlineText('12. item')).toBe('12\\. item');
    expect(inlineText('> quote')).toBe('&gt; quote');
    expect(inlineText('one\ntwo\r\n# three')).toBe('one two # three');
  });

  it('leaves Unicode alone', () => {
    expect(inlineText('Zoë 🚀 日本')).toBe('Zoë 🚀 日本');
  });
});

describe('tableCell', () => {
  it('escapes pipes and turns line breaks into <br>', () => {
    expect(tableCell("select 'a|b'\nfrom t")).toBe("select 'a\\|b'<br>from t");
    expect(tableCell('a\r\n<b>')).toBe('a<br>&lt;b&gt;');
  });
});
