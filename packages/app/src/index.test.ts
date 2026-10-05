import { describe, expect, it } from 'vitest';

import { packageName } from './index';

describe('@suite/app', () => {
  it('is wired into the workspace', () => {
    expect(packageName).toBe('@suite/app');
  });
});
