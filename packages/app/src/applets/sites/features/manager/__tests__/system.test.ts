import type { Site, SystemChange, SystemPreview } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { attachManager } from '../composables/context';
import { hostsMissing, rowAction, undoOrder } from '../composables/system';
import { useSystemStore } from '../stores/system';

// WP 13.16e (local sites Phase 3 plan §3.2, PR 9): the System integration panel's rules. A row offers Turn on while off
// and Undo while on or changed outside; the ports row where it needs no system change is a toggle; Undo everything
// goes ports, CA, names; and the header names a main site's .test name the hosts block lacks. The store never runs a step the user didn't see: a toggle whose
// preview has steps opens the preview instead.

const change = (patch: Partial<SystemChange>): SystemChange => ({
  kind: 'testNames',
  available: true,
  state: 'off',
  mechanism: 'resolverFile',
  appliedAt: null,
  problem: null,
  detail: {},
  ...patch,
});

describe('the rules', () => {
  it('offers Turn on while off, Undo while on or changed outside, and a toggle for ports without a change', () => {
    expect(rowAction(change({ state: 'off' }))).toBe('apply');
    expect(rowAction(change({ state: 'on' }))).toBe('undo');
    expect(rowAction(change({ state: 'drifted' }))).toBe('undo');
    expect(rowAction(change({ kind: 'lowPorts', available: false, mechanism: null }))).toBe('toggle');
  });

  it('undoes everything in reverse order: ports, the CA, then names', () => {
    expect(
      undoOrder([
        change({ kind: 'testNames', state: 'on' }),
        change({ kind: 'caTrust', state: 'drifted' }),
        change({ kind: 'lowPorts', state: 'on' }),
      ]),
    ).toEqual(['lowPorts', 'caTrust', 'testNames']);
    expect(
      undoOrder([
        change({ kind: 'testNames', state: 'on' }),
        change({ kind: 'caTrust', state: 'off' }),
        change({ kind: 'lowPorts', state: 'on', available: false }),
      ]),
    ).toEqual(['testNames']);
  });

  it('names a main site’s .test name the hosts block lacks, and nothing otherwise', () => {
    const site = { slug: 'shop', branch: null } as unknown as Site;
    const hosts = change({ state: 'on', mechanism: 'hostsBlock', detail: { names: ['blog.test'] } });
    expect(hostsMissing(site, hosts)).toBe('shop.test');
    expect(hostsMissing(site, { ...hosts, detail: { names: ['shop.test'] } })).toBeNull();
    expect(hostsMissing(site, { ...hosts, mechanism: 'resolverFile' })).toBeNull();
    expect(hostsMissing(site, { ...hosts, state: 'off' })).toBeNull();
    expect(hostsMissing({ ...site, branch: { mainSiteId: 'x' } } as unknown as Site, hosts)).toBeNull();
    expect(hostsMissing(site, undefined)).toBeNull();
  });
});

describe('the store', () => {
  const HASH = 'a'.repeat(64);
  const preview = (patch: Partial<SystemPreview> = {}): SystemPreview => ({
    previewHash: HASH,
    kind: 'lowPorts',
    undo: false,
    mechanism: null,
    steps: [],
    manual: false,
    script: null,
    ...patch,
  });
  let calls: string[];
  let next: SystemPreview;

  beforeEach(() => {
    setActivePinia(createPinia());
    calls = [];
    next = preview();
    const record =
      (name: string, answer: () => unknown) =>
      (params: unknown): Promise<unknown> => {
        calls.push(`${name} ${JSON.stringify(params)}`);
        return Promise.resolve(answer());
      };
    const ports = change({ kind: 'lowPorts', available: false, mechanism: null });
    attachManager({
      core: {
        sites: {
          system: {
            list: record('list', () => [ports]),
            preview: record('preview', () => next),
            apply: record('apply', () => ({ ...ports, state: 'on' })),
            undo: record('undo', () => ports),
            check: record('check', () => ports),
          },
        },
      },
      toasts: { show: () => undefined },
      i18n: { t: (key: string) => key },
    } as unknown as FeatureContext);
  });

  it('toggles ports without a system change straight from its preview’s hash', async () => {
    const store = useSystemStore();
    await store.load();
    await store.toggle('lowPorts');
    expect(calls).toEqual([
      'list {}',
      'preview {"kind":"lowPorts"}',
      `apply {"kind":"lowPorts","previewHash":"${HASH}"}`,
      'list {}',
    ]);
    expect(store.dialog).toBeNull();
  });

  it('opens the preview instead when a toggle’s preview has steps: nothing runs unseen', async () => {
    next = preview({ steps: [{ action: 'run', argv: ['sysctl', '-w', 'x=1'], admin: true }] });
    const store = useSystemStore();
    await store.load();
    await store.toggle('lowPorts');
    expect(calls.some((call) => call.startsWith('apply'))).toBe(false);
    expect(store.dialog?.previews).toEqual([next]);
    expect(store.dialog?.act).toBe(true);
  });
});
