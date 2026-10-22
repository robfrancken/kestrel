import { toSuiteError } from '@suite/contracts';

import { defineHandlers } from '../server/handlers';
import { recordAccessChange } from '../timeline/structure';
import { applySecurity, previewSecurity } from '../users/apply';
import { listPrincipals } from '../users/list';
import { usersDeps } from '../users/methods';
import { listPrivileges } from '../users/privileges';

// users.* (WP 4.1, WP 5.11 plan §2.3–§2.8): the server's accounts and grants, read on the connection's meta session;
// and changes previewed as display text, gated under the `admin` safety origin and run on a job session of their own.
// Applied changes on protected Project environments go to the timeline (suite principles §6), and so does a batch that
// stopped part-way with statements left applied (review of #232).

export default defineHandlers({
  'users.list': (params, { services, signal }) => listPrincipals(usersDeps(services), params, signal),
  'users.privileges': (params, { services, signal }) => listPrivileges(usersDeps(services), params, signal),
  'users.preview': (params, { services, signal }) => previewSecurity(usersDeps(services), params, signal),
  'users.apply': async (params, { services, signal }) => {
    const result = await applySecurity(usersDeps(services), params, signal).catch(async (error: unknown) => {
      const executed = toSuiteError(error).data?.['executedStatements'];
      if (typeof executed === 'number' && executed > 0)
        await recordAccessChange(services, {
          connectionId: params.connectionId,
          operations: params.operations,
          executed,
          failed: true,
        });
      throw error;
    });
    if (result.status === 'done' && result.executed > 0)
      await recordAccessChange(services, {
        connectionId: params.connectionId,
        operations: params.operations,
        executed: result.executed,
      });
    return result;
  },
});
