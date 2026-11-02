import type { HandlerContext } from '../server/handlers';
import { savedGrantsOf } from '../files';
import { programApprover } from '../programs/approve';
import { defineHandlers } from '../server/handlers';
import { kubeContexts, kubeNamespaces, kubeTargets } from '../tunnels/kube-config';
import { refusePickerProblems } from '../tunnels/validate';
import { cloudToolSearch, ensureCloudTool, type CloudToolLaunch } from '../tunnels/tools';

// connections.cloud.kube* (WP 5.19 §3.3): a kubeconfig's contexts, a context's namespaces and a namespace's pods and
// services, for the Kubernetes tunnel's pickers, through the user's own kubectl. The parameters are checked before
// anything runs, a kubeconfig must be a path the user chose (grant `key`) and reaches kubectl as its real path, and a
// configured kubectl runs only once approved on the calling window. A context whose user signs in with an `exec` plugin
// lists no namespaces until the user asks, beneath the shown command (the form, approval change 8).

const KUBECONFIG_HINT = 'Choose the kubeconfig file again with Browse.';

/** The approved kubectl, and the parameters' kubeconfig as the real path of a granted `key` file. */
async function prepare(
  params: { kubeconfig: string | null; context?: string | null; namespace?: string },
  { services, origin, signal }: HandlerContext,
): Promise<{ kubectl: CloudToolLaunch; kubeconfig: string | null }> {
  refusePickerProblems(params, process.platform);
  const kubeconfig =
    params.kubeconfig === null
      ? null
      : await savedGrantsOf(services).require('key', params.kubeconfig, KUBECONFIG_HINT);
  const search = cloudToolSearch(services.store.settings.get());
  const approve = programApprover({ windowId: origin.windowId, signal }, services);
  const kubectl = await ensureCloudTool('kubectl', { search, approve, phase: 'tunnel' });
  return { kubectl, kubeconfig };
}

export default defineHandlers({
  'connections.cloud.kubeContexts': async (params, ctx) => {
    const { kubectl, kubeconfig } = await prepare(params, ctx);
    return kubeContexts(kubectl, { kubeconfig }, { signal: ctx.signal });
  },
  'connections.cloud.kubeNamespaces': async (params, ctx) => {
    const { kubectl, kubeconfig } = await prepare(params, ctx);
    return kubeNamespaces(kubectl, { kubeconfig, context: params.context }, { signal: ctx.signal });
  },
  'connections.cloud.kubeTargets': async (params, ctx) => {
    const { kubectl, kubeconfig } = await prepare(params, ctx);
    return kubeTargets(
      kubectl,
      { kubeconfig, context: params.context, namespace: params.namespace },
      { signal: ctx.signal },
    );
  },
});
