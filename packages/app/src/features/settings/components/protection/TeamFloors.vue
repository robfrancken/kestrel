<script setup lang="ts">
import { RISK_CLASSES, type EffectiveSafetyPolicy, type SafetyLadder } from '@suite/contracts';
import {
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useCore } from '#app/shell/use-shell';

// The active Project's team floors (suite principles §4.3), read-only: each environment's effective rung per class,
// and whether it came from the default, from you or from the team's project file (safety.effectivePolicy).
const props = defineProps<{ projectId: string; ladder: SafetyLadder }>();
const core = useCore();
const { t } = useI18n();

interface Row {
  key: string;
  name: string;
  policy: EffectiveSafetyPolicy;
}

const projectName = shallowRef<string | null>(null);
const rows = shallowRef<Row[] | null>(null);
const failed = shallowRef(false);
let generation = 0;

async function load(): Promise<void> {
  const mine = ++generation;
  try {
    const project = await core.projects.get({ projectId: props.projectId });
    const policies = await Promise.all(
      project.environments.map(async (environment) => ({
        key: environment.key,
        name: environment.name,
        policy: await core.safety.effectivePolicy({
          projectId: props.projectId,
          environmentKey: environment.key,
        }),
      })),
    );
    if (mine !== generation) return;
    projectName.value = project.name;
    rows.value = policies;
    failed.value = false;
  } catch {
    if (mine === generation) failed.value = true;
  }
}

const reload = (): void => void load();
let off: (() => void) | null = null;
onMounted(() => {
  reload();
  off = core.on('projects.changed', ({ projectId }) => {
    if (projectId === props.projectId) reload();
  });
});
onBeforeUnmount(() => off?.());
watch(() => [props.projectId, JSON.stringify(props.ladder)], reload);
</script>

<template>
  <section class="flex flex-col gap-2" data-testid="settings.protection.team">
    <h4 class="text-text text-sm font-medium">
      {{ t('settings.protection.team.title', { project: projectName ?? '…' }) }}
    </h4>
    <p class="text-text-2 text-xs">{{ t('settings.protection.team.explain') }}</p>
    <p
      v-if="failed"
      class="bg-danger-soft text-danger rounded-md p-2 text-xs"
      data-testid="settings.protection.team.failed"
    >
      {{ t('settings.protection.team.failed') }}
    </p>
    <CommonTable v-else-if="rows">
      <CommonTableHeader>
        <CommonTableRow>
          <CommonTableHead>{{ t('settings.protection.environment') }}</CommonTableHead>
          <CommonTableHead v-for="riskClass in RISK_CLASSES" :key="riskClass">{{
            t(`settings.protection.class.${riskClass}`)
          }}</CommonTableHead>
        </CommonTableRow>
      </CommonTableHeader>
      <CommonTableBody>
        <CommonTableRow v-for="row in rows" :key="row.key">
          <CommonTableCell class="font-medium">{{ row.name }}</CommonTableCell>
          <CommonTableCell
            v-for="riskClass in RISK_CLASSES"
            :key="riskClass"
            :data-source="row.policy.sources[riskClass]"
            :data-testid="`settings.protection.team.${row.key}.${riskClass}`"
          >
            <span
              :class="row.policy.sources[riskClass] === 'team' ? 'text-text font-medium' : 'text-text-2'"
              >{{
                t('settings.protection.team.cell', {
                  rung: t(`settings.protection.rung.${row.policy.rungs[riskClass]}`),
                  source: t(`settings.protection.team.source.${row.policy.sources[riskClass]}`),
                })
              }}</span
            >
          </CommonTableCell>
        </CommonTableRow>
      </CommonTableBody>
    </CommonTable>
  </section>
</template>
