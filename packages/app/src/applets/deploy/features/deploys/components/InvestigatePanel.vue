<script setup lang="ts">
import type { DeployEnvChangedSince, DeployRun } from '@suite/contracts';
import { Database, KeyRound, SquareTerminal } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { deploys, tryCore } from '../composables/context';
import { available, openDatabaseHandoff, runHandoff, scratchpadHandoff } from '../composables/handoffs';

// A failed run's Investigate row (deploy Phase 2 plan §3.8, workflow 9): Open database and New scratchpad on the run's
// environment, each shown only while its applet's command exists, and the .env keys changed since the release that was
// live before the run. That compare runs on the Server, so only when asked; it answers key names, never a value.
const props = defineProps<{ run: DeployRun }>();
const { t } = useI18n();
const ctx = useShell();

const exists = (id: string): boolean => ctx.commands.exists(id);
const database = computed(() => available(openDatabaseHandoff(props.run), exists));
const scratchpad = computed(() => available(scratchpadHandoff(props.run), exists));

const changed = shallowRef<DeployEnvChangedSince | null>(null);
const busy = shallowRef(false);
/** Why the comparison is off: one on its way. */
const busyOff = computed(() => (busy.value ? t('deploy.off.investigate') : null));
// Another run on screen: its own answer, once asked.
watch(
  () => props.run.deployId,
  () => {
    changed.value = null;
  },
);

async function compareEnv(): Promise<void> {
  const { deployId } = props.run;
  busy.value = true;
  const found = await tryCore('deploy.error.changedSince', () =>
    deploys().core.deploy.env.changedSince({ deployId }),
  );
  busy.value = false;
  if (found !== undefined && deployId === props.run.deployId) changed.value = found;
}

const lists = computed(() => {
  const found = changed.value;
  if (found === null) return [];
  return (['added', 'removed', 'changed'] as const)
    .filter((kind) => found[kind].length > 0)
    .map((kind) => ({ kind, text: t(`deploy.run.investigate.${kind}`, { names: found[kind].join(', ') }) }));
});
</script>

<template>
  <section
    class="border-line grid gap-1.5 rounded-[var(--suite-radius-card)] border px-3 py-2 text-sm"
    aria-labelledby="deploy-investigate-title"
    data-testid="deploy.run.investigate"
  >
    <div class="flex flex-wrap items-center gap-1.5">
      <h3 id="deploy-investigate-title" class="text-text mr-1 text-xs font-semibold">
        {{ t('deploy.run.investigate.title') }}
      </h3>
      <CommonButton
        v-if="database"
        size="xs"
        variant="outline"
        data-testid="deploy.run.investigate.database"
        @click="runHandoff(database)"
      >
        <Database aria-hidden="true" />
        {{ t('deploy.run.investigate.database') }}
      </CommonButton>
      <CommonButton
        v-if="scratchpad"
        size="xs"
        variant="outline"
        data-testid="deploy.run.investigate.scratchpad"
        @click="runHandoff(scratchpad)"
      >
        <SquareTerminal aria-hidden="true" />
        {{ t('deploy.run.investigate.scratchpad') }}
      </CommonButton>
      <CommonButton
        size="xs"
        variant="outline"
        :disabled-reason="busyOff"
        data-testid="deploy.run.investigate.envKeys"
        @click="compareEnv"
      >
        <KeyRound aria-hidden="true" />
        {{ t('deploy.run.investigate.envKeys') }}
      </CommonButton>
    </div>
    <p v-if="busyOff" class="text-text-3 text-xs" data-testid="deploy.run.investigate.envKeys.disabledReason">
      {{ busyOff }}
    </p>
    <div
      v-if="changed"
      class="text-text-2 grid gap-0.5 text-xs"
      role="status"
      data-testid="deploy.run.investigate.envKeys.result"
    >
      <p v-if="changed.baseline === null">{{ t('deploy.run.investigate.noBaseline') }}</p>
      <p v-else-if="lists.length === 0">
        {{ t('deploy.run.investigate.unchanged', { release: changed.baseline.releaseId }) }}
      </p>
      <template v-else>
        <p>{{ t('deploy.run.investigate.since', { release: changed.baseline.releaseId }) }}</p>
        <p v-for="list in lists" :key="list.kind" class="font-mono">{{ list.text }}</p>
      </template>
    </div>
  </section>
</template>
