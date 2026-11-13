<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { CommonButton, CommonDropdownMenuItem, CommonPageHeader, CommonStatusLine } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useShell } from '#app/shell/use-shell';
import { liveRelease, type ServerReleases } from '../composables/releases';
import { age, deployOff, shortSha } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// The environment's page header (deploy applet design §4.1; UI design pass, board OrbEnv): its name, what is live in
// a sentence (the live release's commit or branch, who deployed it and when), Deploy <branch> as the one main button,
// and a ··· menu for Roll back…, Run checks, the .env page (board OrbEnvFile) and Backups and heartbeats
// (OrbBackups). While they're off, a line under the status says why (UI clarity, pass 2).
const props = defineProps<{
  target: DeployTarget;
  releases: ServerReleases | null;
  subject?: string | null;
}>();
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
const live = computed(() => liveRelease(props.releases));
/** What is live, in words; null before the releases are read. */
const liveText = computed(() => {
  const release = live.value;
  if (props.releases === null) return null;
  if (!release) return t('deploy.toolbar.nothingLive');
  const when = age(release.activatedAt, Date.now());
  const what =
    props.subject ??
    ([release.branch, shortSha(release.sha)].filter((part) => part).join(' ') || release.releaseId);
  const params = { what, by: release.by ?? '', age: when ? t(`deploy.age.${when.unit}`, { n: when.n }) : '' };
  return release.by ? t('deploy.toolbar.liveBy', params) : t('deploy.toolbar.live', params);
});
const branch = computed(() => props.target.settings?.branch ?? null);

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
      <CommonStatusLine v-if="liveText" data-testid="deploy.toolbar.live" :title="live?.releaseId">{{
        liveText
      }}</CommonStatusLine>
      <p v-if="off" class="text-text-3 mt-1 text-xs" data-testid="deploy.toolbar.disabledReason">{{ off }}</p>
    </template>
    <template #actions>
      <CommonButton :disabled-reason="off" data-testid="deploy.toolbar.deploy" @click="run('deploy.deploy')">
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
