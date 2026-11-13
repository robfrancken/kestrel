<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { FileCode } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonNotice } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { useCi } from '../composables/ci';
import { serverName } from '../composables/env';
import { useTargetsStore } from '../stores/targets';
import CiPlanPanel from './CiPlanPanel.vue';
import CiResult from './CiResult.vue';

// The CI tab (deploy applet design §4.1; deploy Phase 4 plan §3.6, PR 11; DEPLOY-43): push-to-deploy from the user's own
// CI. It says what CI deploys skip (Q12), then the environment's state: Set up, or the installed key's fingerprint and
// the CI secret it goes in with Rotate and Revoke, or Update when the recipe changed since. Each opens a plan to read
// before anything changes. The workflow file is written only on Write workflow file, which names its path. A Server
// behind a jump host can't take CI deploys, and push-to-deploy reaches one Server for now. A rotate asks first at every
// level, as the old key stops working at once and CI fails until its secret holds the new one (UI clarity audit 32).
// Update installs over the key the Server has, so it replaces that key too, and asks the same way (#533's review).
const props = defineProps<{ target: DeployTarget }>();
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();
const environment = computed(
  () => store.environment(props.target.environmentKey)?.name ?? props.target.environmentKey,
);
const ci = useCi(
  () => store.projectId,
  () => props.target,
  () => environment.value,
);
void ci.load();
/** Why the CI buttons wait: an answer on its way. */
const busyOff = computed(() => (ci.busy.value ? t('deploy.off.ci') : null));
const status = computed(() => ci.status.value);
const server = computed(() => serverName(props.target, status.value?.serverId) ?? '');
const unreachable = computed(() => (status.value?.problems.length ?? 0) > 0);
const several = computed(() => props.target.servers.length > 1);
/** Install, Update and Rotate: none behind a jump host or with several Servers. Revoke only needs the Server reached. */
const canChange = computed(() => !unreachable.value && !several.value && ci.plan.value === null);
const variable = computed(() => status.value?.ciVariable ?? '');
const workflow = computed(() => status.value?.workflow ?? null);
/** The text the workflow's hash covers, when the tab holds it: the applied plan's, while the hashes match. */
const workflowText = computed(() =>
  ci.applied.value !== null && ci.applied.value.hash === workflow.value?.hash ? ci.applied.value.text : null,
);

/** The plan replaces the Server's key: a rotate, or an install (Update) over the key it has. */
const replaces = computed(() => {
  const action = ci.plan.value?.action;
  return (
    action === 'rotate' ||
    (action === 'install' && (status.value?.state !== 'none' || (status.value?.fingerprint ?? null) !== null))
  );
});
/** Set from the press to the end of the apply, so a double click can't queue a second confirm. */
let applying = false;

/** Applies the plan shown; a replacement first asks, naming the Server and the CI secret to update. */
async function apply(): Promise<void> {
  if (applying || ci.busy.value) return;
  applying = true;
  try {
    if (
      replaces.value &&
      !(await ctx.dialogs.confirm({
        title: server.value
          ? t('deploy.ci.rotateConfirm.title', { server: server.value })
          : t('deploy.ci.rotateConfirm.titleAny'),
        message: t('deploy.ci.rotateConfirm.message', { variable: variable.value }),
        confirmLabel: server.value
          ? t('deploy.ci.rotateConfirm.confirm', { server: server.value })
          : t('deploy.ci.rotateConfirm.confirmAny'),
        destructive: true,
      }))
    )
      return;
    await ci.apply();
  } finally {
    applying = false;
  }
}
const canWrite = computed(
  () => canChange.value && (workflow.value?.state === 'absent' || workflow.value?.state === 'stale'),
);
</script>

<template>
  <div class="grid max-w-3xl gap-5 px-4 py-3" data-testid="deploy.ci">
    <section class="grid gap-1.5">
      <h3 class="text-text text-sm font-semibold">{{ t('deploy.ci.title') }}</h3>
      <p class="text-text-2 text-xs">
        {{ t('deploy.ci.intro', { server, branch: target.settings?.branch ?? '' }) }}
      </p>
      <!-- The plan says it again, beside what it changes. -->
      <p v-if="!ci.plan.value" class="text-text-2 text-xs" data-testid="deploy.ci.gate">
        {{ t('deploy.ci.gate') }}
      </p>
    </section>

    <CommonNotice v-if="ci.notice.value" :tone="ci.notice.value.tone" data-testid="deploy.ci.notice">
      {{ ci.notice.value.text }}
    </CommonNotice>

    <section v-if="ci.failed.value" class="grid gap-2" data-testid="deploy.ci.loadFailed">
      <p class="text-text-2 text-xs">{{ t('deploy.ci.loadFailed') }}</p>
      <CommonButton
        size="sm"
        variant="outline"
        class="justify-self-start"
        data-testid="deploy.ci.retry"
        @click="ci.load"
        >{{ t('deploy.ci.retry') }}</CommonButton
      >
    </section>

    <template v-if="status">
      <section class="grid gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-text-2 text-xs">{{ t('deploy.ci.stateLabel') }}</span>
          <CommonBadge :variant="status.state === 'installed' ? 'secondary' : 'outline'">
            <span data-testid="deploy.ci.state">{{ t(`deploy.ci.state.${status.state}`) }}</span>
          </CommonBadge>
        </div>
        <p v-if="unreachable" class="text-text-2 text-xs" data-testid="deploy.ci.problem">
          {{ t('deploy.ci.ciNeedsDirectSsh', { server }) }}
        </p>
        <p v-else-if="several" class="text-text-2 text-xs" data-testid="deploy.ci.several">
          {{ t('deploy.ci.several', { environment }) }}
        </p>
        <p v-if="status.state === 'stale'" class="text-text-2 text-xs" data-testid="deploy.ci.stale">
          {{ t('deploy.ci.staleBody') }}
        </p>
        <dl v-if="status.state !== 'none'" class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt class="text-text-2">{{ t('deploy.ci.fingerprintLabel') }}</dt>
          <dd>
            <code class="text-text font-mono break-all" data-testid="deploy.ci.fingerprint">{{
              status.fingerprint ?? t('deploy.ci.noFingerprint')
            }}</code>
          </dd>
          <dt class="text-text-2">{{ t('deploy.ci.variableLabel') }}</dt>
          <dd>
            <code class="text-text font-mono" data-testid="deploy.ci.variable">{{ variable }}</code>
          </dd>
          <dt v-if="status.keyPlace" class="text-text-2">{{ t('deploy.ci.keyPlaceLabel') }}</dt>
          <dd v-if="status.keyPlace" class="text-text">{{ t(`deploy.ci.keyPlace.${status.keyPlace}`) }}</dd>
        </dl>
        <div class="flex flex-wrap items-center gap-2">
          <CommonButton
            v-if="status.state === 'none' && canChange"
            size="sm"
            :disabled-reason="busyOff"
            data-testid="deploy.ci.install"
            @click="ci.propose('install')"
            >{{ t('deploy.ci.install') }}</CommonButton
          >
          <CommonButton
            v-if="status.state === 'stale' && canChange"
            size="sm"
            :disabled-reason="busyOff"
            data-testid="deploy.ci.update"
            @click="ci.propose('install')"
            >{{ t('deploy.ci.update') }}</CommonButton
          >
          <CommonButton
            v-if="status.state !== 'none' && canChange"
            size="sm"
            variant="outline"
            :disabled-reason="busyOff"
            data-testid="deploy.ci.rotate"
            @click="ci.propose('rotate')"
            >{{ t('deploy.ci.rotate') }}</CommonButton
          >
          <CommonButton
            v-if="status.state !== 'none' && !unreachable && ci.plan.value === null"
            size="sm"
            variant="outline"
            :disabled-reason="busyOff"
            data-testid="deploy.ci.revoke"
            @click="ci.propose('revoke')"
            >{{ t('deploy.ci.revoke') }}</CommonButton
          >
        </div>
        <p v-if="busyOff" class="text-text-3 text-xs" data-testid="deploy.ci.disabledReason">
          {{ busyOff }}
        </p>
      </section>

      <CiResult
        v-if="ci.outcome.value"
        :outcome="ci.outcome.value.kind"
        :fingerprint="ci.outcome.value.fingerprint"
        :variable="variable"
        @rotate="ci.propose('rotate')"
      />
      <section v-if="ci.replan.value" class="grid gap-2" data-testid="deploy.ci.planChanged">
        <p class="text-text-2 text-xs">{{ t('deploy.ci.planChanged') }}</p>
        <CommonButton
          size="sm"
          class="justify-self-start"
          :disabled-reason="busyOff"
          data-testid="deploy.ci.planAgain"
          @click="ci.planAgain"
          >{{ t('deploy.ci.planAgain') }}</CommonButton
        >
      </section>
      <CiPlanPanel
        v-if="ci.plan.value"
        :plan="ci.plan.value"
        :variable="variable"
        :environment="environment"
        :server="server"
        :busy="ci.busy.value"
        :replaces="replaces"
        @apply="apply"
        @cancel="ci.cancel"
      />

      <section v-if="workflow && status.state !== 'none'" class="grid gap-2" data-testid="deploy.ci.workflow">
        <h4 class="text-text text-xs font-semibold">{{ t('deploy.ci.workflow.title') }}</h4>
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <FileCode class="text-text-3 size-3.5" aria-hidden="true" />
          <code class="text-text font-mono" data-testid="deploy.ci.workflow.path">{{ workflow.path }}</code>
          <span class="text-text-2" data-testid="deploy.ci.workflow.state">{{
            t(`deploy.ci.workflow.state.${workflow.state}`)
          }}</span>
        </div>
        <p
          v-if="workflow.state === 'foreign'"
          class="text-text-2 text-xs"
          data-testid="deploy.ci.workflow.foreign"
        >
          {{ t('deploy.ci.workflow.foreign') }}
        </p>
        <!-- Focusable, so the keyboard can scroll a long workflow. -->
        <pre
          v-if="workflowText !== null"
          tabindex="0"
          class="bg-surface-2 text-text max-h-64 overflow-auto rounded-md px-3 py-2 font-mono text-xs break-all whitespace-pre-wrap"
          data-testid="deploy.ci.workflow.text"
          >{{ workflowText }}</pre>
        <template v-if="canWrite">
          <p class="text-text-2 text-xs">{{ t('deploy.ci.workflow.body', { path: workflow.path }) }}</p>
          <CommonButton
            size="sm"
            variant="outline"
            class="justify-self-start"
            :disabled-reason="busyOff"
            data-testid="deploy.ci.workflow.write"
            @click="ci.writeWorkflow"
            >{{ t('deploy.ci.workflow.write') }}</CommonButton
          >
        </template>
      </section>
    </template>
  </div>
</template>
