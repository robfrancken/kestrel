<script setup lang="ts">
import { CommonButton, CommonIconTile } from '@suite/ui-kit';
import { ChevronRight, Database, FolderOpen } from '@lucide/vue';
import { computed, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import { foundApps, useDetectedApps } from '#app/shared/composables/detected-apps';
import { ICONS } from '#app/shared/icons';
import { useShellInternal } from '#app/shell/use-shell';

// Home with no Project yet (UI design pass §3, board FirstRun): a title, one line, and up to three large choices, each
// while its command can run: open a project folder (the main one), add a database, and bring in other apps'
// connections, only when the import feature found some, naming the apps. One quiet line says everything stays here.
const shell = useShellInternal();
const { t, locale } = useI18n();
const apps = useDetectedApps(shell.featureContext);

const found = computed(() => foundApps(apps.value, locale.value));

interface Choice {
  key: 'project' | 'connect' | 'import';
  icon: Component;
  body: string;
  run(): void;
}

function run(commandId: string, args?: unknown): void {
  void shell.commands.execute(commandId, args).catch(() => undefined);
}

const choices = computed(() => {
  const all: (Choice & { shown: boolean })[] = [
    {
      key: 'project',
      icon: FolderOpen,
      body: t('shell.home.welcome.project.body'),
      shown: shell.commands.enabled('projects.open'),
      run: () => run('projects.open'),
    },
    {
      key: 'connect',
      icon: Database,
      body: t('shell.home.welcome.connect.body'),
      // The database applet's commands: they show whichever applet is behind Home, and bring theirs forward.
      shown: shell.commands.exists('connections.new'),
      run: () => run('connections.new'),
    },
    {
      key: 'import',
      icon: ICONS.import,
      body: t(
        'shell.home.welcome.import.body',
        { count: found.value.count.toLocaleString(), apps: found.value.names },
        found.value.count,
      ),
      shown: found.value.sources.length > 0 && shell.commands.exists('connections.importExternal'),
      run: () => run('connections.importExternal', found.value.importArgs),
    },
  ];
  return all.filter((choice) => choice.shown);
});
</script>

<template>
  <div class="flex min-w-0 flex-1 items-center justify-center px-6 py-9 sm:px-12" data-testid="home.empty">
    <div class="flex w-full max-w-[520px] flex-col gap-8">
      <div class="flex flex-col gap-2.5">
        <h1
          class="text-text m-0 text-[calc(var(--suite-ui-font-size)*28/14)] leading-tight font-semibold tracking-[-0.02em]"
          data-testid="home.empty.title"
        >
          {{ t('shell.home.welcome.title') }}
        </h1>
        <p class="text-text-2 m-0 text-[calc(var(--suite-ui-font-size)*15/14)]">
          {{ t('shell.home.welcome.body') }}
        </p>
      </div>
      <ul v-if="choices.length > 0" role="list" class="flex flex-col gap-2.5">
        <li v-for="(choice, index) in choices" :key="choice.key">
          <CommonButton
            :variant="index === 0 ? 'default' : 'secondary'"
            class="h-auto min-h-[72px] w-full justify-start gap-4 rounded-xl px-[18px] py-3.5 text-left font-normal whitespace-normal [&_svg:not([class*=size-])]:size-5"
            :data-testid="`home.empty.action.${choice.key}`"
            @click="choice.run()"
          >
            <component :is="choice.icon" v-if="index === 0" aria-hidden="true" />
            <CommonIconTile v-else :size="40"><component :is="choice.icon" aria-hidden="true" /></CommonIconTile>
            <span class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="text-[calc(var(--suite-ui-font-size)*15/14)] font-medium">{{
                t(`shell.home.welcome.${choice.key}.title`)
              }}</span>
              <span class="text-xs" :class="index === 0 ? 'opacity-75' : 'text-text-3'">{{
                choice.body
              }}</span>
            </span>
            <ChevronRight class="text-text-3 size-4 shrink-0" aria-hidden="true" />
          </CommonButton>
        </li>
      </ul>
      <p class="text-text-3 m-0 text-xs" data-testid="home.empty.local">
        {{ t('shell.home.welcome.local') }}
      </p>
    </div>
  </div>
</template>
