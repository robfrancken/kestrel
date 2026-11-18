<script setup lang="ts">
import type { Project, ProjectEnvironment, ResolvedLink } from '@suite/contracts';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useLinkChoices } from '../composables/link-choices';

// An empty row's "Link one" (UI-9, board ProjPage): what of this kind can be linked, then Create new….
const props = defineProps<{
  project: Project;
  environment: ProjectEnvironment;
  linked: ResolvedLink[];
  applet: string;
  kind: string;
}>();
const { t } = useI18n();
const { choices, link, create } = useLinkChoices(
  () => props.project,
  () => props.environment,
  () => props.linked,
);
const choice = computed(() =>
  choices.value.find((c) => c.kind.applet === props.applet && c.kind.kind === props.kind),
);
</script>

<template>
  <CommonDropdownMenu v-if="choice">
    <CommonDropdownMenuTrigger as-child>
      <CommonButton
        variant="link"
        class="text-text-2 h-auto p-0 text-[13px]"
        :data-testid="`projects.overview.linkOne.${environment.key}.${applet}.${kind}`"
        >{{ t('projects.row.linkOne') }}</CommonButton
      >
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent align="end" class="max-h-80 max-w-80 overflow-auto">
      <CommonDropdownMenuItem v-if="choice.candidates.length === 0" disabled>{{
        t('projects.overview.nothingToLink')
      }}</CommonDropdownMenuItem>
      <CommonDropdownMenuItem
        v-for="candidate in choice.candidates"
        :key="candidate.id"
        :data-testid="`projects.overview.linkTarget.${environment.key}.${candidate.id}`"
        @select="link(choice.kind, candidate.id)"
      >
        <span class="truncate" translate="no">{{ candidate.name }}</span>
      </CommonDropdownMenuItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuItem
        :data-testid="`projects.overview.create.${environment.key}.${applet}.${kind}`"
        @select="create(choice.kind)"
        >{{ t('projects.overview.createNew') }}</CommonDropdownMenuItem
      >
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>
