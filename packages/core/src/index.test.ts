import { describe, expect, it } from 'vitest';

import { packageName } from './index';

describe('@freetable/core', () => {
  it('is wired into the workspace', () => {
    expect(packageName).toBe('@freetable/core');
  });
});
