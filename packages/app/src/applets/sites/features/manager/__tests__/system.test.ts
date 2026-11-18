import type { Site, SystemChange, SystemPreview } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { attachManager } from '../composables/context';
import {
  certificateIds,
  hostsMissing,
  rowAction,
  rowNotes,
  rowState,
  thumbprintText,
  undoOrder,
} from '../composables/system';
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

  it('reads a change that stopped part way as on, with a problem, and still offers Undo', () => {
    const stopped = change({ kind: 'caTrust', state: 'on', problem: 'elevationFailed' });
    expect(rowState(stopped)).toBe('onProblem');
    expect(rowAction(stopped)).toBe('undo');
    expect(rowState(change({ state: 'on' }))).toBe('on');
    expect(rowState(change({ state: 'off', problem: 'elevationCancelled' }))).toBe('off');
    expect(rowState(change({ state: 'drifted', problem: 'changedOutside' }))).toBe('drifted');
  });

  it('notes the ports’ system-wide effect, no browser database on Linux, and a removal by hand going unseen', () => {
    expect(rowNotes(change({ kind: 'lowPorts', mechanism: 'sysctl' }))).toEqual(['systemWide']);
    expect(rowNotes(change({ kind: 'lowPorts', available: false, mechanism: null }))).toEqual([]);
    const linux = change({
      kind: 'caTrust',
      state: 'on',
      mechanism: 'systemStore',
      detail: { fingerprint: 'a'.repeat(64), nss: 0 },
    });
    expect(rowNotes(linux)).toEqual(['nssNone']);
    expect(rowNotes({ ...linux, detail: { nss: 2 } })).toEqual([]);
    expect(rowNotes({ ...linux, state: 'off' })).toEqual([]);
    for (const mechanism of ['userKeychain', 'userRootStore'] as const) {
      expect(rowNotes(change({ kind: 'caTrust', state: 'on', mechanism }))).toEqual(['handRemoval']);
      expect(rowNotes(change({ kind: 'caTrust', state: 'off', mechanism }))).toEqual([]);
    }
  });

  it('writes a SHA-1 as Windows shows a thumbprint: upper case, in groups of eight', () => {
    expect(thumbprintText('0a1b2c3d4e5f60718293a4b5c6d7e8f901234567')).toBe(
      '0A1B2C3D 4E5F6071 8293A4B5 C6D7E8F9 01234567',
    );
  });

  it('finds no certificate in a preview that writes none', async () => {
    const resolver: SystemPreview = {
      previewHash: 'a'.repeat(64),
      kind: 'testNames',
      undo: false,
      mechanism: 'resolverFile',
      steps: [
        { action: 'writeFile', path: '/etc/resolver/test', content: 'nameserver 127.0.0.1\n', admin: true },
      ],
      manual: false,
      script: null,
    };
    expect(await certificateIds(resolver)).toBeNull();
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
  let listed: SystemChange[];
  let applied: SystemChange;
  /** What the ports toggle's confirm answers. */
  let confirmed: boolean;
  let confirms: string[];

  beforeEach(() => {
    setActivePinia(createPinia());
    calls = [];
    next = preview();
    confirmed = true;
    confirms = [];
    const record =
      (name: string, answer: () => unknown) =>
      (params: unknown): Promise<unknown> => {
        calls.push(`${name} ${JSON.stringify(params)}`);
        return Promise.resolve(answer());
      };
    const ports = change({ kind: 'lowPorts', available: false, mechanism: null });
    listed = [ports];
    applied = { ...ports, state: 'on' };
    attachManager({
      core: {
        sites: {
          system: {
            list: record('list', () => listed),
            preview: record('preview', () => next),
            apply: record('apply', () => applied),
            undo: record('undo', () => ports),
            check: record('check', () => ports),
          },
        },
      },
      toasts: { show: () => undefined },
      dialogs: {
        confirm: ({ title }: { title: string }) => {
          confirms.push(title);
          return Promise.resolve(confirmed);
        },
      },
      i18n: { t: (key: string) => key },
    } as unknown as FeatureContext);
  });

  it('toggles ports without a system change from its preview’s hash, once confirmed', async () => {
    const store = useSystemStore();
    await store.load();
    await store.toggle('lowPorts');
    expect(confirms).toEqual(['sites.system.ports.confirmTitle.on']);
    expect(calls).toEqual([
      'list {}',
      'preview {"kind":"lowPorts"}',
      `apply {"kind":"lowPorts","previewHash":"${HASH}"}`,
      'list {}',
    ]);
    expect(store.dialog).toBeNull();
  });

  it('changes nothing when the ports toggle’s confirm is cancelled', async () => {
    confirmed = false;
    const store = useSystemStore();
    await store.load();
    await store.toggle('lowPorts');
    expect(confirms).toEqual(['sites.system.ports.confirmTitle.on']);
    expect(calls).toEqual(['list {}', 'preview {"kind":"lowPorts"}']);
    expect(store.dialog).toBeNull();
    expect(store.changes[0]?.state).toBe('off');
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

  it('keeps the problem a Turn on met while the row is as it left it, since the list reads none back', async () => {
    const trust = change({ kind: 'caTrust', mechanism: 'systemStore' });
    listed = [trust];
    applied = { ...trust, state: 'on', problem: 'elevationFailed' };
    next = preview({
      kind: 'caTrust',
      mechanism: 'systemStore',
      steps: [{ action: 'run', argv: ['x'], admin: true }],
    });
    const store = useSystemStore();
    await store.load();
    await store.ask('caTrust', false);
    listed = [{ ...trust, state: 'on' }];
    await store.confirm();

    expect(store.changes[0]).toMatchObject({ state: 'on', problem: 'elevationFailed' });
    listed = [trust];
    await store.load();
    expect(store.changes[0]).toMatchObject({ state: 'off', problem: null });
    listed = [{ ...trust, state: 'on' }];
    await store.load();
    expect(store.changes[0]?.problem).toBeNull();
  });
});
