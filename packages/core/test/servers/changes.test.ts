import { describe, expect, it } from 'vitest';

import { registerServerChanges, serverChanges, type ServerChangeProvider } from '#core/servers/changes';
import type { CoreServices } from '#core/services';

// Monitor applet design §4.9 (WP 16.18): the monitor applet changes a server through deploy's engine without importing
// deploy. deploy registers the provider; the monitor applet asks here. No core starts in this file, so nothing else
// registered.

const core = {} as CoreServices;
const provider = {} as ServerChangeProvider;

describe('server changes', () => {
  it('are unsupported until a provider registers, and again once it unregisters', () => {
    expect(() => serverChanges(core)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
    const asked: unknown[] = [];
    const unregister = registerServerChanges((services) => {
      asked.push(services);
      return provider;
    });
    expect(serverChanges(core)).toBe(provider);
    expect(asked).toEqual([core]);
    unregister();
    expect(() => serverChanges(core)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });

  it('keeps the latest registration, and an older one unregistering leaves it', () => {
    const other = {} as ServerChangeProvider;
    const first = registerServerChanges(() => provider);
    const second = registerServerChanges(() => other);
    first();
    expect(serverChanges(core)).toBe(other);
    second();
  });
});
