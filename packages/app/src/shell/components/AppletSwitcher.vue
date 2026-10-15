<script setup lang="ts">
import { brand } from '@suite/brand';
import {
  CommonButton,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { Settings } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '../use-shell';
import BrandMark from './BrandMark.vue';

// The applet rail (spec 03 §4.1, design-language design §3 item 2): the mark at the top, one tile per applet in
// switcher order, Settings at the bottom. It is always shown, even with one applet (maintainer, 2026-10-15). The active
// tile has the accent fill, its ring and the selection bar at the rail's edge; the others are flat. The mark is drawn
// monochrome (§7 item 11): a button to the Projects overview with labs.projects on, decorative otherwise.
const shell = useShellInternal();
const { t } = useI18n();
const hasSettings = computed(() => shell.commands.exists('settings.open'));
const projects = computed(
  () => shell.settings.settings['labs.projects'] && shell.commands.exists('projects.manage'),
);

const TILE = 'relative size-[36px] rounded-sm p-0 [&_svg:not([class*=size-])]:size-[18px]';
const ACTIVE =
  'bg-accent-soft text-accent-strong shadow-[inset_0_0_0_1px_var(--accent-ring)] hover:bg-accent-soft hover:text-accent-strong dark:hover:bg-accent-soft';
const IDLE = 'text-text-2 hover:bg-surface-3 hover:text-text';

function select(appletId: string): void {
  void shell.commands.execute('app.switchApplet', { appletId }).catch(() => undefined);
}

function run(commandId: string): void {
  void shell.commands.execute(commandId).catch(() => undefined);
}
</script>

<template>
  <nav
    class="bg-frame flex w-[56px] shrink-0 flex-col items-center gap-[6px] pt-1 pb-3"
    :aria-label="t('shell.switcher.label')"
    data-testid="shell.switcher"
  >
    <CommonTooltipProvider :delay-duration="400">
      <CommonTooltip v-if="projects">
        <CommonTooltipTrigger as-child>
          <CommonButton
            variant="ghost"
            :class="[TILE, 'text-text-2 hover:text-text mb-1 hover:bg-transparent dark:hover:bg-transparent']"
            :aria-label="brand.name"
            data-testid="shell.rail.home"
            @click="run('projects.manage')"
          >
            <BrandMark />
          </CommonButton>
        </CommonTooltipTrigger>
        <CommonTooltipContent side="right">{{ t('shell.rail.projects') }}</CommonTooltipContent>
      </CommonTooltip>
      <span v-else class="text-text-2 mb-1 flex size-[36px] shrink-0 items-center justify-center">
        <BrandMark />
      </span>
    </CommonTooltipProvider>
    <CommonButton
      v-for="applet in shell.registry.applets"
      :key="applet.id"
      variant="ghost"
      :class="[TILE, shell.workspace.activeApplet === applet.id ? ACTIVE : IDLE]"
      :aria-label="t(applet.title)"
      :aria-current="shell.workspace.activeApplet === applet.id ? 'page' : undefined"
      :title="t(applet.title)"
      :data-testid="`shell.switcher.${applet.id}`"
      @click="select(applet.id)"
    >
      <span
        v-if="shell.workspace.activeApplet === applet.id"
        class="bg-selection-bar pointer-events-none absolute top-[9px] left-[-10px] h-[18px] w-[3px] rounded-[2px]"
        aria-hidden="true"
        data-testid="shell.rail.marker"
      />
      <component :is="applet.icon" />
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
