import { defineHandlers } from '#core/server/handlers';
import { vulnsService } from '../vulns/instance';

// Monitor applet design §4.6 and §4.15 (WP 16.11): the data feeds and the vulnerability findings. A refresh is
// EGRESS_DENIED while its feed's setting is off, and nothing connects; end-of-life data is WP 16.12's.
export default defineHandlers({
  'monitor.feeds.status': (_params, { services }) => vulnsService(services).status(),
  'monitor.feeds.refresh': ({ feed }, { services, signal }) => vulnsService(services).refresh(feed, signal),
  'monitor.vulns.list': (params, { services }) => vulnsService(services).list(params),
  'monitor.vulns.get': ({ findingId }, { services }) => vulnsService(services).get(findingId),
  'monitor.vulns.ignore': (params, { services }) => vulnsService(services).ignore(params),
  'monitor.vulns.unignore': ({ findingId }, { services }) => vulnsService(services).unignore(findingId),
});
