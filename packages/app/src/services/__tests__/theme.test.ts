import { defaultSettings, type Settings } from '@suite/contracts';
import { describe, expect, it } from 'vitest';
import { nextTick, shallowRef } from 'vue';

import { accentFor, applyTheme } from '../theme';

describe('theme', () => {
  it('applies theme, density and font sizes, and follows changes', async () => {
    const root = document.createElement('div');
    const settings = shallowRef<Settings>({
      ...defaultSettings(),
      'appearance.theme': 'dark',
      'appearance.uiFontSize': 14,
    });
    const stop = applyTheme(settings, root);
    expect(root.classList.contains('dark')).toBe(true);
    expect(root.dataset['density']).toBe('compact');
    expect(root.style.getPropertyValue('--suite-ui-font-size')).toBe('14px');
    settings.value = {
      ...settings.value,
      'appearance.theme': 'light',
      'appearance.density': 'comfortable',
      'grid.fontFamily': 'Iosevka',
    };
    await nextTick();
    expect(root.classList.contains('dark')).toBe(false);
    expect(root.dataset['density']).toBe('comfortable');
    expect(root.style.getPropertyValue('--suite-grid-font-family')).toBe('Iosevka');
    stop();
  });

  it('uses the connection color, else its environment, for the accent', () => {
    expect(accentFor({ color: '#112233', environment: 'production' })).toBe('#112233');
    expect(accentFor({ color: null, environment: 'production' })).toBe('var(--env-production)');
    expect(accentFor(null)).toBeNull();
  });
});
