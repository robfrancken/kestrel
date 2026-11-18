<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { Rocket } from '@lucide/vue';
import {
  CommonButton,
  CommonChip,
  CommonDropdownMenuItem,
  CommonIconTile,
  CommonPageHeader,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useShell } from '#app/shell/use-shell';
import { deployOff, SERVERS_NAMED, targetServerNames } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// The environment's page header (deploy applet design §4.1; UI design pass v2, board OrbEnv): the deploy tile, its name,
// its environment badge and its Server and branch as chips, Deploy <branch> as the one main button, and a ··· menu for
// Roll back…, Run checks, the .env page (board OrbEnvFile) and Backups and heartbeats (OrbBackups). What is live is the
// Overview's first card. While they're off, a line under the chips says why (UI clarity, pass 2), unless the page
// already says it with its fix (`explained`, the hunt of 2026-11-18): one problem, said once. Deploy keeps its reason.
const props = defineProps<{ target: DeployTarget; explained?: boolean }>();
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();
const ui = useDeployUiStore();

const environment = computed(() => store.environment(props.target.environmentKey));
const envName = computed(() => environment.value?.name ?? props.target.environmentKey);
const off = computed(() => {
  const key = deployOff(props.target);
  return key === null ? null : t(key, { environment: envName.value, project: store.project?.name ?? '' });
});
const branch = computed(() => props.target.settings?.branch ?? null);
const servers = computed(() => targetServerNames(props.target));
/** The Backups and heartbeats page of the environment's Server (board OrbBackups). */
function openBackups(): void {
  const server = props.target.server;
  if (server === null) return;
  ui.openServer(server.id, {
    section: 'backups',
    from: { environmentKey: props.target.environmentKey, name: envName.value },
  });
}

/** Runs a command on this environment, as a hand-off envelope (deploy.deploy is a catalogue hand-off). */
const run = (id: string): void =>
  void ctx.commands
    .execute(id, { environmentKey: props.target.environmentKey, payload: {} })
    .catch(() => undefined);
</script>

<template>
  <CommonPageHeader
    :title="envName"
    :menu-label="t('deploy.toolbar.menu', { environment: envName })"
    data-testid="deploy.toolbar"
  >
    <template #lead>
      <CommonIconTile :size="44"><Rocket aria-hidden="true" /></CommonIconTile>
    </template>
    <template #status>
      <div class="mt-0.5 flex flex-wrap items-center gap-1.5" data-testid="deploy.toolbar.chips">
        <!-- The environment's kind ("Staging"), not its name again under the title (the hunt of 2026-11-19). -->
        <EnvironmentBadge v-if="environment" :environment="environment.tag" />
        <CommonChip v-if="servers.length === 1" data-testid="deploy.toolbar.server">{{
          servers[0]
        }}</CommonChip>
        <!-- Several Servers (deploy Phase 2): each by name, or counted past SERVERS_NAMED with the names in its title. -->
        <template v-else-if="servers.length <= SERVERS_NAMED">
          <CommonChip v-for="name in servers" :key="name" :data-testid="`deploy.toolbar.server.${name}`">{{
            name
          }}</CommonChip>
        </template>
        <CommonChip v-else :title="servers.join(', ')" data-testid="deploy.toolbar.servers">{{
          t('deploy.toolbar.servers', { count: servers.length })
        }}</CommonChip>
        <CommonChip v-if="branch" mono data-testid="deploy.toolbar.branch">{{ branch }}</CommonChip>
      </div>
      <p
        v-if="off && !explained"
        class="text-text-3 mt-1 text-xs"
        data-testid="deploy.toolbar.disabledReason"
      >
        {{ off }}
      </p>
    </template>
    <template #actions>
      <CommonButton :disabled-reason="off" data-testid="deploy.toolbar.deploy" @click="run('deploy.deploy')">
        <Rocket class="size-3.5" aria-hidden="true" />
        {{ branch ? t('deploy.toolbar.deployBranch', { branch }) : t('deploy.toolbar.deploy') }}
        <ShortcutHint command-id="deploy.deploy" />
      </CommonButton>
    </template>
    <template #menu>
      <CommonDropdownMenuItem
        :disabled="off !== null"
        :title="off ?? undefined"
        data-testid="deploy.toolbar.rollback"
        @select="ui.select(target.environmentKey, 'releases')"
        >{{ t('deploy.toolbar.rollback') }}</CommonDropdownMenuItem
      >
      <CommonDropdownMenuItem
        :disabled="off !== null"
        :title="off ?? undefined"
        data-testid="deploy.toolbar.checks"
        @select="run('deploy.runChecks')"
        >{{ t('deploy.toolbar.checks') }}</CommonDropdownMenuItem
      >
      <CommonDropdownMenuItem
        data-testid="deploy.toolbar.envFile"
        @select="ui.select(target.environmentKey, 'environment')"
        >{{ t('deploy.toolbar.envFile') }}</CommonDropdownMenuItem
      >
      <CommonDropdownMenuItem
        v-if="target.server"
        data-testid="deploy.toolbar.backups"
        @select="openBackups"
        >{{ t('deploy.toolbar.backups') }}</CommonDropdownMenuItem
      >
    </template>
  </CommonPageHeader>
</template>
