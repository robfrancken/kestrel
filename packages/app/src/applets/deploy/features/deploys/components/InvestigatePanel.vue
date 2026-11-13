<script setup lang="ts">
import type { DeployEnvChangedSince, DeployRun } from '@suite/contracts';
import { Database, KeyRound, SquareTerminal } from '@lucide/vue';
import { CommonButton, CommonIconTile, CommonListCard, CommonListRow } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { deploys, tryCore } from '../composables/context';
import { available, openDatabaseHandoff, runHandoff, scratchpadHandoff } from '../composables/handoffs';

// A failed run's Investigate card (deploy Phase 2 plan §3.8, workflow 9; UI design pass v2, board OrbDeployFail), a row
// each: Open database and New scratchpad on the run's environment, each shown only while its applet's command exists,
// and the .env keys changed since the release that was live before the run. That compare runs on the Server, so only when asked; it answers key names, never a value.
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
  <CommonListCard :title="t('deploy.run.investigate.title')" data-testid="deploy.run.investigate">
    <CommonListRow v-if="database" :title="t('deploy.run.investigate.databaseRow')">
      <template #lead>
        <CommonIconTile :size="32" applet="database"><Database aria-hidden="true" /></CommonIconTile>
      </template>
      <template #trailing>
        <CommonButton
          size="sm"
          variant="ghost"
          data-testid="deploy.run.investigate.database"
          @click="runHandoff(database)"
          >{{ t('deploy.run.investigate.database') }}</CommonButton
        >
      </template>
    </CommonListRow>
    <CommonListRow v-if="scratchpad" :title="t('deploy.run.investigate.scratchpadRow')">
      <template #lead>
        <CommonIconTile :size="32" applet="code"><SquareTerminal aria-hidden="true" /></CommonIconTile>
      </template>
      <template #trailing>
        <CommonButton
          size="sm"
          variant="ghost"
          data-testid="deploy.run.investigate.scratchpad"
          @click="runHandoff(scratchpad)"
          >{{ t('deploy.run.investigate.scratchpad') }}</CommonButton
        >
      </template>
    </CommonListRow>
    <CommonListRow :title="t('deploy.run.investigate.envKeysRow')">
      <template #lead>
        <CommonIconTile :size="32" tone="neutral"><KeyRound aria-hidden="true" /></CommonIconTile>
      </template>
      <template v-if="changed" #meta>
        <span
          class="text-text-2 grid gap-0.5 text-xs"
          role="status"
          data-testid="deploy.run.investigate.envKeys.result"
        >
          <span v-if="changed.baseline === null">{{ t('deploy.run.investigate.noBaseline') }}</span>
          <span v-else-if="lists.length === 0">
            {{ t('deploy.run.investigate.unchanged', { release: changed.baseline.releaseId }) }}
          </span>
          <template v-else>
            <span>{{ t('deploy.run.investigate.since', { release: changed.baseline.releaseId }) }}</span>
            <span v-for="list in lists" :key="list.kind" class="font-mono">{{ list.text }}</span>
          </template>
        </span>
      </template>
      <template #trailing>
        <CommonButton
          size="sm"
          variant="ghost"
          :disabled-reason="busyOff"
          data-testid="deploy.run.investigate.envKeys"
          @click="compareEnv"
          >{{ t('deploy.run.investigate.envKeys') }}</CommonButton
        >
      </template>
    </CommonListRow>
    <p
      v-if="busyOff"
      class="text-text-3 px-3 text-xs"
      data-testid="deploy.run.investigate.envKeys.disabledReason"
    >
      {{ busyOff }}
    </p>
  </CommonListCard>
</template>
