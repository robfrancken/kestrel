import type { ManagedRuntime, SystemChange, SystemPreview } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { attachManager } from '../composables/context';
import { useManagedStore } from '../stores/managed';
import { useSystemStore } from '../stores/system';

// UI clarity audit items 43 and 44 (2026-11-03): deleting a downloaded runtime and the ports toggle both ask first,
// and Cancel leaves everything as it was. The stores run against a fake core here: the mock's ports row is Linux's
// manual script, never the toggle.

const php: ManagedRuntime = {
  kind: 'php',
  version: '8.4.23',
  line: '8',
  size: 21_400_000,
  diskBytes: 64_200_000,
  state: 'installed',
  update: null,
  inUse: false,
  host: 'dl.static-php.dev',
  licence: 'PHP-3.01',
};

const ports: SystemChange = {
  kind: 'lowPorts',
  available: false,
  state: 'off',
  mechanism: null,
  appliedAt: null,
  problem: null,
  detail: {},
};

const noSteps: SystemPreview = {
  previewHash: 'a'.repeat(64),
  kind: 'lowPorts',
  undo: false,
  mechanism: null,
  steps: [],
  manual: false,
  script: null,
};

const t = (key: string, params?: Record<string, unknown>) =>
  `${key}${params ? ` ${JSON.stringify(params)}` : ''}`;

let answer = false;
const confirm = vi.fn(() => Promise.resolve(answer));
const core = {
  sites: {
    managed: { list: vi.fn(() => Promise.resolve([php])), remove: vi.fn(() => Promise.resolve({})) },
    system: {
      list: vi.fn(() => Promise.resolve([ports])),
      preview: vi.fn(() => Promise.resolve(noSteps)),
      apply: vi.fn(() => Promise.resolve({ ...ports, state: 'on' })),
    },
  },
};
let detach: () => void = () => undefined;

beforeEach(() => {
  setActivePinia(createPinia());
  answer = false;
  vi.clearAllMocks();
  detach = attachManager({
    core,
    dialogs: { confirm },
    i18n: { t },
    toasts: { show: vi.fn() },
  } as unknown as FeatureContext);
});
afterEach(() => detach());

describe('Delete download… (item 43)', () => {
  it('names the runtime and the sites that need it, and Cancel keeps it', async () => {
    const store = useManagedStore();
    await store.remove(php);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringContaining('8.4.23') as string,
        message: expect.stringContaining('sites.runtimes.removeMessage') as string,
        confirmLabel: expect.stringContaining('sites.runtimes.removeConfirm') as string,
        destructive: true,
      }),
    );
    expect(core.sites.managed.remove).not.toHaveBeenCalled();
    expect(store.removing).toBeNull();
  });

  it('deletes it once confirmed', async () => {
    answer = true;
    await useManagedStore().remove(php);
    expect(core.sites.managed.remove).toHaveBeenCalledWith({ kind: 'php', version: '8.4.23' });
  });
});

describe('the ports toggle (item 44)', () => {
  it('asks before a change with no system step, and Cancel changes nothing', async () => {
    const store = useSystemStore();
    await store.load();
    await store.toggle('lowPorts');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('sites.system.ports.confirmMessage') as string,
      }),
    );
    expect(core.sites.system.apply).not.toHaveBeenCalled();
    expect(store.dialog).toBeNull();
  });

  it('applies it once confirmed', async () => {
    answer = true;
    const store = useSystemStore();
    await store.load();
    await store.toggle('lowPorts');
    expect(core.sites.system.apply).toHaveBeenCalledWith({
      kind: 'lowPorts',
      previewHash: noSteps.previewHash,
    });
  });
});
