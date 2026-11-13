<script setup lang="ts">
import type { DeployCheck, DeployTarget } from '@suite/contracts';
import { CommonButton, CommonMoreFold, CommonSpinner } from '@suite/ui-kit';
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

// Checks (deploy applet design §2.1 step 4, §4.1; UI design pass, board OrbChecks): read-only checks run on the server
// (deploy.inspect). One line says how many pass and when they ran, with Check again; the ones that don't pass come
// first, each with the server's detail and its short fix (Clear stale deploy lock, with what it does, while the lock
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

const DOT = { ok: 'bg-success', warn: 'bg-warning', fail: 'bg-danger' } as const;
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
const summary = computed(() => {
  const all = checks.value;
  if (all === null) return t('deploy.checks.none');
  const when = age(checkedAt.value, Date.now());
  const counts = t('deploy.checks.summary', { pass: passing.value.length, total: all.length });
  if (when === null) return counts;
  const checked =
    when.unit === 'minutes' && when.n === 0
      ? t('deploy.checks.checkedNow')
      : t('deploy.checks.checked', { age: t(`deploy.age.${when.unit}`, { n: when.n }) });
  return `${counts} ${checked}`;
});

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
      <div class="flex flex-wrap items-center gap-3">
        <p
          class="text-text-2 flex-1"
          :data-testid="checks === null && !running ? 'deploy.checks.none' : 'deploy.checks.summary'"
        >
          {{ summary }}
        </p>
        <CommonSpinner v-if="running" class="text-text-3 size-3.5" aria-hidden="true" />
        <CommonButton
          size="sm"
          :variant="checks === null ? 'default' : 'secondary'"
          :disabled-reason="runOff"
          data-testid="deploy.checks.run"
          @click="run"
        >
          {{ t(checks === null ? 'deploy.checks.run' : 'deploy.checks.again') }}
        </CommonButton>
      </div>
      <p v-if="runOff" class="text-text-3 text-xs" data-testid="deploy.checks.run.disabledReason">
        {{ runOff }}
      </p>
      <template v-if="checks">
        <ul
          v-if="problems.length > 0"
          class="divide-line-faint grid divide-y"
          :aria-label="t('deploy.checks.problems')"
        >
          <li
            v-for="check in problems"
            :key="check.id"
            class="flex min-h-14 items-start gap-3 py-2.5"
            :data-testid="`deploy.checks.row.${check.id}`"
          >
            <span
              class="mt-2 size-[7px] shrink-0 rounded-full"
              :class="DOT[check.status]"
              aria-hidden="true"
            />
            <span class="grid min-w-0 flex-1 gap-0.5">
              <span class="text-text font-medium">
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
              <span v-if="check.hint" class="text-text-3 text-xs" v-text="check.hint" />
              <span
                v-if="check.id === 'lock' && lock?.breakable"
                class="text-text-3 text-xs"
                data-testid="deploy.checks.breakLockHint"
                >{{ t('deploy.checks.breakLockHint') }}</span
              >
            </span>
            <CommonButton
              v-if="check.id === 'lock' && lock?.breakable"
              size="sm"
              variant="secondary"
              data-testid="deploy.checks.breakLock"
              @click="breakLock"
            >
              {{ t('deploy.checks.breakLock') }}
            </CommonButton>
          </li>
        </ul>
        <CommonMoreFold
          v-if="passing.length > 0"
          :label="t('deploy.checks.passFold', { n: passing.length }, passing.length)"
          data-testid="deploy.checks.passed"
        >
          <ul class="grid gap-0.5" :aria-label="t('deploy.checks.passing')">
            <li
              v-for="check in passing"
              :key="check.id"
              class="flex items-baseline gap-3 py-1 text-sm"
              :data-testid="`deploy.checks.row.${check.id}`"
            >
              <span
                class="bg-success size-[7px] shrink-0 translate-y-[-1px] rounded-full"
                aria-hidden="true"
              />
              <span class="text-text">{{ t(`deploy.checks.id.${check.id}`) }}</span>
              <span class="text-text-3 min-w-0 truncate font-mono text-xs" v-text="check.detail" />
            </li>
          </ul>
        </CommonMoreFold>
        <p class="text-text-3 text-xs">{{ t('deploy.checks.readOnly') }}</p>
      </template>
    </section>
    <SmokeChecks history :environment-key="target.environmentKey" :deploy-id="liveDeployId(releases)" />
  </div>
</template>
