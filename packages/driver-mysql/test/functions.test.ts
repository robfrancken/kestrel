import { describe, expect, it } from 'vitest';

import { BUILTIN_FUNCTIONS } from '../src/introspect/functions';

// #71: autocomplete offers MySQL's and MariaDB's built-in functions, not only the database's own routines.
describe('built-in functions', () => {
  it('lists the common ones once each, lower-case', () => {
    for (const name of [
      'ifnull',
      'concat',
      'concat_ws',
      'now',
      'coalesce',
      'date_format',
      'json_extract',
      'group_concat',
    ])
      expect(BUILTIN_FUNCTIONS).toContain(name);
    expect(new Set(BUILTIN_FUNCTIONS).size).toBe(BUILTIN_FUNCTIONS.length);
    for (const name of BUILTIN_FUNCTIONS) expect(name).toMatch(/^[a-z_][a-z0-9_]*$/);
  });
});
