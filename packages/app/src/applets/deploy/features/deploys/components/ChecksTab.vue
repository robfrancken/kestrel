<script setup lang="ts">
import type { DeployCheck, DeployTarget } from '@suite/contracts';
import { ListChecks, LockOpen } from '@lucide/vue';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { formatDateTime } from '#app/shared/dates';
import { useShell } from '#app/shell/use-shell';
import { tryCore } from '../composables/context';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// Checks (deploy applet design §2.1 step 4, §4.1): read-only checks run on the server (deploy.inspect), each with its
// status in words and colour, the server's detail and a short fix. Clear stale deploy lock shows, with what it does,
// while the lock check reports a breakable lock; it walks the `write` rung with the lock's details as its preview. A
// check's detail is the server's own text: shown as text, never logged.
const props = defineProps<{ target: DeployTarget }>();
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();
const ui = useDeployUiStore();
const checks = shallowRef<DeployCheck[] | null>(null);
const running = shallowRef(false);
/** Why Run checks is off: the checks are running. */
const runOff = computed(() => (running.value ? t('deploy.off.checks') : null));

const TONE = { ok: 'success', warn: 'warning', fail: 'danger' } as const;
const lock = computed(() => checks.value?.find((check) => check.id === 'lock')?.lock ?? null);

async function run(): Promise<void> {
  const projectId = store.projectId;
  if (projectId === null || running.value) return;
  running.value = true;
  const found = await tryCore('deploy.error.inspect', () =>
    ctx.core.deploy.inspect({ projectId, environmentKey: props.target.environmentKey }),
  );
  running.value = false;
  if (found) checks.value = found;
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
  <div class="grid gap-3 px-4 py-3" data-testid="deploy.checks">
    <div class="flex items-center gap-2">
      <CommonButton size="sm" :disabled-reason="runOff" data-testid="deploy.checks.run" @click="run">
        <ListChecks class="size-3.5" aria-hidden="true" />
        {{ t('deploy.checks.run') }}
      </CommonButton>
      <CommonSpinner v-if="running" class="text-text-3 size-3.5" aria-hidden="true" />
      <span v-if="runOff" class="text-text-3 text-xs" data-testid="deploy.checks.run.disabledReason">{{
        runOff
      }}</span>
      <CommonButton
        v-if="lock?.breakable"
        size="sm"
        variant="outline"
        class="ml-auto"
        data-testid="deploy.checks.breakLock"
        @click="breakLock"
      >
        <LockOpen class="size-3.5" aria-hidden="true" />
        {{ t('deploy.checks.breakLock') }}
      </CommonButton>
    </div>
    <p v-if="lock?.breakable" class="text-text-2 text-xs" data-testid="deploy.checks.breakLockHint">
      {{ t('deploy.checks.breakLockHint') }}
    </p>
    <p v-if="checks === null && !running" class="text-text-3 text-sm" data-testid="deploy.checks.none">
      {{ t('deploy.checks.none') }}
    </p>
    <ul v-else-if="checks" class="grid gap-0.5" :aria-label="t('deploy.tabs.checks')">
      <li
        v-for="check in checks"
        :key="check.id"
        class="grid grid-cols-[4rem_8rem_minmax(0,1fr)] items-start gap-3 px-3 py-1.5 text-xs"
        :data-testid="`deploy.checks.row.${check.id}`"
      >
        <StatusPill :tone="TONE[check.status]" :label="t(`deploy.checks.status.${check.status}`)" />
        <span class="text-text font-medium">{{ t(`deploy.checks.id.${check.id}`) }}</span>
        <span class="grid min-w-0 gap-0.5">
          <span class="text-text-2 font-mono break-words whitespace-pre-wrap" v-text="check.detail" />
          <span v-if="check.lock" class="text-text-2" :data-testid="`deploy.checks.row.${check.id}.lock`">{{
            t('deploy.checks.lockHeld', {
              by: check.lock.by,
              state: t(`deploy.lockState.${check.lock.state}`),
              since: formatDateTime(check.lock.since),
            })
          }}</span>
          <span v-if="check.hint" class="text-text-3" v-text="check.hint" />
        </span>
      </li>
    </ul>
  </div>
</template>
