import { describe, expect, it } from 'vitest';

import { devToolsAllowed, isPermissionAllowed } from '../src/main/security-policy';

describe('devToolsAllowed', () => {
  it('is on in development builds and off in packaged builds unless SUITE_DEBUG=1', () => {
    expect(devToolsAllowed({ isPackaged: false, env: {} })).toBe(true);
    expect(devToolsAllowed({ isPackaged: true, env: {} })).toBe(false);
    expect(devToolsAllowed({ isPackaged: true, env: { SUITE_DEBUG: '0' } })).toBe(false);
    expect(devToolsAllowed({ isPackaged: true, env: { SUITE_DEBUG: '1' } })).toBe(true);
  });
});

describe('isPermissionAllowed', () => {
  it('denies everything but the app’s own clipboard use', () => {
    for (const permission of [
      'media',
      'geolocation',
      'notifications',
      'midi',
      'openExternal',
      'fullscreen',
      'hid',
    ])
      expect(isPermissionAllowed(permission, true)).toBe(false);
    expect(isPermissionAllowed('clipboard-read', true)).toBe(true);
    expect(isPermissionAllowed('clipboard-sanitized-write', true)).toBe(true);
    expect(isPermissionAllowed('clipboard-read', false)).toBe(false);
  });
});
