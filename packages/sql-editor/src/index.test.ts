import { describe, expect, it } from 'vitest';

import { packageName } from './index';

describe('@freetable/sql-editor', () => {
  it('is wired into the workspace', () => {
    expect(packageName).toBe('@freetable/sql-editor');
  });
});
