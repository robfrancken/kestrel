import { describe, expect, it } from 'vitest';

import { ACCENTED_APPLETS, appletAccent, partColor } from './accents';

describe('appletAccent', () => {
  it.each(ACCENTED_APPLETS)('gives %s its own token', (id) => {
    expect(appletAccent(id)).toBe(`var(--applet-${id})`);
  });

  it('gives an unknown applet grey, never a made-up token', () => {
    expect(appletAccent('nope')).toBe('var(--muted-foreground)');
  });
});

describe('partColor', () => {
  it('prefers the applet accent, then the tone, then grey', () => {
    expect(partColor({ applet: 'sites', tone: 'danger' })).toBe('var(--applet-sites)');
    expect(partColor({ tone: 'danger' })).toBe('var(--danger)');
    expect(partColor({})).toBe('var(--muted-foreground)');
  });
});
