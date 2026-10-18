import { describe, expect, expectTypeOf, it } from 'vitest';

import { childEnvironment, INHERITED_SECRETS } from '#core/util/child-env';

describe('childEnvironment', () => {
  it('drops the inherited secrets and keeps the rest', () => {
    const base = { PGPASSWORD: 'x', PGPASSFILE: 'f', MYSQL_PWD: 'y', PATH: '/bin', HOME: '/h' };
    expect(childEnvironment({}, base)).toEqual({ PATH: '/bin', HOME: '/h' });
  });

  it('lets extra win, including over a secret name', () => {
    const base = { PATH: '/bin', PGPASSWORD: 'inherited' };
    expect(childEnvironment({ PATH: '/x', PGPASSWORD: 'own' }, base)).toEqual({
      PATH: '/x',
      PGPASSWORD: 'own',
    });
  });

  it('keeps its list of secrets read-only (checked by the type checker)', () => {
    expectTypeOf(INHERITED_SECRETS).toEqualTypeOf<readonly string[]>();
  });

  it('leaves the base untouched', () => {
    const base = { PGPASSWORD: 'x', A: '1' };
    childEnvironment({ B: '2' }, base);
    expect(base).toEqual({ PGPASSWORD: 'x', A: '1' });
  });

  it('removes secrets case-insensitively on Windows only', () => {
    const base = { PgPassword: 'x', Path: 'p' };
    expect(childEnvironment({}, base, 'win32')).toEqual({ Path: 'p' });
    expect(childEnvironment({}, base, 'linux')).toEqual(base);
  });

  it('on Windows, replaces an inherited variable whose name differs only in case', () => {
    const base = { Path: 'C:\\Windows', Other: '1' };
    expect(childEnvironment({ PATH: 'C:\\tools' }, base, 'win32')).toEqual({
      Other: '1',
      PATH: 'C:\\tools',
    });
  });

  it('elsewhere, keeps variables that differ only in case', () => {
    const base = { Path: '/a', Other: '1' };
    expect(childEnvironment({ PATH: '/b' }, base, 'linux')).toEqual({ Path: '/a', Other: '1', PATH: '/b' });
  });
});
