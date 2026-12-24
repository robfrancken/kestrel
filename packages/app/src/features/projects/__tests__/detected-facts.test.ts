import type { ProjectFacts } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { createShellI18n } from '#app/i18n';
import { discoverFeatureLocales } from '#app/shell/registry';
import DetectedFacts from '../components/DetectedFacts.vue';

// Hunt 7, call 9 (spec 02 §5.ch): Open a project folder said "Nothing detected in this folder." for a folder the sites
// applet serves as a plain PHP site. ProjectFacts.php names it.

const i18n = createShellI18n(discoverFeatureLocales());

const NOTHING: ProjectFacts = {
  laravel: false,
  phpConstraint: null,
  nodeEngines: null,
  gitRemote: null,
  defaultBranch: null,
  envDatabase: null,
};

const facts = (detected: Partial<ProjectFacts>) => {
  const wrapper = mount(DetectedFacts, {
    props: { facts: { ...NOTHING, ...detected } },
    global: { plugins: [i18n] },
  });
  const text = wrapper.get('[data-testid="projects.facts"]').text();
  const framework = wrapper.find('[data-testid="projects.facts.framework"]');
  wrapper.unmount();
  return { text, framework: framework.exists() ? framework.text() : null };
};

describe('DetectedFacts', () => {
  it('names a plain PHP folder, with no composer.json constraint', () => {
    const { text, framework } = facts({ php: true });
    expect(framework).toBe('Plain PHP');
    expect(text).not.toContain('Nothing detected');
  });

  it('names Laravel for a Laravel app, not plain PHP', () => {
    expect(facts({ laravel: true, php: true }).framework).toBe('Laravel');
  });

  it('says nothing was detected when the folder holds no PHP, or the core is older than 2.83.0', () => {
    for (const detected of [{ php: false }, {}]) {
      const { text, framework } = facts(detected);
      expect(framework).toBeNull();
      expect(text).toBe('Nothing detected in this folder.');
    }
  });
});
