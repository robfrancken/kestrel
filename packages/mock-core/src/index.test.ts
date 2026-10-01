import { describe, expect, it } from 'vitest';

import { packageName } from './index';

describe('@freetable/mock-core', () => {
  it('is wired into the workspace', () => {
    expect(packageName).toBe('@freetable/mock-core');
  });
});
