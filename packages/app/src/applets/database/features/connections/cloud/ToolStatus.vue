<script setup lang="ts">
import type { CloudTool, CloudToolStatus } from '@suite/contracts';
import { CommonBadge, CommonButton } from '@suite/ui-kit';
import { TriangleAlert } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { STATUS_ICONS } from '#app/shared/icons';
import { useShell } from '#app/shell/use-shell';
import { useCloudFormStore } from './store';

// Each cloud tool the chosen tunnel and sign-in run (WP 5.19 plan §3.10), from `connections.cloud.tools`: found (its
// path and version), missing (how to install it, and its path setting), not approved (a configured path the user
// didn't let run), or outdated (Q13: a Session Manager plugin older than 1.2.536.0 gets the session's token on its
// command line). The status stays on screen while the form is open, so an outdated plugin's warning never goes away
// with a state change, as the opening dialog's does.
const props = defineProps<{ tools: CloudTool[] }>();
const cloud = useCloudFormStore();
const ctx = useShell();
const { t } = useI18n();

/** Where each tool's maker says how to install or update it. Fixed: never from the core or a connection. */
const INSTALL: Record<CloudTool, string> = {
  aws: 'https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html',
  sessionManagerPlugin:
    'https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html',
  kubectl: 'https://kubernetes.io/docs/tasks/tools/',
  az: 'https://learn.microsoft.com/cli/azure/install-azure-cli',
  cloudSqlProxy: 'https://cloud.google.com/sql/docs/postgres/connect-auth-proxy#install',
};
/** The oldest Session Manager plugin that reads the session from its environment rather than its arguments. */
const PLUGIN_ENV_VERSION = '1.2.536.0';

const rows = computed(() =>
  props.tools.map((tool) => ({ tool, status: cloud.tools?.find((s) => s.tool === tool) ?? null })),
);

function describe(tool: CloudTool, status: CloudToolStatus): string {
  const name = t(`connections.cloud.tools.names.${tool}`);
  const path = status.path ?? '';
  switch (status.problem) {
    case 'missing':
      return status.configured && path !== ''
        ? t('connections.cloud.tools.missingConfigured', { name, path })
        : t('connections.cloud.tools.missing', { name });
    case 'notApproved':
      return t('connections.cloud.tools.notApproved', { name, path });
    case 'outdated':
      return t('connections.cloud.tools.outdated', {
        name,
        path,
        version: status.version ?? '',
        minimum: PLUGIN_ENV_VERSION,
      });
    default:
      return status.version === null
        ? t('connections.cloud.tools.foundNoVersion', { name, path })
        : t('connections.cloud.tools.found', { name, path, version: status.version });
  }
}

const install = (tool: CloudTool): void =>
  void ctx.platform.openExternal(INSTALL[tool]).catch(() => undefined);
const openSettings = (): void =>
  void ctx.commands.execute('settings.open', { section: 'cloudTools' }).catch(() => undefined);
</script>

<template>
  <section v-if="tools.length > 0" class="grid gap-2 text-sm" data-testid="connections.cloud.tools">
    <div class="flex items-center gap-2">
      <h3 class="flex-1 text-sm font-medium">{{ t('connections.cloud.tools.title') }}</h3>
      <CommonButton
        type="button"
        variant="ghost"
        size="sm"
        :disabled="cloud.checkingTools"
        data-testid="connections.cloud.tools.recheck"
        @click="cloud.checkTools(ctx.core)"
        >{{
          cloud.checkingTools ? t('connections.cloud.tools.rechecking') : t('connections.cloud.tools.recheck')
        }}</CommonButton
      >
    </div>
    <p v-if="cloud.toolsError" class="text-destructive text-xs" data-testid="connections.cloud.tools.error">
      {{ t('connections.cloud.tools.failed', { message: cloud.toolsError.message }) }}
    </p>
    <ul class="grid gap-1.5">
      <li
        v-for="row in rows"
        :key="row.tool"
        class="grid grid-cols-[auto_1fr] items-start gap-2"
        :data-problem="row.status ? (row.status.problem ?? 'found') : 'checking'"
        :data-testid="`connections.cloud.tools.${row.tool}`"
      >
        <component
          :is="STATUS_ICONS.running"
          v-if="row.status === null"
          class="text-muted-foreground mt-0.5 size-4 animate-spin"
        />
        <CommonBadge
          v-else-if="row.status.problem === null"
          tone="success"
          class="col-span-2 justify-self-start"
          >{{ describe(row.tool, row.status) }}</CommonBadge
        >
        <TriangleAlert
          v-else-if="row.status.problem === 'outdated'"
          class="mt-0.5 size-4 text-[var(--env-staging)]"
        />
        <component :is="STATUS_ICONS.error" v-else class="text-destructive mt-0.5 size-4" />
        <div v-if="row.status === null || row.status.problem !== null" class="grid gap-1">
          <span v-if="row.status === null" class="text-muted-foreground">{{
            t('connections.cloud.tools.checking', { name: t(`connections.cloud.tools.names.${row.tool}`) })
          }}</span>
          <span v-else class="break-all">{{ describe(row.tool, row.status) }}</span>
          <div v-if="row.status && row.status.problem !== null" class="flex flex-wrap gap-x-3">
            <CommonButton
              v-if="row.status.problem !== 'notApproved'"
              type="button"
              variant="link"
              class="h-auto p-0 text-xs"
              :data-testid="`connections.cloud.tools.${row.tool}.install`"
              @click="install(row.tool)"
              >{{
                row.status.problem === 'outdated'
                  ? t('connections.cloud.tools.update')
                  : t('connections.cloud.tools.install')
              }}</CommonButton
            >
            <CommonButton
              v-if="row.status.problem !== 'outdated'"
              type="button"
              variant="link"
              class="h-auto p-0 text-xs"
              :data-testid="`connections.cloud.tools.${row.tool}.settings`"
              @click="openSettings"
              >{{ t('connections.cloud.tools.settings') }}</CommonButton
            >
          </div>
        </div>
      </li>
    </ul>
  </section>
</template>
