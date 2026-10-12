import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

import ConnectionsOverlay from '../components/ConnectionsOverlay.vue';
import { useConnectionsUiStore } from '../stores/ui';

// The overlay is on screen from start-up (the welcome view mounts it), but the connection form and the known-hosts
// manager are needed only once opened: their code loads then, and they stay mounted (PERF-2, #62). The opening
// dialog and the prompts stay eager: opening a connection needs them at once.

const loaded = vi.hoisted(() => [] as string[]);

function stub(name: string) {
  loaded.push(name);
  return {
    __esModule: true,
    default: defineComponent({ name, render: () => h('div', { 'data-testid': `stub.${name}` }) }),
  };
}

vi.mock('../components/ConnectionForm.vue', () => stub('form'));
vi.mock('../components/KnownHostsManager.vue', () => stub('knownHosts'));
vi.mock('../components/OpeningDialog.vue', () => stub('opening'));
vi.mock('../components/prompts/PromptHost.vue', () => stub('prompts'));

describe('ConnectionsOverlay', () => {
  it('loads the form and the known-hosts manager only when they first open', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const wrapper = mount(ConnectionsOverlay, { global: { plugins: [pinia] } });
    await flushPromises();
    expect(loaded.sort()).toEqual(['opening', 'prompts']);

    const ui = useConnectionsUiStore();
    ui.openForm({ connectionId: null });
    await vi.waitFor(() => expect(wrapper.find('[data-testid="stub.form"]').exists()).toBe(true));
    ui.closeForm();
    ui.knownHosts = true;
    await vi.waitFor(() => expect(wrapper.find('[data-testid="stub.knownHosts"]').exists()).toBe(true));
    expect(wrapper.find('[data-testid="stub.form"]').exists()).toBe(true);
    expect(loaded.sort()).toEqual(['form', 'knownHosts', 'opening', 'prompts']);
    wrapper.unmount();
  });
});
