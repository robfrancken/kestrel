<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { Rocket } from '@lucide/vue';
import { CommonButton, CommonDropdownMenuItem, CommonMetaLine, CommonPageHeader } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useShell } from '#app/shell/use-shell';
import { deployOff, SERVERS_NAMED, targetServerNames } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// The environment's page header (deploy applet design §4.1; UI design pass v2, board OrbEnv; calm-UI pass): its name
// over one quiet line, its kind when the name doesn't say it, its Server and its branch; Deploy <branch> as the one
// main button, and a ··· menu for Roll back…, Run checks, the .env page (board OrbEnvFile) and Backups and heartbeats
// (OrbBackups). What is live is the Overview's first card. While they're off, a line under it says why (UI clarity,
// pass 2), unless the page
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
/** The environment's kind in words, when its name doesn't already say it. */
const kind = computed(() => {
  const tag = environment.value?.tag;
  if (!tag) return null;
  const label = t(`shell.environment.${tag}`);
  return label.toLowerCase() === envName.value.toLowerCase() ? null : label;
});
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
    <template #status>
      <!-- Calm-UI pass: its facts in words. The environment's kind only when its name doesn't already say it ("Fleet ·
           Staging", not "Local · Local"; the hunt of 2026-11-19). -->
      <CommonMetaLine class="mt-0.5" data-testid="deploy.toolbar.chips">
        <span v-if="kind" data-testid="deploy.toolbar.kind">{{ kind }}</span>
        <span v-if="servers.length === 1" data-testid="deploy.toolbar.server">{{ servers[0] }}</span>
        <!-- Several Servers (deploy Phase 2): each by name, or counted past SERVERS_NAMED with the names in its title. -->
        <template v-else-if="servers.length <= SERVERS_NAMED">
          <span v-for="name in servers" :key="name" :data-testid="`deploy.toolbar.server.${name}`">{{
            name
          }}</span>
        </template>
        <span v-else :title="servers.join(', ')" data-testid="deploy.toolbar.servers">{{
          t('deploy.toolbar.servers', { count: servers.length })
        }}</span>
        <span v-if="branch" translate="no" data-testid="deploy.toolbar.branch">{{ branch }}</span>
      </CommonMetaLine>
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
