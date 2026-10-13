import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { createI18n } from 'vue-i18n';

import { SHELL_KEY } from '../../../../../shell/use-shell';
import TransferOverlay from '../components/TransferOverlay.vue';
import { useTransferUiStore } from '../stores/ui';

// The overlay sits in the status bar from the moment a connection opens, but none of its dialogs' code is needed until
// one of them opens: each loads then, and stays mounted (PERF-2, #62).

const loaded = vi.hoisted(() => [] as string[]);

function stub(name: string) {
  loaded.push(name);
  return {
    __esModule: true,
    default: defineComponent({ name, render: () => h('div', { 'data-testid': `stub.${name}` }) }),
  };
}

vi.mock('../components/ExportDialog.vue', () => stub('export'));
vi.mock('../components/import/ImportWizard.vue', () => stub('importCsv'));
vi.mock('../components/RunSqlFileDialog.vue', () => stub('runSqlFile'));
vi.mock('../components/BackupDialog.vue', () => stub('backup'));
vi.mock('../components/RestoreDialog.vue', () => stub('restore'));

describe('TransferOverlay', () => {
  it('loads a dialog only when it first opens, then keeps it mounted', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    // The overlay lives in the shell's status bar: it reads the shell (for Reconnect) and the catalog.
    const i18n = createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false });
    const wrapper = mount(TransferOverlay, {
      global: { plugins: [pinia, i18n], provide: { [SHELL_KEY as symbol]: { featureContext: {} } } },
    });
    await flushPromises();
    expect(wrapper.find('[data-testid="transfer.overlay"]').exists()).toBe(true);
    expect(loaded).toEqual([]);

    const ui = useTransferUiStore();
    ui.open({ kind: 'backup', connectionId: 'c1' });
    await vi.waitFor(() => expect(wrapper.find('[data-testid="stub.backup"]').exists()).toBe(true));
    expect(loaded).toEqual(['backup']);

    ui.close();
    ui.open({ kind: 'export', source: { kind: 'query', connectionId: 'c1', sql: 'select 1' } as never });
    await vi.waitFor(() => expect(wrapper.find('[data-testid="stub.export"]').exists()).toBe(true));
    expect(wrapper.find('[data-testid="stub.backup"]').exists()).toBe(true);
    expect(loaded).toEqual(['backup', 'export']);
    wrapper.unmount();
  });
});
