<script setup lang="ts">
import { CommonButton, CommonNotice } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { useServerPageStore } from '../stores/page';

// The Server's Audit tab (deploy Phase 4 plan §3.3; DEPLOY-40): the audit's one home is {applet.monitor}'s Security tab
// (monitor applet design §2.2, MON-30; D16, one home per action), which keeps checking the hardening, with its
// vulnerabilities, end of life and certificates, while the server is watched there. This tab is a link card into it.
// deploy.audit.* stays served for anything else that calls it.
const { t } = useI18n();
const ctx = useShell();
const page = useServerPageStore();
const openMonitor = (): void => {
  if (page.serverId !== null)
    void ctx.commands
      .execute('monitor.openServer', { payload: { serverId: page.serverId, tab: 'security' } })
      .catch(() => undefined);
};
</script>

<template>
  <section class="grid content-start gap-4 p-4" data-testid="deploy.server.audit">
    <CommonNotice tone="info" data-testid="deploy.audit.monitorLink">
      {{ t('deploy.audit.monitorLink') }}
      <template #action>
        <CommonButton
          variant="secondary"
          size="sm"
          data-testid="deploy.audit.openMonitor"
          @click="openMonitor"
          >{{ t('deploy.audit.openMonitor') }}</CommonButton
        >
      </template>
    </CommonNotice>
  </section>
</template>
