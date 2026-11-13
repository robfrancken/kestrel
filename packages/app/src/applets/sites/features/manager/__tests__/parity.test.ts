import type { SiteParity } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { attachManager } from '../composables/context';
import { extensionsState, keyChanged, parityRows } from '../composables/parity';
import { useParityStore } from '../stores/parity';

// The parity view (local sites Phase 3 plan §3.5, PR 17, with the #360 review's notes): it opens without reading
// anything, and connects only on the user's press, since servers.open may ask about a host key or for a password.
// Extensions are "not compared" when either PHP is unknown, never "no difference".

const parity = (patch: Partial<SiteParity> = {}): SiteParity => ({
  site: { id: 's1', name: 'shop' },
  server: { id: 'web-1', name: 'web-1' },
  env: [],
  localEnv: 'present',
  serverEnv: 'present',
  truncated: false,
  php: { local: '8.4.3', server: '8.3', match: 'minor' },
  extensions: [],
  problems: [],
  ...patch,
});

describe('the parity store', () => {
  const calls: unknown[] = [];
  beforeEach(() => {
    setActivePinia(createPinia());
    calls.length = 0;
    attachManager({
      core: {
        sites: {
          parity: (params: unknown) => {
            calls.push(params);
            return Promise.resolve(parity());
          },
        },
      },
      toasts: { show: () => undefined },
      i18n: { t: (key: string) => key },
    } as unknown as FeatureContext);
  });

  it('opens without reading the server, and compares only on the press', async () => {
    const store = useParityStore();
    store.open({ projectId: 'p1', environmentKey: 'production', siteId: 's1' });
    expect(calls).toEqual([]);
    expect(store.result).toBeNull();

    await store.compare();

    expect(calls).toEqual([{ projectId: 'p1', environmentKey: 'production', siteId: 's1' }]);
    expect(store.result).toMatchObject({ php: { match: 'minor' } });
    store.setEnvironment('staging');
    expect(store.result).toBeNull();
    expect(calls).toHaveLength(1);
  });
});

describe('the parity wording', () => {
  it('says extensions were not compared when either PHP is unknown, and same only when both are known', () => {
    expect(extensionsState(parity({ php: { local: null, server: '8.3', match: 'unknown' } }))).toBe(
      'notCompared',
    );
    expect(extensionsState(parity({ php: { local: '8.4.3', server: null, match: 'unknown' } }))).toBe(
      'notCompared',
    );
    expect(extensionsState(parity())).toBe('same');
    expect(extensionsState(parity({ extensions: [{ name: 'redis', local: true, server: false }] }))).toBe(
      'differ',
    );
  });

  it('marks a key that differs between the two sides, and not one the server wasn’t read for', () => {
    expect(keyChanged({ key: 'A', local: 'set', server: 'missing' })).toBe(true);
    expect(keyChanged({ key: 'A', local: 'empty', server: 'set' })).toBe(true);
    expect(keyChanged({ key: 'A', local: 'set', server: 'set' })).toBe(false);
    expect(keyChanged({ key: 'A', local: 'set', server: 'unknown' })).toBe(false);
  });
});

// UI design pass v2 (board OutCompare): the comparison as what differs, how serious, and what matches.
describe('what differs and what matches', () => {
  it('lists PHP, the extensions and the changed keys that differ, and names what matches', () => {
    const rows = parityRows(
      parity({
        php: { local: '8.4.3', server: '8.3', match: 'minor' },
        extensions: [{ name: 'redis', local: true, server: false }],
        env: [
          { key: 'MAIL_HOST', local: 'set', server: 'missing' },
          { key: 'APP_KEY', local: 'set', server: 'set' },
          { key: 'DEBUGBAR', local: 'missing', server: 'set' },
        ],
      }),
    );
    expect(rows.differ.map((row) => [row.id, row.severity])).toEqual([
      ['php', 'warning'],
      ['extension.redis', 'danger'],
      ['env.MAIL_HOST', 'danger'],
      ['env.DEBUGBAR', 'warning'],
    ]);
    expect(rows.match).toEqual(['APP_KEY']);
  });

  it('counts the same PHP as a match, a major gap as serious, and leaves keys unread there out of both', () => {
    expect(parityRows(parity({ php: { local: '8.3', server: '8.3', match: 'same' } })).match).toEqual([
      'PHP 8.3',
    ]);
    expect(
      parityRows(parity({ php: { local: '8.4', server: '7.4', match: 'major' } })).differ[0]?.severity,
    ).toBe('danger');
    const unread = parityRows(parity({ env: [{ key: 'APP_KEY', local: 'set', server: 'unknown' }] }));
    expect(unread.differ.filter((row) => row.kind === 'env')).toEqual([]);
    expect(unread.match).toEqual([]);
  });
});
