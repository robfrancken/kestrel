import { describe, expect, it } from 'vitest';

import { packageName } from './index';

describe('@freetable/driver-postgres', () => {
  it('is wired into the workspace', () => {
    expect(packageName).toBe('@freetable/driver-postgres');
  });
});
