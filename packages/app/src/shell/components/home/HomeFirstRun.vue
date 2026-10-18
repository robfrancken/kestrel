<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { FolderPlus, Plus } from '@lucide/vue';
import { computed, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { ICONS } from '#app/shared/icons';
import { useShellInternal } from '#app/shell/use-shell';
import BrandMark from '../BrandMark.vue';

// Home on a first run, when every section has nothing to show (approved canvas, "first run"): the mark, a welcome, the
// three ways to start (connecting a database is the one primary button), each while its command can run, and the two
// shortcuts worth knowing.
const shell = useShellInternal();
const { t } = useI18n();

interface Path {
  key: 'connect' | 'import' | 'project';
  commandId: string;
  icon: Component;
}
const PATHS: Path[] = [
  { key: 'connect', commandId: 'connections.new', icon: Plus },
  { key: 'import', commandId: 'connections.importExternal', icon: ICONS.import },
  { key: 'project', commandId: 'projects.open', icon: FolderPlus },
];
const paths = computed(() => PATHS.filter((path) => shell.commands.enabled(path.commandId)));

function run(commandId: string): void {
  void shell.commands.execute(commandId).catch(() => undefined);
}
</script>

<template>
  <div class="flex min-w-0 flex-1 items-center justify-center p-11.5" data-testid="home.empty">
    <div class="flex w-full max-w-[860px] flex-col items-center gap-10">
      <div class="flex flex-col items-center gap-4 text-center">
        <span
          class="border-line-strong bg-surface-1 text-text flex size-[52px] items-center justify-center rounded-[calc(var(--suite-radius-panel)*1.5)] border"
        >
          <BrandMark :size="30" testid="home.empty.mark" />
        </span>
        <h2
          class="mt-1 text-[calc(var(--suite-ui-font-size)*22/13)] font-semibold tracking-[-0.02em]"
          data-testid="home.empty.title"
        >
          {{ t('shell.home.welcome.title') }}
        </h2>
        <p class="text-text-2 max-w-[460px] text-[calc(var(--suite-ui-font-size)*14/13)] leading-[1.55]">
          {{ t('shell.home.welcome.body') }}
        </p>
      </div>
      <ol
        v-if="paths.length > 0"
        role="list"
        class="grid w-full grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3.5"
      >
        <li
          v-for="(path, index) in paths"
          :key="path.key"
          class="bg-surface-1 flex flex-col gap-3 rounded-lg border p-5"
          :class="index === 0 ? 'border-line-strong' : 'border-line'"
          :data-testid="`home.empty.path.${path.key}`"
        >
          <span class="text-caption text-text-3 font-mono tabular-nums" aria-hidden="true">{{
            String(index + 1).padStart(2, '0')
          }}</span>
          <h3 class="text-[calc(var(--suite-ui-font-size)*14/13)] font-semibold">
            {{ t(`shell.home.welcome.${path.key}.title`) }}
          </h3>
          <p class="text-text-2 text-data flex-1 leading-normal">
            {{ t(`shell.home.welcome.${path.key}.body`) }}
          </p>
          <CommonButton
            :variant="path.key === 'connect' ? 'default' : 'outline'"
            class="mt-1 self-start"
            :data-testid="`home.empty.action.${path.key}`"
            @click="run(path.commandId)"
          >
            <component :is="path.icon" aria-hidden="true" />{{ t(`shell.home.welcome.${path.key}.action`) }}
          </CommonButton>
        </li>
      </ol>
      <div
        class="text-text-3 flex flex-wrap items-center justify-center gap-[22px] text-xs"
        data-testid="home.empty.hints"
      >
        <span class="inline-flex items-center gap-[7px]"
          ><ShortcutHint command-id="app.commandPalette" />{{ t('shell.home.welcome.palette') }}</span
        >
        <span class="inline-flex items-center gap-[7px]"
          ><ShortcutHint command-id="shell.home" />{{ t('shell.home.welcome.home') }}</span
        >
      </div>
    </div>
  </div>
</template>
