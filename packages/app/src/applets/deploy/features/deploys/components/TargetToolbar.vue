<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { ListChecks, Rocket, RotateCcw } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useShell } from '#app/shell/use-shell';
import { liveRelease, type ServerReleases } from '../composables/releases';
import { age, deployOff, shortSha } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// The target's toolbar (deploy applet design §4.1): the environment pill, Server · path, the live release (short SHA,
// branch, age) and the effective deploy rung (the design puts it in the status bar, which the shell shows only for the
// database workspace); Deploy is the one primary button, Rollback… and Checks are outlined. While they're off, a line
// beside them says why (UI clarity, pass 2).
const props = defineProps<{ target: DeployTarget; releases: ServerReleases | null }>();
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();
const ui = useDeployUiStore();

const environment = computed(() => store.environment(props.target.environmentKey));
const off = computed(() => {
  const key = deployOff(props.target);
  return key === null
    ? null
    : t(key, {
        environment: environment.value?.name ?? props.target.environmentKey,
        project: store.project?.name ?? '',
      });
});
const deployable = computed(() => off.value === null);
const live = computed(() => liveRelease(props.releases));
const liveAge = computed(() => age(live.value?.activatedAt ?? null, Date.now()));

/** Runs a command on this environment, as a hand-off envelope (deploy.deploy is a catalogue hand-off). */
const run = (id: string): void =>
  void ctx.commands
    .execute(id, { environmentKey: props.target.environmentKey, payload: {} })
    .catch(() => undefined);
</script>

<template>
  <header
    class="border-line flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-4 py-3"
    data-testid="deploy.toolbar"
  >
    <EnvironmentBadge v-if="environment" :environment="environment.tag" :label="environment.name" />
    <span class="text-text-2 min-w-0 truncate font-mono text-xs" data-testid="deploy.toolbar.where">
      {{
        target.server && target.settings
          ? t('deploy.sidebar.where', { server: target.server.name, path: target.settings.path })
          : (target.server?.name ?? t('deploy.sidebar.noServer'))
      }}
    </span>
    <span
      v-if="live"
      class="bg-surface-3 text-text-2 rounded-full px-2 py-px font-mono text-[11px]"
      :title="live.releaseId"
      data-testid="deploy.toolbar.live"
    >
      {{
        t('deploy.toolbar.live', {
          ref: live.branch ?? '',
          sha: shortSha(live.sha),
          age: liveAge ? t(`deploy.age.${liveAge.unit}`, { n: liveAge.n }) : '',
        })
      }}
    </span>
    <span class="text-text-2 text-xs" data-testid="deploy.toolbar.rung">{{
      t('deploy.toolbar.rung', { rung: t(`deploy.rung.${target.rung.rung}`) })
    }}</span>
    <div class="ml-auto flex shrink-0 items-center gap-1.5">
      <span v-if="off" class="text-text-3 text-xs" data-testid="deploy.toolbar.disabledReason">{{
        off
      }}</span>
      <CommonButton
        size="sm"
        variant="outline"
        :disabled="!deployable"
        data-testid="deploy.toolbar.rollback"
        @click="ui.select(target.environmentKey, 'releases')"
      >
        <RotateCcw class="size-3.5" aria-hidden="true" />
        {{ t('deploy.toolbar.rollback') }}
      </CommonButton>
      <CommonButton
        size="sm"
        variant="outline"
        :disabled="!deployable"
        data-testid="deploy.toolbar.checks"
        @click="run('deploy.runChecks')"
      >
        <ListChecks class="size-3.5" aria-hidden="true" />
        {{ t('deploy.toolbar.checks') }}
      </CommonButton>
      <CommonButton
        size="sm"
        :disabled="!deployable"
        data-testid="deploy.toolbar.deploy"
        @click="run('deploy.deploy')"
      >
        <Rocket class="size-3.5" aria-hidden="true" />
        {{ t('deploy.toolbar.deploy') }}
      </CommonButton>
      <ShortcutHint command-id="deploy.deploy" />
    </div>
  </header>
</template>
