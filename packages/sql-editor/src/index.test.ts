import { describe, expect, it } from 'vitest';

import { packageName } from './index';

describe('@suite/sql-editor', () => {
  it('is wired into the workspace', () => {
    expect(packageName).toBe('@suite/sql-editor');
  });
});
