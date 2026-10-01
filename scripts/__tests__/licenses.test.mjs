import { describe, expect, it } from 'vitest';

import { findDisallowed, isLicenseAllowed } from '../licenses.mjs';

describe('isLicenseAllowed (spec 04 §7)', () => {
  it.each([
    ['MIT', true],
    ['(MIT OR GPL-3.0)', true],
    ['Apache-2.0 AND MIT', true],
    ['GPL-3.0', false],
    ['LGPL-2.1-or-later', false],
    ['MIT AND GPL-2.0', false],
    ['UNKNOWN', false],
    ['', false],
  ])('%j → %s', (expression, allowed) => {
    expect(isLicenseAllowed(expression)).toBe(allowed);
  });
});

describe('findDisallowed', () => {
  const report = {
    MIT: [{ name: 'fine', versions: ['1.0.0'] }],
    'LGPL-2.1-or-later': [{ name: 'copyleft', versions: ['2.0.0'] }],
  };

  it('lists packages outside the policy', () => {
    expect(findDisallowed(report, {})).toEqual([
      { name: 'copyleft', versions: ['2.0.0'], license: 'LGPL-2.1-or-later' },
    ]);
  });

  it('skips approved exceptions', () => {
    expect(findDisallowed(report, { copyleft: 'approved by the maintainer' })).toEqual([]);
  });
});
