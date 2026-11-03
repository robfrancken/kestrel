import type { CORE_METHODS, CoreMethodName, ParsedParamsOf, ResultOf } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import settings from '#core/handlers/settings';
import type { HandlerContext } from '#core/server/handlers';
import type { CoreServices } from '#core/services';
import { ORIGIN, systemWorld } from './system-world';

// `sites.dnsPort` holds still while .test names is on: the system resolver and the responder move only when .test
// names is applied again, so a new port before that would leave .test names unanswered once the core restarts.

function world() {
  const { system, store } = systemWorld({ platform: 'darwin' });
  const broadcast = vi.fn();
  const ctx = {
    signal: new AbortController().signal,
    origin: ORIGIN,
    services: { store, events: { broadcast } } as unknown as CoreServices,
  };
  const call = async <M extends 'settings.set' | 'settings.reset'>(
    method: M,
    params: ParsedParamsOf<typeof CORE_METHODS, M>,
  ): Promise<ResultOf<typeof CORE_METHODS, M>> =>
    (await (settings[method as CoreMethodName] as (p: unknown, c: HandlerContext) => unknown)(
      params,
      ctx,
    )) as never;
  const testNamesOn = async () =>
    system.apply('testNames', (await system.preview('testNames', false)).previewHash, ORIGIN);
  return { system, store, broadcast, call, testNamesOn };
}

const refusal = { code: 'INVALID_INPUT', data: { reason: 'testNamesOn' } };

describe('sites.dnsPort while .test names is on', () => {
  it('changes freely while .test names is off', async () => {
    const { store, call } = world();
    await call('settings.set', { key: 'sites.dnsPort', value: 15354 });
    expect(store.settings.get()['sites.dnsPort']).toBe(15354);
  });

  it('refuses a new port, and leaves the setting and the resolver as they were', async () => {
    const { store, broadcast, call, testNamesOn } = world();
    await testNamesOn();
    await expect(call('settings.set', { key: 'sites.dnsPort', value: 15354 })).rejects.toMatchObject(refusal);
    expect(store.settings.get()['sites.dnsPort']).toBe(15353);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('refuses a reset that would move it, but not one that leaves it where it is', async () => {
    const { store, call, testNamesOn } = world();
    await call('settings.set', { key: 'sites.dnsPort', value: 15354 });
    await testNamesOn();
    await expect(call('settings.reset', { keys: ['sites.dnsPort'] })).rejects.toMatchObject(refusal);
    await expect(call('settings.reset', {})).rejects.toMatchObject(refusal);
    expect(store.settings.get()['sites.dnsPort']).toBe(15354);
    await call('settings.set', { key: 'sites.dnsPort', value: 15354 });
    await call('settings.reset', { keys: ['sites.basePort'] });
  });

  it('changes again once .test names is undone', async () => {
    const { system, store, call, testNamesOn } = world();
    await testNamesOn();
    await system.undo('testNames', (await system.preview('testNames', true)).previewHash, ORIGIN);
    await call('settings.set', { key: 'sites.dnsPort', value: 15354 });
    expect(store.settings.get()['sites.dnsPort']).toBe(15354);
  });
});
