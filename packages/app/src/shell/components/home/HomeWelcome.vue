<script setup lang="ts">
import { CommonBadge, CommonCard, CommonChip, CommonIconTile, CommonSkeleton } from '@suite/ui-kit';
import { Laptop, UserRoundX } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { foundApps, useDetection } from '#app/shared/composables/detected-apps';
import { useShellInternal } from '#app/shell/use-shell';

// Home with no Project yet (UI design pass §3, board FirstRun v2): the five applets' tiles, the welcome and one line,
// then up to three start cards, each while its command can run: open a project folder (what it finds as chips), add a
// database (engines as chips), and bring in other apps' connections, only when the import feature found some (how
// many, and the apps as chips). Under them, two quiet promises: it stays on this computer, and needs no account. While
// the apps are still being checked, a quiet placeholder holds the third card's place, so the row doesn't reflow when the
// card arrives (the hunt of 2026-11-17).
const shell = useShellInternal();
const { t, locale } = useI18n();
const { apps, pending } = useDetection(shell.featureContext);

const found = computed(() => foundApps(apps.value, locale.value));

interface Choice {
  key: 'project' | 'connect' | 'import';
  /** What it finds or takes, as chips (data: engine and app names aren't translated). */
  chips: { text: string; data?: boolean }[];
  /** The import card's count, as an info badge. */
  badge?: string;
  run(): void;
}

/** The engines the Add a database card names; the chip after them says there are more. */
const ENGINES = ['PostgreSQL', 'MySQL', 'SQLite'];

function run(commandId: string, args?: unknown): void {
  void shell.commands.execute(commandId, args).catch(() => undefined);
}

/** The applets' tiles over the welcome, in sidebar order. */
const applets = computed(() => shell.registry.applets);

const choices = computed(() => {
  const all: (Choice & { shown: boolean })[] = [
    {
      key: 'project',
      chips: [
        { text: t('shell.home.welcome.project.finds.databases') },
        { text: t('shell.home.welcome.project.finds.site') },
        { text: t('shell.home.welcome.project.finds.servers') },
      ],
      shown: shell.commands.enabled('projects.open'),
      run: () => run('projects.open'),
    },
    {
      key: 'connect',
      chips: [
        ...ENGINES.map((text) => ({ text, data: true })),
        { text: t('shell.home.welcome.connect.more') },
      ],
      // The database applet's commands: they show whichever applet is behind Home, and bring theirs forward.
      shown: shell.commands.exists('connections.new'),
      run: () => run('connections.new'),
    },
    {
      key: 'import',
      badge: t(
        'shell.home.welcome.import.found',
        { count: found.value.count.toLocaleString() },
        found.value.count,
      ),
      chips: found.value.apps.map((text) => ({ text, data: true })),
      shown: found.value.sources.length > 0 && shell.commands.exists('connections.importExternal'),
      run: () => run('connections.importExternal', found.value.importArgs),
    },
  ];
  return all.filter((choice) => choice.shown);
});
/** The import card's place, held while the check runs. */
const holdImport = computed(() => pending.value && shell.commands.exists('connections.importExternal'));
</script>

<template>
  <div class="flex min-w-0 flex-1 justify-center px-8 pt-[88px] pb-12" data-testid="home.empty">
    <div class="flex w-full max-w-[980px] flex-col gap-5">
      <div class="flex flex-col items-center text-center">
        <div class="flex gap-2.5" aria-hidden="true">
          <CommonIconTile v-for="applet in applets" :key="applet.id" :size="44">
            <component :is="applet.icon" />
          </CommonIconTile>
        </div>
        <h1
          class="text-text mt-5 mb-0 text-[calc(var(--suite-ui-font-size)*30/14)] leading-tight font-semibold tracking-[-0.02em]"
          data-testid="home.empty.title"
        >
          {{ t('shell.home.welcome.title') }}
        </h1>
        <p class="text-text-2 mt-2 mb-0 text-[calc(var(--suite-ui-font-size)*15/14)]">
          {{ t('shell.home.welcome.body') }}
        </p>
      </div>
      <ul
        v-if="choices.length > 0 || holdImport"
        role="list"
        class="m-0 mt-5 flex list-none flex-wrap gap-4 p-0"
      >
        <li v-for="choice in choices" :key="choice.key" class="flex min-w-[220px] flex-1">
          <CommonCard
            class="relative flex-1 gap-0 p-[22px] focus-within:ring-3 focus-within:ring-ring/50 hover:shadow-[0_0_0_1px_var(--input),0_1px_3px_var(--line-faint)]"
          >
            <h2 class="m-0 text-[calc(var(--suite-ui-font-size)*16/14)] font-semibold">
              <button
                type="button"
                class="text-left outline-none after:absolute after:inset-0 after:rounded-[14px] after:content-['']"
                :data-testid="`home.empty.action.${choice.key}`"
                @click="choice.run()"
              >
                {{ t(`shell.home.welcome.${choice.key}.title`) }}
              </button>
            </h2>
            <div class="mt-2.5 flex flex-wrap gap-1.5">
              <CommonBadge v-if="choice.badge" tone="info">{{ choice.badge }}</CommonBadge>
              <CommonChip
                v-for="chip in choice.chips"
                :key="chip.text"
                :translate="chip.data ? 'no' : undefined"
                >{{ chip.text }}</CommonChip
              >
            </div>
          </CommonCard>
        </li>
        <li
          v-if="holdImport"
          class="flex min-w-[220px] flex-1"
          aria-hidden="true"
          data-testid="home.empty.placeholder"
        >
          <CommonCard class="flex-1 gap-0 p-[22px]">
            <!-- A title's line (the title's own size, so its height matches), then a row of chips. -->
            <div class="flex h-[1lh] items-center text-[calc(var(--suite-ui-font-size)*16/14)]">
              <CommonSkeleton class="h-[1em] w-44" />
            </div>
            <div class="mt-2.5 flex gap-1.5">
              <CommonSkeleton v-for="chip in 3" :key="chip" class="h-[22px] w-16" />
            </div>
          </CommonCard>
        </li>
      </ul>
      <p
        class="text-text-2 mt-4 mb-0 flex flex-wrap justify-center gap-x-[18px] gap-y-1 text-xs"
        data-testid="home.empty.local"
      >
        <span class="inline-flex items-center gap-1.5"
          ><Laptop class="size-3.5" aria-hidden="true" />{{ t('shell.home.welcome.local') }}</span
        >
        <span class="inline-flex items-center gap-1.5"
          ><UserRoundX class="size-3.5" aria-hidden="true" />{{ t('shell.home.welcome.noAccount') }}</span
        >
      </p>
    </div>
  </div>
</template>
