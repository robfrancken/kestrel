import type {
  DeployCiAction,
  DeployCiPlan,
  DeployCiStatus,
  DeployReason,
  DeployTarget,
  SuiteError,
} from '@suite/contracts';
import { shallowRef, watch } from 'vue';

import { useShell } from '#app/shell/use-shell';
import { deploys, reasonOf, tryCore } from './context';
import { serverParams } from './env';

// The CI tab's state (deploy Phase 4 plan §3.6, PR 11; DEPLOY-43, Q11, Q12): the environment's push-to-deploy status, a
// plan the user reads before anything changes on the Server, its apply, and the workflow file. The private key never
// reaches the window: main puts it on the clipboard while the plan applies, and the result says only whether the
// clipboard took it. The workflow is written only on the press, for the hash the status showed. From #418's review: a
// Project or environment switch discards the open plan and reads the status again, and an answer for the one before is
// dropped, so Install key and copy it can only reach the Server on screen. The applied plan's workflow text stays, to
// show while its hash is the one the status names (review of #418): the status carries only the hash.

export type CiOutcome = 'copied' | 'notCopied' | 'revoked';

/** What an applied plan says: the key copied, not copied (nothing keeps it, so only a rotate gets one), or revoked. */
export function ciOutcome(action: DeployCiAction, result: { copied: boolean }): CiOutcome {
  if (action === 'revoke') return 'revoked';
  return result.copied ? 'copied' : 'notCopied';
}

/** The refusals the CI tab words itself, by reason, with the tab's own lines. */
const CI_REFUSALS: Partial<Record<DeployReason, string>> = {
  // The recipe doesn't build releases the Server fetches, which the shared wording (rollbacks of the script strategy)
  // doesn't say.
  noReleases: 'deploy.ci.noReleases',
  // The environment gained a Server since the tab read it: the line the tab shows, naming the environment.
  severalServers: 'deploy.ci.several',
};

/** The tab's own line for a refusal it words itself (`environment` is the environment's name); null for any other. */
export function ciRefusal(error: SuiteError, environment: string): string | null {
  const reason = reasonOf(error);
  const line = reason === null ? undefined : CI_REFUSALS[reason];
  return line === undefined ? null : deploys().i18n.t(line, { environment });
}

/**
 * A problem the tab shows as its notice, until the next press or switch (UI-14: it needs a decision, so it is the
 * page's notice, not a toast): a refusal it words itself (failed), or a workflow that changed since it was read.
 */
export interface CiNotice {
  tone: 'failed' | 'needsYou';
  text: string;
}

export function useCi(projectId: () => string | null, target: () => DeployTarget, environment: () => string) {
  const ctx = useShell();
  const status = shallowRef<DeployCiStatus | null>(null);
  /** The last status read failed: Retry reads it again. */
  const failed = shallowRef(false);
  const plan = shallowRef<DeployCiPlan | null>(null);
  /** The action of a plan the core refused as changed or expired (PREVIEW_REQUIRED): Plan again plans it anew. */
  const replan = shallowRef<DeployCiAction | null>(null);
  const outcome = shallowRef<{ kind: CiOutcome; fingerprint: string | null } | null>(null);
  /** The workflow the last applied plan held: its text and hash. */
  const applied = shallowRef<{ text: string; hash: string } | null>(null);
  const busy = shallowRef(false);
  const notice = shallowRef<CiNotice | null>(null);
  /** Counts Project and environment switches: an answer for an earlier one is dropped. */
  let shown = 0;
  /** Counts status reads: only the latest one's answer is kept. */
  let reads = 0;

  /** The environment on its one Server: push-to-deploy reaches one, the migrate one. */
  const where = () => serverParams(projectId() ?? '', target(), null);

  async function load(): Promise<void> {
    if (projectId() === null) return;
    const read = ++reads;
    const found = await tryCore('deploy.error.ciStatus', () => ctx.core.deploy.ci.status(where()));
    if (read !== reads) return;
    failed.value = found === undefined;
    if (found) status.value = found;
  }

  async function run<T>(
    title: string,
    call: () => Promise<T>,
    onError?: (error: SuiteError) => boolean,
  ): Promise<T | undefined> {
    if (busy.value) return undefined;
    busy.value = true;
    notice.value = null;
    try {
      return await tryCore(title, call, (error) => {
        if (onError?.(error) === true) return true;
        const line = ciRefusal(error, environment());
        if (line !== null) notice.value = { tone: 'failed', text: line };
        return line !== null;
      });
    } finally {
      busy.value = false;
    }
  }

  /** Lets go of a plan on the core: it applies once, or never. Failing to is harmless, as it expires. */
  const discard = (planId: string): void =>
    void ctx.core.deploy.ci.discard({ planId }).catch(() => undefined);

  /** Plans an install (also Update, which installs the current script with a new key), a rotate or a revoke. */
  async function propose(action: DeployCiAction): Promise<void> {
    const at = shown;
    const planned = await run('deploy.error.ciPlan', () => ctx.core.deploy.ci.plan({ ...where(), action }));
    if (!planned) return;
    // A plan for the Project or environment before a switch is never shown.
    if (at !== shown) return discard(planned.planId);
    outcome.value = null;
    replan.value = null;
    plan.value = planned;
  }

  /** Plans the action of the plan the core refused, anew. */
  async function planAgain(): Promise<void> {
    if (replan.value !== null) await propose(replan.value);
  }

  /**
   * Applies the plan shown, for its hash: the deploy rung asks, and main copies the key. A plan the core no longer
   * holds as shown (PREVIEW_REQUIRED: changed, expired or gone) is dropped for Plan again.
   */
  async function apply(): Promise<void> {
    const applying = plan.value;
    if (applying === null) return;
    const at = shown;
    const result = await run(
      'deploy.error.ciApply',
      () => ctx.core.deploy.ci.apply({ planId: applying.planId, hash: applying.hash }),
      (error) => {
        if (error.code !== 'PREVIEW_REQUIRED') return false;
        discard(applying.planId);
        if (at === shown) {
          plan.value = null;
          replan.value = applying.action;
          void load();
        }
        return true;
      },
    );
    if (!result || at !== shown) return;
    plan.value = null;
    applied.value = applying.workflow && { text: applying.workflow.text, hash: applying.workflow.hash };
    outcome.value = { kind: ciOutcome(applying.action, result), fingerprint: result.fingerprint };
    await load();
  }

  function cancel(): void {
    const open = plan.value;
    plan.value = null;
    if (open) discard(open.planId);
  }

  /**
   * Writes the workflow file the status described, by its hash; nothing is written before this. A workflow that changed
   * since (PREVIEW_REQUIRED) is read again, and the user presses again.
   */
  async function writeWorkflow(): Promise<void> {
    const hash = status.value?.workflow.hash;
    if (hash === undefined) return;
    const at = shown;
    const written = await run(
      'deploy.error.ciWorkflow',
      () => ctx.core.deploy.ci.writeWorkflow({ ...where(), hash }),
      (error) => {
        if (error.code !== 'PREVIEW_REQUIRED') return false;
        notice.value = { tone: 'needsYou', text: ctx.i18n.t('deploy.ci.workflow.changed') };
        void load();
        return true;
      },
    );
    if (!written || at !== shown) return;
    ctx.toasts.show({
      kind: 'success',
      title: ctx.i18n.t('deploy.ci.workflow.written', {
        path: written.path,
        branch: target().settings?.branch ?? '',
      }),
    });
    await load();
  }

  // Another Project or environment: what the tab showed was the one before's.
  watch([projectId, () => target().environmentKey], () => {
    shown++;
    cancel();
    notice.value = null;
    status.value = null;
    failed.value = false;
    replan.value = null;
    outcome.value = null;
    applied.value = null;
    void load();
  });

  return {
    status,
    failed,
    plan,
    replan,
    outcome,
    applied,
    busy,
    notice,
    load,
    propose,
    planAgain,
    apply,
    cancel,
    writeWorkflow,
  };
}
