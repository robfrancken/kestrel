import { describe, expect, it } from 'vitest';

import { packageName } from './index';

describe('@freetable/driver-api', () => {
  it('is wired into the workspace', () => {
    expect(packageName).toBe('@freetable/driver-api');
  });
});
