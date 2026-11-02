import { defineHandlers } from '../server/handlers';
import { pendingCloudHandlers } from './connections.cloud-tools';

// connections.cloud.kube* (WP 5.19, 2.45.0): a kubeconfig's contexts, a context's namespaces and a namespace's pods
// and services, for the Kubernetes tunnel's pickers. WP 5.19 PR 4 lists them through `kubectl`; until then each
// answers UNSUPPORTED.

export default defineHandlers(
  pendingCloudHandlers([
    'connections.cloud.kubeContexts',
    'connections.cloud.kubeNamespaces',
    'connections.cloud.kubeTargets',
  ]),
);
