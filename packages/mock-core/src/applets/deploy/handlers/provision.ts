import { defineMockHandlers } from '#mock-core/runtime/define';
import { discardProvision, provisionPlan } from '../provision';
import { provisionCheck } from '../provision-check';
import {
  applyProvision,
  cancelProvision,
  getProvision,
  listProvisions,
  resumeProvision,
} from '../provision-run';

// Provisioning (deploy Phase 3 plan §3.1–§3.3): the check, a plan registered as the approval's preview, and a run that
// applies its change sets one job at a time; deploy.provision.changed goes to every window.

export default defineMockHandlers({
  'deploy.provision.check': ({ serverId }, { mock }) => provisionCheck(mock, serverId),
  'deploy.provision.plan': (params, { mock }) => provisionPlan(mock, params),
  'deploy.provision.apply': (params, { mock, origin, signal }) =>
    applyProvision(mock, params, origin, signal),
  'deploy.provision.discard': ({ planId }, { mock }) => discardProvision(mock, planId),
  'deploy.provision.get': ({ provisionId }, { mock }) => getProvision(mock, provisionId),
  'deploy.provision.list': (params, { mock }) => listProvisions(mock, params),
  'deploy.provision.cancel': ({ provisionId }, { mock }) => cancelProvision(mock, provisionId),
  'deploy.provision.resume': ({ provisionId }, { mock, origin }) =>
    resumeProvision(mock, provisionId, origin),
});
