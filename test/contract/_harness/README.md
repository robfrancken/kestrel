# RPC contract tests

Contract tests keep the mock core honest (spec 04 §1). Each file `test/contract/<namespace>.contract.ts` exercises one RPC namespace through the typed client, and every case runs twice: against `@suite/mock-core`, and against the real core (`startCore()` over an in-memory transport, with a fresh data directory). Both sides validate every result against the catalog.

```bash
pnpm test:contract                          # type-checks test/contract, then runs every file against both targets
SUITE_CONTRACT_TARGETS=mock pnpm test:contract  # only the mock (or only `core`)
```

## Writing a contract file

The WP that implements a namespace in the core owns its contract file (spec 02 §6.4). `_harness/` belongs to WP 0.2.

```ts
import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';

contract('settings', ({ test }) => {
  test('sets a valid value', async ({ core }) => {
    expect((await core.settings.set({ key: 'editor.fontSize', value: 16 }))['editor.fontSize']).toBe(16);
  });

  test(
    'broadcasts settings.changed to every window',
    async ({ core, openWindow }) => {
      const other = openWindow('other');
      const seen = nextEvent(other, 'settings.changed');
      await core.settings.set({ key: 'grid.nullText', value: '∅' });
      expect((await seen).keys).toEqual(['grid.nullText']);
    },
    { mockOnly: '1.7' },
  );
});
```

| Part                                       | What it does                                                                                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contract(namespace, define)`              | Registers `<namespace> [mock]` and `<namespace> [core]`; each case gets a fresh instance of its target                                                                 |
| `test(name, run, { mockOnly?, timeout? })` | One case. `run` receives `{ core, target, openWindow }`                                                                                                                |
| `mockOnly: '<WP>'`                         | The core doesn't implement this yet: the case is skipped on the core and reported as "mock only until WP x.y". The owning WP removes the option when its handlers land |
| `timeout: <ms>`                            | The least time the case gets. Without it, a case gets 20 s on the core, which starts processes and opens real databases, and 5 s on the mock (`DEFAULT_TIMEOUT_MS`)    |
| `openWindow(windowId?)`                    | Another window on the same instance, for broadcast and origin-routing cases                                                                                            |
| `nextEvent(client, event, timeoutMs?)`     | The next event of that name, or a rejection after the timeout                                                                                                          |

Start from data the API itself creates: the mock ships fixture connections, the core starts empty. When a case can only pass on a server engine (Postgres), WP 1.6 adds the tag and the Docker target it needs.
