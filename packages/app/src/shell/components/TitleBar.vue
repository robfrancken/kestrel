<script setup lang="ts">
import { CommonTooltipProvider } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ConnectionColorDot from '#app/shared/components/ConnectionColorDot.vue';
import { useEnvironmentCue } from '../cue';
import { useShellInternal } from '../use-shell';
import TitleBreadcrumb from './TitleBreadcrumb.vue';

// The title bar (suite integration §5.1, design-language design §3 item 1), always shown. It keeps only what the
// sidebar doesn't hold (UI design pass §1.1, UI-1): the breadcrumb, centred; the Project switcher and Search moved to
// the sidebar. It is the window's drag region except for its controls; on macOS it starts after the traffic lights.
// On Windows and Linux it sits under the native frame. Production and staging no longer tint the bar: their cue is the
// 2 px line along the top (EnvironmentHairline; UI design pass §1.1). A cue that comes from a connection shows its
// pill here, so the window says why it has the line in every applet and on Home, where the breadcrumb and the status
// bar don't name the connection (UI clarity audit 2, item 5): neutral text on the normal surface with a dot in the cue
// colour. The Project switcher already names a Project environment.
const shell = useShellInternal();
const { t } = useI18n();
const cue = useEnvironmentCue();
const insetForTrafficLights = computed(
  () => shell.platform.isElectron && shell.platform.platform === 'darwin',
);
const connectionCue = computed(() => (cue.value?.color && cue.value.fromConnection ? cue.value : null));
</script>

<template>
  <div
    class="bg-frame flex h-[44px] shrink-0 items-center gap-2 overflow-hidden pr-3 whitespace-nowrap"
    :class="insetForTrafficLights ? 'pl-[80px]' : 'pl-3'"
    style="-webkit-app-region: drag"
    data-testid="shell.titlebar"
  >
    <CommonTooltipProvider :delay-duration="400">
      <div
        class="flex min-w-0 shrink items-center gap-2"
        style="-webkit-app-region: no-drag"
        data-testid="shell.titlebar.items"
      >
        <!-- Neutral text on the normal surface; the colour is only the dot (UI design pass §1.1, §1.8). -->
        <span
          v-if="connectionCue"
          class="bg-surface-2 border-line text-text flex h-[22px] max-w-56 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs"
          :title="t('shell.envCue.tooltip', { label: connectionCue.label })"
          data-testid="shell.titlebar.envCue"
        >
          <ConnectionColorDot class="size-2" :color="connectionCue.color" :environment="connectionCue.tag" />
          <span class="truncate" translate="no">{{ connectionCue.label }}</span>
        </span>
      </div>
      <TitleBreadcrumb />
    </CommonTooltipProvider>
  </div>
</template>
