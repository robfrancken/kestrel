<script setup lang="ts">
import { DEPLOY_CI_PROVIDERS, type DeployCiProvider, type DeployTarget } from '@suite/contracts';
import { ClipboardCopy } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonListCard,
  CommonMoreFold,
  CommonNotice,
  CommonSwitch,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { useCi } from '../composables/ci';
import { serverName } from '../composables/env';
import { useTargetsStore } from '../stores/targets';
import CiPlaces from './CiPlaces.vue';
import CiPlanPanel from './CiPlanPanel.vue';
import CiResult from './CiResult.vue';

// The Push to deploy tab (deploy applet design §4.1; deploy Phase 4 plan §3.6, PR 11; DEPLOY-43; UI design pass, board
// OrbCI): push-to-deploy from the user's own CI. One switch, "Deploy when <branch> is pushed": on opens Set up's plan,
// off opens Revoke's; it says what CI deploys skip (Q12). Then the set-up as ticked steps: the deploy key on the
// Server (its fingerprint, Update when the recipe changed since, Rotate), the workflow file in the repository (written
// only on Write workflow file, which names its path), and the CI secret the key goes in. Each change opens a plan to
// read before anything changes, and the private key goes on the clipboard once, never shown. A Server behind a jump
// host can't take CI deploys, and push-to-deploy reaches one Server for now. A rotate asks first at every level, as
// the old key stops working at once and CI fails until its secret holds the new one (UI clarity audit 32). Update
// installs over the key the Server has, so it replaces that key too, and asks the same way (#533's review).
//
// 2.69.0 (brief 2026-11-14, B3): the CI is GitHub Actions or GitLab CI. GitLab's job goes in its own file, which the
// user's .gitlab-ci.yml includes: the tab shows that include line with Copy, and never touches .gitlab-ci.yml. The key
// goes on every Server of the environment and every jump host on their routes, listed with their states. A jump host
// saved by its ssh config name alone is one the CI can't take. Calm rows: states in words, no icon tiles.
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
const name = (serverId: string): string => serverName(props.target, serverId) ?? serverId;
/** Every Server the key goes on, by name: `web-1`, or `web-1, web-2`. */
const server = computed(() => {
  const ids = status.value?.servers.map((s) => s.serverId) ?? [];
  return ids.length > 0 ? ids.map(name).join(', ') : (serverName(props.target, status.value?.serverId) ?? '');
});
const unreachable = computed(() => (status.value?.problems.length ?? 0) > 0);
/** Install, Update and Rotate: none while a jump host can't be taken. Revoke only needs the Servers reached. */
const canChange = computed(() => !unreachable.value && ci.plan.value === null);
/** The places list shows when there is more than the one Server the key row names. */
const places = computed(
  () => (status.value?.servers.length ?? 0) > 1 || (status.value?.jumps.length ?? 0) > 0,
);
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
const on = computed(() => (status.value?.state ?? 'none') !== 'none');
/** The switch shows while it can do something: Set up when off, Revoke when on. */
const switchable = computed(() =>
  on.value ? !unreachable.value : canChange.value || ci.plan.value !== null,
);
/** Why the switch waits: an answer on its way, or a plan to apply or cancel first. Off, it still takes focus. */
const switchOff = computed(() => busyOff.value ?? (ci.plan.value !== null ? t('deploy.off.ciPlan') : null));
function onSwitch(next: boolean): void {
  if (switchOff.value !== null) return;
  if (next && !on.value) void ci.propose('install');
  else if (!next && on.value) void ci.propose('revoke');
}
const showFile = shallowRef(false);
/** The set-up steps done of three: the key on the Server and the workflow file; the CI secret is the user's to add. */
const stepsDone = computed(
  () => (status.value?.state === 'none' ? 0 : 1) + (workflow.value?.state === 'ours' ? 1 : 0),
);
const canWrite = computed(
  () => canChange.value && (workflow.value?.state === 'absent' || workflow.value?.state === 'stale'),
);
/** GitLab's job is included from the user's own .gitlab-ci.yml, by this line. */
const include = computed(() =>
  ci.provider.value === 'gitlab' && workflow.value ? `include:\n  - local: '${workflow.value.path}'\n` : null,
);
async function copyInclude(): Promise<void> {
  if (include.value === null) return;
  await ctx.platform.clipboard.writeText(include.value);
  ctx.toasts.show({ kind: 'success', title: t('deploy.ci.include.copied') });
}
function pickProvider(next: unknown): void {
  if ((DEPLOY_CI_PROVIDERS as readonly unknown[]).includes(next)) ci.choose(next as DeployCiProvider);
}
</script>

<template>
  <div class="grid gap-6" data-testid="deploy.ci">
    <CommonCard class="flex-row items-start gap-3 px-4 py-4" data-testid="deploy.ci.row">
      <div class="grid min-w-0 flex-1 gap-1.5">
        <label id="deploy-ci-switch-label" for="deploy-ci-switch" class="text-text font-semibold">{{
          t('deploy.ci.switch', { branch: target.settings?.branch ?? '' })
        }}</label>
        <div class="flex flex-wrap items-center gap-1.5">
          <CommonToggleGroup
            type="single"
            variant="outline"
            size="sm"
            :spacing="0"
            :model-value="ci.provider.value"
            :aria-label="t('deploy.ci.providerLabel')"
            data-testid="deploy.ci.provider"
            @update:model-value="pickProvider"
          >
            <CommonToggleGroupItem
              v-for="provider in DEPLOY_CI_PROVIDERS"
              :key="provider"
              :value="provider"
              :disabled="ci.busy.value"
              :data-testid="`deploy.ci.provider.${provider}`"
              >{{ t(`deploy.ci.providers.${provider}`) }}</CommonToggleGroupItem
            >
          </CommonToggleGroup>
          <CommonBadge tone="warning" :title="t('deploy.ci.gate')">{{
            t('deploy.ci.skipsGate')
          }}</CommonBadge>
        </div>
        <p id="deploy-ci-switch-help" class="text-text-2 text-xs">
          {{ t('deploy.ci.switchHelp', { server }) }}
        </p>
        <!-- The plan says it again, beside what it changes. -->
        <p v-if="!ci.plan.value" class="text-text-3 text-xs" data-testid="deploy.ci.gate">
          {{ t('deploy.ci.gate') }}
        </p>
        <CommonMoreFold :label="t('deploy.ci.details')" data-testid="deploy.ci.row.details">
          <p class="text-text-2 text-xs">
            {{ t('deploy.ci.intro', { server, branch: target.settings?.branch ?? '' }) }}
          </p>
        </CommonMoreFold>
      </div>
      <CommonSwitch
        v-if="status && switchable"
        id="deploy-ci-switch"
        :aria-describedby="switchOff ? 'deploy-ci-switch-help deploy-ci-switch-off' : 'deploy-ci-switch-help'"
        :aria-disabled="switchOff ? 'true' : undefined"
        :model-value="on"
        :data-testid="on ? 'deploy.ci.revoke' : 'deploy.ci.install'"
        @update:model-value="onSwitch"
      />
      <span v-if="switchOff" id="deploy-ci-switch-off" class="sr-only">{{ switchOff }}</span>
    </CommonCard>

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
      <p class="text-text-2 text-sm">
        <span class="sr-only">{{ t('deploy.ci.stateLabel') }}</span>
        <span data-testid="deploy.ci.state">{{ t(`deploy.ci.state.${status.state}`) }}</span>
      </p>
      <p v-if="unreachable" class="text-text-2 text-sm" data-testid="deploy.ci.problem">
        {{ t('deploy.ci.ciNeedsDirectSsh', { environment }) }}
      </p>
      <p v-if="status.state === 'stale'" class="text-text-2 text-sm" data-testid="deploy.ci.stale">
        {{ t('deploy.ci.staleBody') }}
      </p>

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
        :name="name"
        @apply="apply"
        @cancel="ci.cancel"
      />

      <CommonListCard
        v-if="status.state !== 'none'"
        :title="t('deploy.ci.setUp')"
        data-testid="deploy.ci.setup"
      >
        <template #action>
          <CommonBadge tone="info" :dot="false">{{
            t('deploy.ci.stepsDone', { n: stepsDone, total: 3 })
          }}</CommonBadge>
        </template>
        <ul class="grid gap-0.5 px-1">
          <li class="flex min-h-12 items-center gap-3 px-2 py-2" data-testid="deploy.ci.step.key">
            <span class="grid min-w-0 flex-1">
              <span class="text-text">{{ t('deploy.ci.keyStep', { server }) }}</span>
              <span class="text-text-3 truncate text-xs"
                >{{ t('deploy.ci.fingerprintLabel') }}
                <code class="font-mono" data-testid="deploy.ci.fingerprint">{{
                  status.fingerprint ?? t('deploy.ci.noFingerprint')
                }}</code
                ><template v-if="status.keyPlace">
                  {{
                    t('deploy.ci.keyPlaceAfter', { place: t(`deploy.ci.keyPlace.${status.keyPlace}`) })
                  }}</template
                ></span
              >
            </span>
            <CommonButton
              v-if="status.state === 'stale' && canChange"
              size="sm"
              variant="secondary"
              :disabled-reason="busyOff"
              data-testid="deploy.ci.update"
              @click="ci.propose('install')"
              >{{ t('deploy.ci.update') }}</CommonButton
            >
            <CommonButton
              v-if="canChange"
              size="sm"
              variant="ghost"
              :disabled-reason="busyOff"
              data-testid="deploy.ci.rotate"
              @click="ci.propose('rotate')"
              >{{ t('deploy.ci.rotate') }}</CommonButton
            >
          </li>
          <li v-if="places" class="px-2 pb-2">
            <CiPlaces :status="status" :name="name" />
          </li>
          <li v-if="workflow" class="grid gap-2 px-2 py-2" data-testid="deploy.ci.workflow">
            <div class="flex min-h-8 items-center gap-3">
              <span class="grid min-w-0 flex-1">
                <span class="text-text"
                  ><code class="font-mono text-xs" data-testid="deploy.ci.workflow.path">{{
                    workflow.path
                  }}</code>
                  {{ t('deploy.ci.workflowStep') }}</span
                >
                <span class="text-text-3 text-xs" data-testid="deploy.ci.workflow.state">{{
                  t(`deploy.ci.workflow.state.${workflow.state}`)
                }}</span>
              </span>
              <CommonButton
                v-if="workflowText !== null"
                size="sm"
                variant="secondary"
                :aria-expanded="showFile"
                data-testid="deploy.ci.workflow.show"
                @click="showFile = !showFile"
                >{{ t(showFile ? 'deploy.ci.hideFile' : 'deploy.ci.showFile') }}</CommonButton
              >
              <CommonButton
                v-if="canWrite"
                size="sm"
                variant="secondary"
                :disabled-reason="busyOff"
                data-testid="deploy.ci.workflow.write"
                @click="ci.writeWorkflow"
                >{{ t('deploy.ci.workflow.write') }}</CommonButton
              >
            </div>
            <p
              v-if="workflow.state === 'foreign'"
              class="text-text-2 text-xs"
              data-testid="deploy.ci.workflow.foreign"
            >
              {{ t('deploy.ci.workflow.foreign') }}
            </p>
            <p v-if="canWrite" class="text-text-3 text-xs">
              {{ t('deploy.ci.workflow.body', { path: workflow.path }) }}
            </p>
            <!-- Focusable, so the keyboard can scroll a long workflow. -->
            <pre
              v-if="workflowText !== null && showFile"
              tabindex="0"
              class="bg-surface-2 text-text max-h-64 overflow-auto rounded-md px-3 py-2 font-mono text-xs break-all whitespace-pre-wrap"
              data-testid="deploy.ci.workflow.text"
              >{{ workflowText }}</pre>
            <div v-if="include" class="grid gap-1.5" data-testid="deploy.ci.include">
              <div class="flex items-center gap-3">
                <span class="text-text-2 min-w-0 flex-1 text-xs">{{ t('deploy.ci.include.label') }}</span>
                <CommonButton
                  size="sm"
                  variant="secondary"
                  data-testid="deploy.ci.include.copy"
                  @click="copyInclude"
                >
                  <ClipboardCopy class="size-3.5" aria-hidden="true" />
                  {{ t('deploy.ci.include.copy') }}
                </CommonButton>
              </div>
              <pre
                class="bg-surface-2 text-text rounded-md px-3 py-2 font-mono text-xs whitespace-pre-wrap"
                data-testid="deploy.ci.include.text"
                >{{ include }}</pre>
            </div>
          </li>
          <li class="flex min-h-12 items-center gap-3 px-2 py-2" data-testid="deploy.ci.step.secret">
            <span class="text-text min-w-0 flex-1"
              >{{ t(`deploy.ci.secretStep.${ci.provider.value}`, { environment: target.environmentKey }) }}
              <code class="font-mono text-xs" data-testid="deploy.ci.variable">{{ variable }}</code></span
            >
          </li>
        </ul>
      </CommonListCard>
      <p
        v-if="busyOff"
        id="deploy-ci-busy"
        class="text-text-3 text-xs"
        data-testid="deploy.ci.disabledReason"
      >
        {{ busyOff }}
      </p>
      <p class="text-text-3 text-xs">{{ t('deploy.ci.copyOnce') }}</p>
    </template>
  </div>
</template>
