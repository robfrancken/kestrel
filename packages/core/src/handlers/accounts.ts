import { accountsService } from '../accounts';
import { defineHandlers } from '../server/handlers';

// accounts.* (review design §3.2, §3.6): code-host sign-ins, shared by every applet. accounts.addToken's params hold a
// token: nothing here logs params, and the RPC server logs no params either.

export default defineHandlers({
  'accounts.list': (_params, { services }) => accountsService(services).list(),
  'accounts.signIn.start': (params, { services, origin }) =>
    accountsService(services).startSignIn(params, origin),
  'accounts.signIn.cancel': ({ flowId }, { services, origin }) =>
    accountsService(services).cancelSignIn(flowId, origin),
  'accounts.addToken': (params, { services }) => accountsService(services).addToken(params),
  'accounts.test': ({ accountId }, { services, signal }) => accountsService(services).test(accountId, signal),
  'accounts.remove': ({ accountId }, { services }) => accountsService(services).remove(accountId),
});
