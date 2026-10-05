import { describe, expect, it } from 'vitest';

import { packageName } from './index';

describe('@suite/grid', () => {
  it('is wired into the workspace', () => {
    expect(packageName).toBe('@suite/grid');
  });
});
