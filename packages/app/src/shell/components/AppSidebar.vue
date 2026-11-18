<script setup lang="ts">
import { CommonTooltipProvider } from '@suite/ui-kit';
import { Search, Settings } from '@lucide/vue';
import { useMediaQuery } from '@vueuse/core';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { appletLabel } from '../applet-label';
import { useShellInternal } from '../use-shell';
import BrandMark from './BrandMark.vue';
import LazyFeatureComponent from './LazyFeatureComponent.vue';
import SidebarLink from './SidebarLink.vue';

// The app's sidebar (UI design pass §1.1, UI-1; it replaces the icon rail): features' items at the top (the Project
// and environment switchers), then Home and one line per applet in switcher order, each with its rail icon and only what
// it does, in plain words (brand.json's descriptor: "Databases"; the applet's name shows in the title bar and its own
// header); Search (the command palette), features' bottom items (Notifications, UI-10) and Settings at the bottom. The current line (a page, else Home, else the active applet) has a soft grey
// fill; colour shows only on the environment switcher's dot. It is 232 px wide at the default 14 px text and grows with
// the text size, so every line stays on one line. Its top starts 14 px under the title bar, the gap between its groups.
// Below 900 px the sidebar collapses to icons, with
// the names in tooltips. It keeps the rail's test ids. When its lines are taller than the window (the 500 px minimum
// with a Project open), it scrolls on its own, with no scrollbar to squeeze the icons, so Settings stays reachable and
// the window's frame never scrolls (the hunt of 2026-11-17).
const shell = useShellInternal();
const { t } = useI18n();
const collapsed = useMediaQuery('(max-width: 899.98px)');
const hasSettings = computed(() => shell.commands.exists('settings.open'));
const page = computed(() => shell.workspace.page?.id ?? null);
const topItems = computed(() => shell.registry.sidebarItems.filter((item) => item.group !== 'bottom'));
const bottomItems = computed(() => shell.registry.sidebarItems.filter((item) => item.group === 'bottom'));

/** The settings feature's page (UI-2). */
const SETTINGS_PAGE = 'settings';

const applets = computed(() =>
  shell.registry.applets.map((applet) => ({
    applet,
    label: appletLabel(applet, t),
    current: !shell.workspace.covered && shell.workspace.activeApplet === applet.id,
  })),
);

function run(commandId: string, args?: unknown): void {
  void shell.commands.execute(commandId, args).catch(() => undefined);
}
</script>

<template>
  <nav
    class="bg-frame flex min-h-0 shrink-0 flex-col gap-0.5 overflow-x-hidden overflow-y-auto pt-3.5 pb-3 [scrollbar-width:none]"
    :class="collapsed ? 'w-[56px] px-2' : 'w-[calc(var(--suite-ui-font-size)*232/14)] px-3'"
    :aria-label="t('shell.switcher.label')"
    :data-collapsed="collapsed ? '' : undefined"
    data-testid="shell.switcher"
  >
    <CommonTooltipProvider :delay-duration="400">
      <div v-if="topItems.length > 0" class="mb-3.5 flex flex-col">
        <LazyFeatureComponent
          v-for="item in topItems"
          :key="item.id"
          :loader="item.component"
          :component-props="{ collapsed }"
        />
      </div>
      <SidebarLink
        :label="t('shell.home.title')"
        :icon="BrandMark"
        :collapsed="collapsed"
        :current="shell.workspace.home && page === null"
        data-testid="shell.rail.home"
        @select="run('shell.home')"
      />
      <SidebarLink
        v-for="item in applets"
        :key="item.applet.id"
        :label="item.label.descriptor ?? item.label.name"
        :name="item.label.isName"
        :icon="item.applet.icon"
        :collapsed="collapsed"
        :current="item.current"
        :data-testid="`shell.switcher.${item.applet.id}`"
        @select="run('app.switchApplet', { appletId: item.applet.id })"
      />
      <div class="min-h-6 flex-1" />
      <SidebarLink
        :label="t('shell.switcher.search')"
        :tooltip="t('shell.switcher.searchTip')"
        :icon="Search"
        :collapsed="collapsed"
        muted
        data-testid="shell.nav.search"
        @select="run('app.commandPalette')"
      >
        <ShortcutHint class="ml-auto" command-id="app.commandPalette" />
      </SidebarLink>
      <LazyFeatureComponent
        v-for="item in bottomItems"
        :key="item.id"
        :loader="item.component"
        :component-props="{ collapsed }"
      />
      <SidebarLink
        v-if="hasSettings"
        :label="t('shell.switcher.settings')"
        :icon="Settings"
        :collapsed="collapsed"
        :current="page === SETTINGS_PAGE"
        data-testid="shell.switcher.settings"
        @select="run('settings.open')"
      />
    </CommonTooltipProvider>
  </nav>
</template>
