import { describe, expect, it } from 'vitest';

import { packageName } from './index';

describe('@freetable/ui-kit', () => {
  it('is wired into the workspace', () => {
    expect(packageName).toBe('@freetable/ui-kit');
  });
});
