import type { CORE_METHODS, CoreMethodName, ParsedParamsOf, ResultOf } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { systemService } from '#core/applets/sites/system/changes';
import settings from '#core/handlers/settings';
import type { HandlerContext } from '#core/server/handlers';
import type { CoreServices } from '#core/services';
import { ORIGIN, siteDraft, systemWorld, type WorldOptions } from './system-world';

// `sites.dnsPort` holds still while .test names is on: the system resolver and the responder move only when .test
// names is applied again, so a new port before that would leave .test names unanswered once the core restarts.

function world(options: WorldOptions = { platform: 'darwin' }) {
  const made = systemWorld(options);
  const { system, store } = made;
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
  return { ...made, broadcast, call, testNamesOn };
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

describe('a port change while a .test names change waits', () => {
  it('starts the responder on the port the resolver was written with, set while the change waited for approval', async () => {
    const { deps, files, store, calls, call } = world();
    // The user changes the port while the confirm is open: .test names isn't on yet, so the guard lets it through.
    const system = systemService({
      ...deps,
      approve: () => Promise.resolve(void store.settings.set('sites.dnsPort', 15354)),
    });
    await system.apply('testNames', (await system.preview('testNames', false)).previewHash, ORIGIN);

    expect(files.get('/etc/resolver/test')).toContain('port 15353');
    expect(calls.responder).toEqual(['start 15353']);
    expect(store.siteSystemChanges.get('testNames')?.details.dnsPort).toBe(15353);
    calls.responder.length = 0;
    await systemService(deps).start();
    expect(calls.responder).toEqual(['start 15353']);

    // The setting can go back to the resolver's port, but nowhere else.
    await expect(call('settings.set', { key: 'sites.dnsPort', value: 15355 })).rejects.toMatchObject(refusal);
    await call('settings.set', { key: 'sites.dnsPort', value: 15353 });
    expect(store.settings.get()['sites.dnsPort']).toBe(15353);
  });

  it('the manual path: starts the responder on the port of the script the user ran', async () => {
    const { files, store, calls, system } = world({
      platform: 'linux',
      resolvConf: '/run/systemd/resolve/stub-resolv.conf',
      resolvectl: true,
      pkexec: false,
    });
    store.sites.insert(siteDraft('shop'));
    const preview = await system.preview('testNames', false);
    store.settings.set('sites.dnsPort', 15354);
    // The user ran the script with sudo.
    for (const step of preview.steps) if (step.action === 'writeFile') files.set(step.path, step.content);

    expect(await system.check('testNames', preview.previewHash, ORIGIN)).toMatchObject({ state: 'on' });
    expect(calls.responder).toEqual(['start 15353']);
  });
});

describe('an invalid port', () => {
  it('reports the schema error, not the hold, while .test names is on', async () => {
    const { store, call, testNamesOn } = world();
    await testNamesOn();
    const failure = await call('settings.set', { key: 'sites.dnsPort', value: 80 }).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({
      code: 'INVALID_INPUT',
      message: 'Invalid value for setting sites.dnsPort',
    });
    expect(failure).not.toMatchObject({ data: { reason: 'testNamesOn' } });
    expect(store.settings.get()['sites.dnsPort']).toBe(15353);
  });
});
