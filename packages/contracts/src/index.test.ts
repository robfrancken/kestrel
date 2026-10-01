import { describe, expect, it } from 'vitest';

import { packageName } from './index';

describe('@freetable/contracts', () => {
  it('is wired into the workspace', () => {
    expect(packageName).toBe('@freetable/contracts');
  });
});
