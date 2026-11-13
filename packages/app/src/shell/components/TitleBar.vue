<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import { CommonButton, CommonTooltipProvider } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ConnectionColorDot from '#app/shared/components/ConnectionColorDot.vue';
import { useEnvironmentCue } from '../cue';
import { DATABASE_APPLET } from '../stores/workspace';
import { useShellInternal } from '../use-shell';
import TitleBreadcrumb from './TitleBreadcrumb.vue';

// The title bar (suite integration §5.1, design-language design §3 item 1; board PatTitleBar), always shown. It keeps
// only what the sidebar doesn't hold (UI design pass §1.1, UI-1): the breadcrumb, at the left (v2), and on the right the chip
// naming what the applet on screen is connected to ("prod-eu · Production"), with the environment's dot. Home, pages and
// applets that aren't connected show no chip. It is the window's drag region except for its controls; on macOS it
// starts 28 px after the traffic lights (at x 16, three 12 px lights 8 px apart end at 68 px). On Windows and Linux it
// sits under the native frame. Production and staging draw the 2 px line along the top (EnvironmentHairline), and
// production also tints the whole bar red (data-env-tint and --env-tint-color, which the ui-kit's styles.css turns into
// the tint and text that stays readable on it); staging and the quiet environments keep the frame. The Project's
// environment switcher in the sidebar names a Project environment; while a Project has one to switch, the chip opens
// that switcher's menu (projects.switchEnvironment, #637).
const shell = useShellInternal();
const { t } = useI18n();
const cue = useEnvironmentCue();
const insetForTrafficLights = computed(
  () => shell.platform.isElectron && shell.platform.platform === 'darwin',
);
const tint = computed(() => (cue.value?.tag === 'production' ? cue.value.color : null));
// Only the database applet connects today: its connection is the cue's when it has one.
const chip = computed(() =>
  !shell.workspace.covered && shell.workspace.activeApplet === DATABASE_APPLET && cue.value?.fromConnection
    ? cue.value
    : null,
);
const SWITCH_ENVIRONMENT = 'projects.switchEnvironment';
const canSwitch = computed(() => shell.commands.enabled(SWITCH_ENVIRONMENT));
const CHIP =
  'bg-neutral-soft text-text flex h-7 max-w-56 shrink-0 items-center gap-2 rounded-[8px] border-0 px-2.5 text-xs font-medium shadow-none';
</script>

<template>
  <div
    class="bg-frame flex h-[44px] shrink-0 items-center gap-3 overflow-hidden pr-3 whitespace-nowrap"
    :class="insetForTrafficLights ? 'pl-[96px]' : 'pl-3'"
    style="-webkit-app-region: drag"
    :style="tint ? { '--env-tint-color': tint } : undefined"
    :data-env-tint="tint ? '' : undefined"
    data-testid="shell.titlebar"
  >
    <CommonTooltipProvider :delay-duration="400">
      <TitleBreadcrumb />
      <div
        class="flex flex-1 basis-0 justify-end"
        style="-webkit-app-region: no-drag"
        data-testid="shell.titlebar.items"
      >
        <!-- Neutral text on the normal surface; the colour is only the dot (UI design pass §1.1, §1.8). -->
        <component
          :is="canSwitch ? CommonButton : 'span'"
          v-if="chip"
          v-bind="canSwitch ? { variant: 'secondary', class: [CHIP, 'hover:bg-surface-3'] } : { class: CHIP }"
          :title="t('shell.envCue.tooltip', { label: chip.label })"
          data-testid="shell.titlebar.envCue"
          @click="canSwitch && void shell.commands.execute(SWITCH_ENVIRONMENT).catch(() => undefined)"
        >
          <ConnectionColorDot class="size-2" :color="chip.color" :environment="chip.tag" />
          <span class="truncate" translate="no">{{ chip.label }}</span>
          <ChevronRight v-if="canSwitch" class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
        </component>
      </div>
    </CommonTooltipProvider>
  </div>
</template>
