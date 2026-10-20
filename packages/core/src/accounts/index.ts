import { suiteError } from '@suite/contracts';

import { egressOf } from '../runtime/internals';
import { onLifecycle } from '../runtime/lifecycle';
import type { CoreServices } from '../services';
import { createAccountsService, type AccountsService } from './service';

// Review design §3.1: one accounts service per core, made on first use. Windows that close end their sign-ins in
// progress; the core closing drops memory-only accounts.

export type { AccountsService } from './service';

const services = new WeakMap<CoreServices, AccountsService>();

export function accountsService(core: CoreServices): AccountsService {
  const existing = services.get(core);
  if (existing) return existing;
  const gate = egressOf(core);
  if (gate === null) throw suiteError('INTERNAL', 'The core has no egress gate');
  const service = createAccountsService({
    store: core.store,
    gate,
    events: core.events,
    logger: core.logger,
    secrets: {
      encrypt: (plaintext) => core.secrets.encrypt(plaintext),
      decrypt: async ({ ciphertext }) => (await core.main.main.secrets.decrypt({ ciphertext })).plaintext,
    },
  });
  services.set(core, service);
  onLifecycle(core, {
    releaseOrigin: (origin) => service.releaseOrigin(origin),
    close: () => service.close(),
  });
  return service;
}
