<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { CommonButton, CommonNotice } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { useServerChoice } from '../composables/server-choice';
import LogsDeploys from './LogsDeploys.vue';
import ServerPicker from './ServerPicker.vue';

// The Logs tab (deploy applet design §4.1, deploy Phase 4 plan §3.2; UI design pass, board OrbLogs): this computer's
// deploys of the environment, step by step (LogsDeploys.vue). The app's, PHP-FPM's, the workers' and nginx's logs have
// one home, {applet.monitor}'s Logs tab (monitor applet design §2.2, MON-30; D16, one home per action), with every other
// source on the Server, search and errors grouped: a link card leads there, with a picker when the environment has
// several Servers. deploy.logs.* stays served for anything else that calls it.
const props = defineProps<{ target: DeployTarget }>();
const { t } = useI18n();
const ctx = useShell();
const serverId = useServerChoice(() => props.target);

const openMonitor = (): void => {
  if (serverId.value)
    void ctx.commands
      .execute('monitor.openServer', { payload: { serverId: serverId.value, tab: 'logs' } })
      .catch(() => undefined);
};
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3" data-testid="deploy.logs">
    <CommonNotice v-if="serverId" tone="info" data-testid="deploy.logs.monitorLink">
      {{ t('deploy.logs.monitorLink') }}
      <template #action>
        <span class="flex items-center gap-2">
          <ServerPicker v-model="serverId" :servers="target.servers" tab="logs" />
          <CommonButton
            variant="secondary"
            size="sm"
            data-testid="deploy.logs.openMonitor"
            @click="openMonitor"
            >{{ t('deploy.logs.openMonitor') }}</CommonButton
          >
        </span>
      </template>
    </CommonNotice>
    <LogsDeploys :target="target" />
  </div>
</template>
