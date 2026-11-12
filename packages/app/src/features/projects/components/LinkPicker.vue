<script setup lang="ts">
import type { Project, ProjectEnvironment, ResolvedLink } from '@suite/contracts';
import {
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuSub,
  CommonDropdownMenuSubContent,
  CommonDropdownMenuSubTrigger,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useLinkChoices } from '../composables/link-choices';

// Link existing… and Create new… for an environment, one entry per link kind (suite integration §5.3): two
// submenus in the environment's ··· menu on the Project page (UI-9).
const props = defineProps<{ project: Project; environment: ProjectEnvironment; linked: ResolvedLink[] }>();
const { t } = useI18n();
const { kinds, choices, link, create } = useLinkChoices(
  () => props.project,
  () => props.environment,
  () => props.linked,
);
</script>

<template>
  <CommonDropdownMenuSub>
    <CommonDropdownMenuSubTrigger :data-testid="`projects.overview.linkExisting.${environment.key}`">{{
      t('projects.overview.linkExisting')
    }}</CommonDropdownMenuSubTrigger>
    <CommonDropdownMenuSubContent class="max-h-80 max-w-80 overflow-auto">
      <template v-for="choice in choices" :key="`${choice.kind.applet}.${choice.kind.kind}`">
        <CommonDropdownMenuLabel>{{ t(choice.kind.label) }}</CommonDropdownMenuLabel>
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
      </template>
    </CommonDropdownMenuSubContent>
  </CommonDropdownMenuSub>
  <CommonDropdownMenuSub>
    <CommonDropdownMenuSubTrigger :data-testid="`projects.overview.createNew.${environment.key}`">{{
      t('projects.overview.createNew')
    }}</CommonDropdownMenuSubTrigger>
    <CommonDropdownMenuSubContent>
      <CommonDropdownMenuItem
        v-for="kind in kinds"
        :key="`${kind.applet}.${kind.kind}`"
        :data-testid="`projects.overview.create.${environment.key}.${kind.applet}.${kind.kind}`"
        @select="create(kind)"
        >{{ t(kind.label) }}</CommonDropdownMenuItem
      >
    </CommonDropdownMenuSubContent>
  </CommonDropdownMenuSub>
</template>
