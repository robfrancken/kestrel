<script setup lang="ts">
import type { DeployCheck, DeployTarget } from '@suite/contracts';
import { Check, RotateCw, X } from '@lucide/vue';
import {
  CommonButton,
  CommonCard,
  CommonListCard,
  CommonListRow,
  CommonMoreFold,
  CommonProgressRing,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { useShell } from '#app/shell/use-shell';
import { tryCore } from '../composables/context';
import type { ServerReleases } from '../composables/releases';
import { liveDeployId } from '../composables/smoke-view';
import { age } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import SmokeChecks from './SmokeChecks.vue';

// Checks (deploy applet design §2.1 step 4, §4.1; UI design pass v2, board OrbChecks): read-only checks run on the
// server (deploy.inspect). A summary card says how many pass as a ring and in words, when they ran, with Check again;
// the ones that don't pass come first as red cards, each with the server's detail and its short fix (Clear stale deploy lock, with what it does, while the lock
// check reports a breakable lock; it walks the `write` rung with the lock's details as its preview); the ones that pass
// fold into one line. Then the smoke checks against the live release (deploy Phase 4 plan §3.1.2). A check's detail is
// the server's own text: shown as text, never logged.
const props = defineProps<{ target: DeployTarget; releases: ServerReleases | null }>();
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();
const ui = useDeployUiStore();
/** The last checks run here, kept by the UI store so the Overview's ring shows them too. */
const result = computed(() => ui.checkResults[props.target.environmentKey] ?? null);
const checks = computed((): DeployCheck[] | null => result.value?.checks ?? null);
const running = shallowRef(false);
/** Why Run checks is off: the checks are running. */
const runOff = computed(() => (running.value ? t('deploy.off.checks') : null));

const lock = computed(() => checks.value?.find((check) => check.id === 'lock')?.lock ?? null);
/** When the checks on screen ran. */
const checkedAt = computed(() => result.value?.at ?? null);
/** The ones that don't pass, failures first. */
const problems = computed(() =>
  (checks.value ?? [])
    .filter((check) => check.status !== 'ok')
    .sort((a, b) => (a.status === b.status ? 0 : a.status === 'fail' ? -1 : 1)),
);
const passing = computed(() => (checks.value ?? []).filter((check) => check.status === 'ok'));
/** "11 of 12 pass", or what the checks do before any ran. */
const summary = computed(() => {
  const all = checks.value;
  return all === null
    ? t('deploy.checks.none')
    : t('deploy.checks.summary', { pass: passing.value.length, total: all.length });
});
/** When they ran, and that they only read. */
const checked = computed(() => {
  const when = age(checkedAt.value, Date.now());
  if (when === null) return t('deploy.checks.readOnly');
  const at =
    when.unit === 'minutes' && when.n === 0
      ? t('deploy.checks.checkedNow')
      : t('deploy.checks.checked', { age: t(`deploy.age.${when.unit}`, { n: when.n }) });
  return `${at} ${t('deploy.checks.readOnly')}`;
});
/** The passing checks the card shows; the rest fold into "N more pass". */
const SHOWN = 4;

async function run(): Promise<void> {
  const projectId = store.projectId;
  if (projectId === null || running.value) return;
  running.value = true;
  const found = await tryCore('deploy.error.inspect', () =>
    ctx.core.deploy.inspect({ projectId, environmentKey: props.target.environmentKey }),
  );
  running.value = false;
  if (found) ui.setChecks(props.target.environmentKey, found);
}

async function breakLock(): Promise<void> {
  const projectId = store.projectId;
  const held = lock.value;
  if (projectId === null || held === null) return;
  const broken = await tryCore('deploy.error.breakLock', async () => {
    await ctx.core.deploy.lock.break({
      projectId,
      environmentKey: props.target.environmentKey,
      deployId: held.deployId,
    });
    return true;
  });
  if (broken) await run();
}

// deploy.runChecks (and the toolbar's Checks) asks for a run, before or after this tab shows.
watch(
  () => ui.checksAsked,
  (asked) => {
    if (asked !== props.target.environmentKey) return;
    ui.checksAsked = null;
    void run();
  },
  { immediate: true },
);
</script>

<template>
  <div class="grid gap-8">
    <section class="grid gap-4" data-testid="deploy.checks">
      <!-- Before any check ran, what they do is one plain muted line beside Run checks; once they ran, a card with the
           ring and "N of M pass" (UI polish 2026-12-24). -->
      <component
        :is="checks ? CommonCard : 'div'"
        class="flex flex-row items-center gap-4"
        :class="checks ? 'px-4 py-3.5' : ''"
      >
        <CommonProgressRing
          v-if="checks"
          :value="passing.length"
          :max="checks.length"
          :size="52"
          :tone="
            problems.some((check) => check.status === 'fail')
              ? 'danger'
              : problems.length > 0
                ? 'warning'
                : 'success'
          "
          :aria-label="t('deploy.overview.ring', { pass: passing.length, total: checks.length })"
        />
        <span class="grid min-w-0 flex-1 gap-0.5">
          <span
            :class="checks ? 'text-text font-semibold' : 'text-text-3 text-sm'"
            :data-testid="checks === null && !running ? 'deploy.checks.none' : 'deploy.checks.summary'"
            >{{ summary }}</span
          >
          <span v-if="checks" class="text-text-3 text-xs" data-testid="deploy.checks.checked">{{
            checked
          }}</span>
        </span>
        <CommonSpinner v-if="running" class="text-text-3 size-3.5" aria-hidden="true" />
        <CommonButton
          :variant="checks === null ? 'default' : 'outline'"
          :disabled-reason="runOff"
          data-testid="deploy.checks.run"
          @click="run"
        >
          <RotateCw v-if="checks" class="size-3.5" aria-hidden="true" />
          {{ t(checks === null ? 'deploy.checks.run' : 'deploy.checks.again') }}
        </CommonButton>
      </component>
      <p v-if="runOff" class="text-text-3 text-xs" data-testid="deploy.checks.run.disabledReason">
        {{ runOff }}
      </p>
      <template v-if="checks">
        <ul v-if="problems.length > 0" class="grid gap-3" :aria-label="t('deploy.checks.problems')">
          <li v-for="check in problems" :key="check.id" :data-testid="`deploy.checks.row.${check.id}`">
            <CommonCard
              class="flex-row items-start gap-3 px-4 py-3.5 ring-1"
              :class="
                check.status === 'fail' ? 'bg-danger-soft ring-danger/30' : 'bg-warning-soft ring-warning/30'
              "
            >
              <X
                class="mt-0.5 size-4 shrink-0"
                :class="check.status === 'fail' ? 'text-danger' : 'text-warning'"
                aria-hidden="true"
              />
              <span class="grid min-w-0 flex-1 gap-1">
                <span class="text-text font-semibold">
                  {{ t(`deploy.checks.id.${check.id}`) }}
                  <span class="sr-only">{{ t(`deploy.checks.status.${check.status}`) }}</span>
                </span>
                <span
                  class="text-text-2 font-mono text-xs break-words whitespace-pre-wrap"
                  v-text="check.detail"
                />
                <span
                  v-if="check.lock"
                  class="text-text-2 text-xs"
                  :data-testid="`deploy.checks.row.${check.id}.lock`"
                  >{{
                    t('deploy.checks.lockHeld', {
                      by: check.lock.by,
                      state: t(`deploy.lockState.${check.lock.state}`),
                      since: formatDateTime(check.lock.since),
                    })
                  }}</span
                >
                <span v-if="check.hint" class="text-text-2 text-xs" v-text="check.hint" />
                <span
                  v-if="check.id === 'lock' && lock?.breakable"
                  class="text-text-2 text-xs"
                  data-testid="deploy.checks.breakLockHint"
                  >{{ t('deploy.checks.breakLockHint') }}</span
                >
              </span>
              <CommonButton
                v-if="check.id === 'lock' && lock?.breakable"
                size="sm"
                data-testid="deploy.checks.breakLock"
                @click="breakLock"
              >
                {{ t('deploy.checks.breakLock') }}
              </CommonButton>
            </CommonCard>
          </li>
        </ul>
        <CommonListCard v-if="passing.length > 0" :title="t('deploy.checks.passing')" :count="passing.length">
          <ul>
            <li
              v-for="check in passing.slice(0, SHOWN)"
              :key="check.id"
              :data-testid="`deploy.checks.row.${check.id}`"
            >
              <CommonListRow :title="t(`deploy.checks.id.${check.id}`)">
                <template #lead>
                  <Check class="text-success size-4" aria-hidden="true" />
                </template>
                <template v-if="check.detail" #meta>
                  <span class="text-text-3 max-w-full truncate font-mono text-xs" translate="no">{{
                    check.detail
                  }}</span>
                </template>
              </CommonListRow>
            </li>
          </ul>
          <CommonMoreFold
            v-if="passing.length > SHOWN"
            class="px-3 pt-1"
            :label="t('deploy.checks.passFold', { n: passing.length - SHOWN }, passing.length - SHOWN)"
            data-testid="deploy.checks.passed"
          >
            <ul>
              <li
                v-for="check in passing.slice(SHOWN)"
                :key="check.id"
                :data-testid="`deploy.checks.row.${check.id}`"
              >
                <CommonListRow :title="t(`deploy.checks.id.${check.id}`)">
                  <template #lead>
                    <Check class="text-success size-4" aria-hidden="true" />
                  </template>
                  <template v-if="check.detail" #meta>
                    <span class="text-text-3 max-w-full truncate font-mono text-xs" translate="no">{{
                      check.detail
                    }}</span>
                  </template>
                </CommonListRow>
              </li>
            </ul>
          </CommonMoreFold>
        </CommonListCard>
      </template>
    </section>
    <SmokeChecks history :environment-key="target.environmentKey" :deploy-id="liveDeployId(releases)" />
  </div>
</template>
