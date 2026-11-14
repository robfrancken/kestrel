import { describe, expect, it } from 'vitest';

import { fixThroughAppCode, inspectRowCode, modelClass, phpComment, phpString, phpValue } from '../php';

// Workflows #3 and #4 (suite principles §5.3): the scratchpad code a row or a staged change becomes. Every name and
// value goes in as a PHP string literal with var_export's escaping, so none of them can end the literal, the PHP block
// or a comment.

const HOSTILE = [
  "it's",
  'back\\slash',
  'ends with \\',
  '?> <?php system("id");',
  '${phpinfo()}',
  '{$x}',
  "'; system('id'); '",
  'line\nbreak',
  'nul\0byte',
];

/** What PHP's single-quoted string syntax reads a literal back as (the escapes var_export writes, and nothing else). */
function readBack(literal: string): string {
  return literal
    .split(' . "\\0" . ')
    .map((part) => {
      const match = /^'((?:[^'\\]|\\.)*)'$/s.exec(part);
      if (!match) throw new Error(`not one single-quoted literal: ${part}`);
      return (match[1] ?? '').replace(/\\([\\'])/g, '$1');
    })
    .join('\0');
}

describe('phpString', () => {
  it('writes var_export literals: backslash and quote escaped, NUL spliced in as "\\0"', () => {
    expect(phpString("it's")).toBe("'it\\'s'");
    expect(phpString('a\\b')).toBe("'a\\\\b'");
    expect(phpString('a\0b')).toBe("'a' . \"\\0\" . 'b'");
  });

  it.each(HOSTILE)('reads back exactly: %j', (text) => {
    expect(readBack(phpString(text))).toBe(text);
  });
});

describe('phpValue', () => {
  it('writes scalars as PHP literals, and tagged text values as strings', () => {
    expect(phpValue(null)).toBe('null');
    expect(phpValue(true)).toBe('true');
    expect(phpValue(42)).toBe('42');
    expect(phpValue(-1.5)).toBe('-1.5');
    expect(phpValue(1e21)).toBe('1e+21');
    expect(phpValue(Number.NaN)).toBe('NAN');
    expect(phpValue(-Infinity)).toBe('-INF');
    expect(phpValue('x')).toBe("'x'");
    expect(phpValue({ $t: 'bigint', v: '9007199254740993' })).toBe('9007199254740993');
    expect(phpValue({ $t: 'timestamp', v: '2026-11-12 10:00:00', tz: false })).toBe("'2026-11-12 10:00:00'");
    expect(phpValue({ $t: 'json', v: '{"a":1}' })).toBe('\'{"a":1}\'');
    expect(phpValue({ $t: 'array', v: [1, 'a'] })).toBe("[1, 'a']");
  });

  it('writes bigints that fit in int64 as PHP ints, and others as strings', () => {
    expect(phpValue({ $t: 'bigint', v: '76561198027302449' })).toBe('76561198027302449');
    expect(phpValue({ $t: 'bigint', v: '-9223372036854775807' })).toBe('-9223372036854775807');
    expect(phpValue({ $t: 'bigint', v: '9223372036854775808' })).toBe("'9223372036854775808'");
    expect(phpValue({ $t: 'bigint', v: '-9223372036854775808' })).toBe("'-9223372036854775808'");
    expect(phpValue({ $t: 'bigint', v: '1e3' })).toBe("'1e3'");
    expect(phpValue({ $t: 'decimal', v: '12.50' })).toBe("'12.50'");
  });

  it('refuses binary and cut-off values, which no literal can carry whole', () => {
    expect(phpValue({ $t: 'binary', size: 4, hex: '00ff' })).toBeNull();
    expect(phpValue({ $t: 'bytes', base64: 'AA==' })).toBeNull();
    expect(phpValue({ $t: 'large', kind: 'text', size: 1e6, preview: 'x' })).toBeNull();
    expect(phpValue({ $t: 'array', v: [{ $t: 'bytes', base64: 'AA==' }] })).toBeNull();
  });
});

describe('modelClass', () => {
  it('guesses as Laravel names models: the singular, in StudlyCase, under App\\Models', () => {
    expect(modelClass('users')).toBe('\\App\\Models\\User');
    expect(modelClass('order_items')).toBe('\\App\\Models\\OrderItem');
    expect(modelClass('categories')).toBe('\\App\\Models\\Category');
    expect(modelClass('addresses')).toBe('\\App\\Models\\Address');
    expect(modelClass('boxes')).toBe('\\App\\Models\\Box');
    expect(modelClass('status')).toBe('\\App\\Models\\Status');
  });

  it('keeps only letters and digits, so no table name gets into the code as anything but a class name', () => {
    expect(modelClass("x'); system('id'); //")).toBe('\\App\\Models\\XSystemId');
    expect(modelClass('?>evil')).toBe('\\App\\Models\\Evil');
    expect(modelClass('2fa_codes')).toBeNull();
    expect(modelClass('???')).toBeNull();
  });
});

describe('phpComment', () => {
  it('keeps a comment one line that can’t end the PHP block', () => {
    expect(phpComment('a ?> b\nc')).toBe('// a ? > b c');
  });
});

describe('inspectRowCode', () => {
  const comments = ['First line.', 'Second line.'];

  it('loads the row through its model, by every key column', () => {
    expect(inspectRowCode('order_items', { order_id: 7, line: 2 }, comments)).toBe(
      [
        '// First line.',
        '// Second line.',
        '\\App\\Models\\OrderItem::query()',
        "    ->where('order_id', 7)",
        "    ->where('line', 2)",
        '    ->firstOrFail();',
        '',
      ].join('\n'),
    );
  });

  it.each(HOSTILE)('writes a hostile key value as a literal: %j', (value) => {
    const code = inspectRowCode('users', { [value]: value }, comments) ?? '';
    const literal = phpString(value);
    expect(code).toContain(`->where(${literal}, ${literal})`);
    // Outside the literals, nothing of the value is left.
    expect(code.split(literal).join('')).not.toContain('?>');
  });

  it('refuses a key it can’t write, or a table it can’t name a model for', () => {
    expect(inspectRowCode('users', { id: { $t: 'binary', size: 2, hex: '0001' } }, comments)).toBeNull();
    expect(inspectRowCode('users', { 'meta->id': 1 }, comments)).toBeNull();
    expect(inspectRowCode('???', { id: 1 }, comments)).toBeNull();
    expect(inspectRowCode('users', {}, comments)).toBeNull();
  });
});

describe('fixThroughAppCode', () => {
  it('applies the change to each matching model, so events, observers and mutators run', () => {
    expect(fixThroughAppCode('users', '`id` IN (1, 2)', { name: 'Ann', active: true }, ['Note.'])).toBe(
      [
        '// Note.',
        '\\App\\Models\\User::query()',
        "    ->whereRaw('`id` IN (1, 2)')",
        '    ->get()',
        '    ->each(function ($model) {',
        '        $model->forceFill([',
        "            'name' => 'Ann',",
        "            'active' => true,",
        '        ])->save();',
        '    });',
        '',
      ].join('\n'),
    );
  });

  it.each(HOSTILE)('writes a hostile where, column and value as literals: %j', (value) => {
    const code = fixThroughAppCode('users', value, { [value]: value }, []) ?? '';
    const literal = phpString(value);
    expect(code).toContain(`->whereRaw(${literal})`);
    expect(code).toContain(`${literal} => ${literal},`);
    expect(code.split(literal).join('')).not.toContain('?>');
  });

  it('refuses a value it can’t write, or no change at all', () => {
    expect(fixThroughAppCode('users', '1 = 1', { photo: { $t: 'bytes', base64: 'AA==' } }, [])).toBeNull();
    expect(fixThroughAppCode('users', '1 = 1', {}, [])).toBeNull();
  });

  it('refuses a column Laravel would read as a JSON path or alias, and values the model’s casts would change', () => {
    expect(fixThroughAppCode('users', '1 = 1', { 'meta->role': 'admin' }, [])).toBeNull();
    expect(fixThroughAppCode('users', '1 = 1', { 'users.name': 'Ann' }, [])).toBeNull();
    expect(fixThroughAppCode('users', '1 = 1', { 'name as n': 'Ann' }, [])).toBeNull();
    expect(fixThroughAppCode('users', '1 = 1', { meta: { $t: 'json', v: '{}' } }, [])).toBeNull();
    const zoned = { $t: 'timestamp' as const, v: '2026-11-12 10:00:00+01', tz: true };
    expect(fixThroughAppCode('users', '1 = 1', { seen: zoned }, [])).toBeNull();
  });
});
