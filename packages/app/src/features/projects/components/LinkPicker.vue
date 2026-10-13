<script setup lang="ts">
import type { Project, ProjectEnvironment, ResolvedLink } from '@suite/contracts';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { Link, Plus } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '../../../shell/use-shell';
import { attempt } from '../composables/actions';
import { linkKinds, type LinkKind } from '../composables/link-kinds';
import { useProjectsUiStore } from '../stores/ui';

// Link existing… and Create new… for an environment, one entry per link kind (suite integration §5.3).
const props = defineProps<{ project: Project; environment: ProjectEnvironment; linked: ResolvedLink[] }>();
const ctx = useShell();
const { t } = useI18n();
const ui = useProjectsUiStore();
const target = computed(() => ({ projectId: props.project.id, environmentKey: props.environment.key }));
const kinds = linkKinds(
  ctx,
  (linkTo) => (ui.serverForm = { serverId: null, linkTo }),
  () => (ui.overview = null),
);

/** What can still be linked, per kind. */
const choices = computed(() =>
  kinds.map((kind) => ({
    kind,
    candidates: kind
      .candidates()
      .filter(
        (c) =>
          !props.linked.some((l) => l.applet === kind.applet && l.kind === kind.kind && l.targetId === c.id),
      ),
  })),
);

const link = (kind: LinkKind, targetId: string): Promise<unknown> =>
  attempt(ctx, 'projects.error.link', () =>
    ctx.core.projects.link({ ...target.value, applet: kind.applet, kind: kind.kind, targetId }),
  );
</script>

<template>
  <div class="flex gap-2">
    <CommonDropdownMenu>
      <CommonDropdownMenuTrigger as-child>
        <CommonButton
          size="xs"
          variant="outline"
          :data-testid="`projects.overview.linkExisting.${environment.key}`"
        >
          <Link class="size-3" />{{ t('projects.overview.linkExisting') }}
        </CommonButton>
      </CommonDropdownMenuTrigger>
      <CommonDropdownMenuContent align="start" class="max-h-80 max-w-80 overflow-auto">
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
            <span class="truncate">{{ candidate.name }}</span>
          </CommonDropdownMenuItem>
        </template>
      </CommonDropdownMenuContent>
    </CommonDropdownMenu>
    <CommonDropdownMenu>
      <CommonDropdownMenuTrigger as-child>
        <CommonButton
          size="xs"
          variant="ghost"
          :data-testid="`projects.overview.createNew.${environment.key}`"
        >
          <Plus class="size-3" />{{ t('projects.overview.createNew') }}
        </CommonButton>
      </CommonDropdownMenuTrigger>
      <CommonDropdownMenuContent align="start">
        <CommonDropdownMenuItem
          v-for="kind in kinds"
          :key="`${kind.applet}.${kind.kind}`"
          :data-testid="`projects.overview.create.${environment.key}.${kind.applet}.${kind.kind}`"
          @select="kind.create(target)"
          >{{ t(kind.label) }}</CommonDropdownMenuItem
        >
      </CommonDropdownMenuContent>
    </CommonDropdownMenu>
  </div>
</template>
