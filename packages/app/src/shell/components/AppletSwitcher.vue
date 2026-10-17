<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { Settings } from '@lucide/vue';
import { computed, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '../use-shell';
import BrandMark from './BrandMark.vue';

// The applet rail (spec 03 §4.1, design-language design §3 item 2): the mark at the top, which is the Home tile (home
// design H1), one tile per applet in switcher order, Settings at the bottom. It is always shown, even with one applet
// (maintainer, 2026-10-15). The current tile (Home while it shows, else the active applet) has the accent fill, its ring
// and the selection bar at the rail's edge; the others are flat. The mark is drawn monochrome (§7 item 11).
const shell = useShellInternal();
const { t } = useI18n();
const hasSettings = computed(() => shell.commands.exists('settings.open'));

interface Tile {
  testid: string;
  label: string;
  icon: Component;
  current: boolean;
  run(): void;
}

const tiles = computed((): Tile[] => [
  {
    testid: 'shell.rail.home',
    label: t('shell.home.title'),
    icon: BrandMark,
    current: shell.workspace.home,
    run: () => run('shell.home'),
  },
  ...shell.registry.applets.map((applet) => ({
    testid: `shell.switcher.${applet.id}`,
    label: t(applet.title),
    icon: applet.icon,
    current: !shell.workspace.home && shell.workspace.activeApplet === applet.id,
    run: () => run('app.switchApplet', { appletId: applet.id }),
  })),
]);

const TILE = 'relative size-[36px] rounded-sm p-0 [&_svg:not([class*=size-])]:size-[18px]';
const ACTIVE =
  'bg-accent-soft text-accent-strong shadow-[inset_0_0_0_1px_var(--accent-ring)] hover:bg-accent-soft hover:text-accent-strong dark:hover:bg-accent-soft';
const IDLE = 'text-text-2 hover:bg-surface-3 hover:text-text';

function run(commandId: string, args?: unknown): void {
  void shell.commands.execute(commandId, args).catch(() => undefined);
}
</script>

<template>
  <nav
    class="bg-frame flex w-[56px] shrink-0 flex-col items-center gap-[6px] pt-1 pb-3"
    :aria-label="t('shell.switcher.label')"
    data-testid="shell.switcher"
  >
    <CommonButton
      v-for="(tile, index) in tiles"
      :key="tile.testid"
      variant="ghost"
      :class="[TILE, tile.current ? ACTIVE : IDLE, index === 0 ? 'mb-1' : '']"
      :aria-label="tile.label"
      :aria-current="tile.current ? 'page' : undefined"
      :title="tile.label"
      :data-testid="tile.testid"
      @click="tile.run()"
    >
      <span
        v-if="tile.current"
        class="bg-selection-bar pointer-events-none absolute top-[9px] left-[-10px] h-[18px] w-[3px] rounded-[2px]"
        aria-hidden="true"
        data-testid="shell.rail.marker"
      />
      <component :is="tile.icon" />
    </CommonButton>
    <div class="flex-1" />
    <CommonButton
      v-if="hasSettings"
      variant="ghost"
      :class="[TILE, IDLE]"
      :aria-label="t('shell.switcher.settings')"
      :title="t('shell.switcher.settings')"
      data-testid="shell.switcher.settings"
      @click="run('settings.open')"
    >
      <Settings />
    </CommonButton>
  </nav>
</template>
