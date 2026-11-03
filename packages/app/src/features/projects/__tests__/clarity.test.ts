import type { SshHop } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import { tooltipOf } from '#app/shell/__tests__/tooltip';
import EnvironmentsEditor from '../components/EnvironmentsEditor.vue';
import JumpHostRow from '../components/JumpHostRow.vue';
import catalog from '../locales/en.json';

// UI clarity, pass 2: each icon button's tooltip names the action and what it acts on, and a button that's off says
// why.

let wrapper: { unmount(): void } | null = null;
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
});

const i18n = () => createI18n({ legacy: false, locale: 'en', messages: { en: catalog } });

const HOP: SshHop = { alias: null, host: 'bastion', port: null, user: null, auth: 'auto', keyFile: null };

describe('a jump host row', () => {
  function render(index: number, count: number) {
    const mounted = mount(JumpHostRow, {
      props: { hop: HOP, index, count, invalid: false },
      global: { plugins: [i18n()], stubs: { FileInput: true } },
      attachTo: document.body,
    });
    wrapper = mounted;
    return mounted;
  }

  it('names the jump host in each tooltip, and says why Move up and Move down are off at the ends', async () => {
    render(0, 2);
    const base = 'projects.servers.form.jump.0';
    expect(await tooltipOf(`${base}.up`)).toBe('Jump host 1 is already first');
    expect(await tooltipOf(`${base}.down`)).toBe('Move jump host 1 later in the chain');
    expect(await tooltipOf(`${base}.remove`)).toBe('Remove jump host 1');

    wrapper?.unmount();
    render(1, 2);
    const next = 'projects.servers.form.jump.1';
    expect(await tooltipOf(`${next}.up`)).toBe('Move jump host 2 earlier in the chain');
    expect(await tooltipOf(`${next}.down`)).toBe('Jump host 2 is already last');
  });
});

describe('the environments editor', () => {
  it("says why the last environment can't be removed, and names the one Remove takes off", async () => {
    const one = [{ key: 'dev', name: 'Development', tag: 'development' as const }];
    const mounted = mount(EnvironmentsEditor, {
      props: { modelValue: one },
      global: { plugins: [i18n()] },
      attachTo: document.body,
    });
    wrapper = mounted;
    expect(await tooltipOf('projects.environments.remove.dev')).toBe(
      'A Project keeps at least one environment',
    );

    await mounted.setProps({
      modelValue: [...one, { key: 'prod', name: 'Production', tag: 'production' as const }],
    });
    expect(await tooltipOf('projects.environments.remove.dev')).toBe(
      'Remove Development: Save asks before it goes, and names what is linked to it',
    );
  });
});
