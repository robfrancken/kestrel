import { describe, expect, it } from 'vitest';

import feature from '../feature';
import catalog from '../locales/en.json';

// UI clarity, pass 2: every Settings entry the deploy applet registers says what it changes, where it applies and what
// its extremes do, in `settings.setting.<key>.description`. A new entry without one fails here.

/** The catalog's string at a dotted path; undefined when there is none. */
function message(path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], catalog);
}

describe('the deploy applet’s Settings entries', () => {
  const keys = (feature.settingsSections ?? []).flatMap((section) => section.keys ?? []);

  it('registers at least one', () => {
    expect(keys.length).toBeGreaterThan(0);
  });

  it.each(keys)('%s has a label and a helper', (key) => {
    expect(message(`settings.setting.${key}.label`)).toEqual(expect.any(String));
    const helper = message(`settings.setting.${key}.description`);
    expect(typeof helper === 'string' && helper.trim().length > 0).toBe(true);
  });

  // Settings v2 (board SetOrbit): one Deploys card, its row with its own tile and its unit.
  it('groups its entry under Deploys, with its own tile and unit', () => {
    const [section] = feature.settingsSections ?? [];
    expect(section?.headings?.['deploy.historyLimit']).toBe('deploy.settings.heading.deploys');
    expect(section?.icons?.rows?.['deploy.historyLimit']).toBeDefined();
    expect(message('deploy.settings.heading.deploys')).toBe('Deploys');
    expect(message('settings.setting.deploy.historyLimit.unit')).toBe('runs');
  });
});
