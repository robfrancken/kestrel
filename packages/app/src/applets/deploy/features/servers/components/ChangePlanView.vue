<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { TabOf } from '#app/shell/types';
import { rungLine } from '../composables/view';
import type { ChangePlanPayload } from '../feature';
import OperationList from './OperationList.vue';
import WarningList from './WarningList.vue';

// A change set planned through the core's server-changes seam for another applet (monitor applet design §4.9: applying
// updates, a reboot, restarts, the watcher), shown as Review changes shows {applet.deploy}'s own: its warnings, exactly
// what will run, the hosts the Server will reach, and the rung its approval walks. The applet that asked draws it
// through the shell's registry (tab type `deploy.changePlan`), so no feature imports another; it keeps its own buttons.
// Every test id starts with the payload's `prefix`. The operations are the Server's change, shown as text.
const props = defineProps<{ tab: TabOf<ChangePlanPayload> }>();
const { t } = useI18n();
const plan = computed(() => props.tab.payload);
const rung = computed(() => rungLine(t, plan.value.rung));
</script>

<template>
  <div class="grid content-start gap-3" :data-testid="plan.prefix">
    <WarningList
      :warnings="plan.warnings"
      :prefix="`${plan.prefix}.warning`"
      text="deploy.changes.warning"
      :data-testid="`${plan.prefix}.warnings`"
    />
    <p v-if="plan.operations.length === 0" class="text-text-2 text-sm">{{ t('deploy.changes.nothing') }}</p>
    <OperationList :operations="plan.operations" :prefix="`${plan.prefix}.operation`" />
    <p
      v-if="plan.serverReaches.length > 0"
      class="text-text-2 text-xs"
      :data-testid="`${plan.prefix}.reaches`"
    >
      {{ t('deploy.changes.reaches', { hosts: plan.serverReaches.join(' · ') }) }}
    </p>
    <p class="text-text-2 text-xs" :data-testid="`${plan.prefix}.rung`">{{ rung }}</p>
  </div>
</template>
