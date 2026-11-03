<script setup lang="ts">
import {
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { Check } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ConnectionColorDot from '#app/shared/components/ConnectionColorDot.vue';
import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { useProjectsFlag } from '../composables/flag';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import PickerTrigger from './PickerTrigger.vue';

// The environment picker (suite integration §5.1): only with an active Project; its environments in their tag
// colours, and Edit environments…. Its trigger is the environment pill (design-language design §3 item 5); like the
// Project picker it shows only with labs.projects on. Its tooltip says it is the Project's environment, with the tag in
// words, since the status bar's pill is the connection's and the two can differ (UI clarity audit 2, item 6).
const { t } = useI18n();
const flag = useProjectsFlag();
const store = useProjectsStore();
const ui = useProjectsUiStore();
/** The active environment's tag, in words: the pill shows it only as a colour. */
const tagName = computed(() => (store.active ? t(`shell.environment.${store.active.environment.tag}`) : ''));
</script>

<template>
  <CommonDropdownMenu v-if="flag && store.active" v-model:open="ui.environmentMenu">
    <CommonDropdownMenuTrigger as-child>
      <PickerTrigger
        bare
        :label="store.active.environment.name"
        :tooltip="
          t('projects.picker.environmentTooltip', { name: store.active.environment.name, tag: tagName })
        "
        :aria-label="
          t('projects.picker.environmentLabel', { name: store.active.environment.name, tag: tagName })
        "
        data-testid="projects.environment.trigger"
      >
        <EnvironmentBadge
          class="h-[28px] max-w-48 rounded-md px-2.5"
          :environment="store.active.environment.tag"
          :label="store.active.environment.name"
        />
      </PickerTrigger>
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent align="start" class="max-w-80" data-testid="projects.environment.menu">
      <CommonDropdownMenuItem
        v-for="environment in store.active.project.environments"
        :key="environment.key"
        :data-testid="`projects.environment.${environment.key}`"
        @select="store.selectEnvironment(environment.key)"
      >
        <Check
          class="size-3.5"
          :class="store.active.environment.key === environment.key ? '' : 'invisible'"
          aria-hidden="true"
        />
        <ConnectionColorDot :color="null" :environment="environment.tag" />
        <span class="truncate">{{ environment.name }}</span>
        <span class="text-muted-foreground ml-auto text-xs">{{
          t(`shell.environment.${environment.tag}`)
        }}</span>
      </CommonDropdownMenuItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuItem
        data-testid="projects.environment.edit"
        @select="store.active && ui.showOverview(store.active.project.id, true)"
      >
        {{ t('projects.command.editEnvironments') }}
      </CommonDropdownMenuItem>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>
