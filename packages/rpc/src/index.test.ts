import { describe, expect, it } from 'vitest';

import { packageName } from './index';

describe('@freetable/rpc', () => {
  it('is wired into the workspace', () => {
    expect(packageName).toBe('@freetable/rpc');
  });
});
