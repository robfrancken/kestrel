<script setup lang="ts">
import {
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { Check } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import ConnectionColorDot from '../../../shared/components/ConnectionColorDot.vue';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import PickerTrigger from './PickerTrigger.vue';

// The environment picker (suite integration §5.1): only with an active Project; its environments in their tag
// colours, and Edit environments….
const { t } = useI18n();
const store = useProjectsStore();
const ui = useProjectsUiStore();
</script>

<template>
  <CommonDropdownMenu v-if="store.active" v-model:open="ui.environmentMenu">
    <CommonDropdownMenuTrigger as-child>
      <PickerTrigger
        :label="store.active.environment.name"
        :tooltip="t('projects.picker.environmentTooltip', { name: store.active.environment.name })"
        :aria-label="t('projects.picker.environmentLabel', { name: store.active.environment.name })"
        data-testid="projects.environment.trigger"
      >
        <ConnectionColorDot :color="null" :environment="store.active.environment.tag" />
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
