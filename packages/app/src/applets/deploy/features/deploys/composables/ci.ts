import type {
  DeployCiAction,
  DeployCiPlan,
  DeployCiStatus,
  DeployTarget,
  SuiteError,
} from '@suite/contracts';
import { shallowRef } from 'vue';

import { useShell } from '#app/shell/use-shell';
import { deploys, reasonOf, tryCore } from './context';
import { serverParams } from './env';

// The CI tab's state (deploy Phase 4 plan §3.6, PR 11; DEPLOY-43, Q11, Q12): the environment's push-to-deploy status, a
// plan the user reads before anything changes on the Server, its apply, and the workflow file. The private key never
// reaches the window: main puts it on the clipboard while the plan applies, and the result says only whether the
// clipboard took it. The workflow is written only on the press, for the hash the status showed.

export type CiOutcome = 'copied' | 'notCopied' | 'revoked';

/** What an applied plan says: the key copied, not copied (nothing keeps it, so only a rotate gets one), or revoked. */
export function ciOutcome(action: DeployCiAction, result: { copied: boolean }): CiOutcome {
  if (action === 'revoke') return 'revoked';
  return result.copied ? 'copied' : 'notCopied';
}

/**
 * A refusal the CI tab words itself: `noReleases` here means the recipe doesn't build releases the Server fetches,
 * which the shared wording (rollbacks of the script strategy) doesn't say.
 */
function ciRefusal(title: string): (error: SuiteError) => boolean {
  return (error) => {
    if (reasonOf(error) !== 'noReleases') return false;
    const ctx = deploys();
    ctx.toasts.show({
      kind: 'error',
      title: ctx.i18n.t(title),
      description: ctx.i18n.t('deploy.ci.noReleases'),
    });
    return true;
  };
}

export function useCi(projectId: () => string | null, target: () => DeployTarget) {
  const ctx = useShell();
  const status = shallowRef<DeployCiStatus | null>(null);
  const plan = shallowRef<DeployCiPlan | null>(null);
  const outcome = shallowRef<{ kind: CiOutcome; fingerprint: string | null } | null>(null);
  const busy = shallowRef(false);

  /** The environment on its one Server: push-to-deploy reaches one, the migrate one. */
  const where = () => serverParams(projectId() ?? '', target(), null);

  async function load(): Promise<void> {
    if (projectId() === null) return;
    const found = await tryCore('deploy.error.ciStatus', () => ctx.core.deploy.ci.status(where()));
    if (found) status.value = found;
  }

  async function run<T>(title: string, call: () => Promise<T>): Promise<T | undefined> {
    if (busy.value) return undefined;
    busy.value = true;
    try {
      return await tryCore(title, call, ciRefusal(title));
    } finally {
      busy.value = false;
    }
  }

  /** Plans an install (also Update, which installs the current script with a new key), a rotate or a revoke. */
  async function propose(action: DeployCiAction): Promise<void> {
    const planned = await run('deploy.error.ciPlan', () => ctx.core.deploy.ci.plan({ ...where(), action }));
    if (!planned) return;
    outcome.value = null;
    plan.value = planned;
  }

  /** Applies the plan shown, for its hash: the deploy rung asks, and main copies the key. */
  async function apply(): Promise<void> {
    const shown = plan.value;
    if (shown === null) return;
    const result = await run('deploy.error.ciApply', () =>
      ctx.core.deploy.ci.apply({ planId: shown.planId, hash: shown.hash }),
    );
    if (!result) return;
    plan.value = null;
    outcome.value = { kind: ciOutcome(shown.action, result), fingerprint: result.fingerprint };
    await load();
  }

  function cancel(): void {
    const shown = plan.value;
    plan.value = null;
    if (shown)
      void tryCore('deploy.error.ciPlan', () => ctx.core.deploy.ci.discard({ planId: shown.planId }));
  }

  /** Writes the workflow file the status described, by its hash; nothing is written before this. */
  async function writeWorkflow(): Promise<void> {
    const hash = status.value?.workflow.hash;
    if (hash === undefined) return;
    const written = await run('deploy.error.ciWorkflow', () =>
      ctx.core.deploy.ci.writeWorkflow({ ...where(), hash }),
    );
    if (!written) return;
    ctx.toasts.show({
      kind: 'success',
      title: ctx.i18n.t('deploy.ci.workflow.written', {
        path: written.path,
        branch: target().settings?.branch ?? '',
      }),
    });
    await load();
  }

  return { status, plan, outcome, busy, load, propose, apply, cancel, writeWorkflow };
}
