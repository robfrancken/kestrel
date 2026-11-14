import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

// Server observability (2.64.0; WP 16.22): each site the server's nginx serves, with its check's last answer, its p95
// and its state. The checks run with the cycle, on the server; this reads what they stored.
export default defineHandlers({
  'monitor.sites.list': (params, { services }) => monitorService(services).sites(params),
});
