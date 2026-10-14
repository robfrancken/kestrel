<script setup lang="ts">
import type { Project, ProjectEnvironment, ResolvedLink } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { Unlink } from '@lucide/vue';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '../../../shared/components/EnvironmentBadge.vue';
import type { HandoffArgs } from '../../../shell/types';
import { useShell } from '../../../shell/use-shell';
import { attempt } from '../composables/actions';
import { appletLabel } from '../composables/labels';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import LinkPicker from './LinkPicker.vue';

// One environment in the overview (suite integration §5.3): its links grouped by applet, each with Open, the
// hand-offs that apply to it and Unlink; then Link existing… and Create new…. Fetched again on every change.
const props = defineProps<{ project: Project; environment: ProjectEnvironment }>();
const ctx = useShell();
const { t } = useI18n();
const store = useProjectsStore();
const ui = useProjectsUiStore();
const links = shallowRef<ResolvedLink[]>([]);

watch(
  () => [props.project.id, props.environment.key, store.revision] as const,
  async ([projectId, environmentKey]) => {
    const resolved = await attempt(ctx, 'projects.error.load', () =>
      ctx.core.projects.resolve({ projectId, environmentKey }),
    );
    if (resolved) links.value = resolved.links;
  },
  { immediate: true },
);

const groups = computed(() => {
  const byApplet = new Map<string, ResolvedLink[]>();
  for (const link of links.value) byApplet.set(link.applet, [...(byApplet.get(link.applet) ?? []), link]);
  return [...byApplet].map(([applet, items]) => ({ applet, label: appletLabel(applet, t), items }));
});

const args = (link: ResolvedLink): HandoffArgs => ({
  projectId: props.project.id,
  environmentKey: props.environment.key,
  targetId: link.targetId,
  payload: {},
});
const handoffs = (link: ResolvedLink) => ctx.commands.handoffsFor({ applet: link.applet, kind: link.kind });
const isServer = (link: ResolvedLink): boolean => link.applet === 'shared' && link.kind === 'server';

function open(link: ResolvedLink): void {
  if (isServer(link)) {
    ui.serverForm = { serverId: link.targetId, linkTo: null };
    return;
  }
  const first = handoffs(link)[0];
  if (first) run(first.id, link);
}

function run(commandId: string, link: ResolvedLink): void {
  ui.overview = null;
  void ctx.commands.execute(commandId, args(link)).catch(() => undefined);
}

const unlink = (link: ResolvedLink): Promise<unknown> =>
  attempt(ctx, 'projects.error.unlink', () =>
    ctx.core.projects.unlink({
      projectId: props.project.id,
      environmentKey: props.environment.key,
      applet: link.applet,
      kind: link.kind,
      targetId: link.targetId,
    }),
  );
</script>

<template>
  <section
    class="grid gap-2 rounded-md border border-l-4 p-3"
    :style="{ borderLeftColor: `var(--env-${environment.tag})` }"
    :data-testid="`projects.overview.environment.${environment.key}`"
  >
    <header class="flex items-center gap-2">
      <h3 class="truncate text-sm font-semibold">{{ environment.name }}</h3>
      <EnvironmentBadge :environment="environment.tag" />
    </header>
    <p v-if="links.length === 0" class="text-muted-foreground text-xs">
      {{ t('projects.overview.noLinks') }}
    </p>
    <div v-for="group in groups" :key="group.applet" class="grid gap-1">
      <h4 class="text-muted-foreground text-xs font-medium">{{ group.label }}</h4>
      <ul class="grid gap-1">
        <li
          v-for="link in group.items"
          :key="`${link.kind}:${link.targetId}`"
          class="flex items-center gap-2 text-sm"
          :data-testid="`projects.overview.link.${link.applet}.${link.kind}.${link.targetId}`"
        >
          <span class="min-w-0 flex-1 truncate" :title="link.name">{{ link.name }}</span>
          <CommonButton
            v-if="isServer(link) || handoffs(link).length > 0"
            size="xs"
            variant="outline"
            :data-testid="`projects.overview.open.${link.targetId}`"
            @click="open(link)"
            >{{ t('projects.overview.open') }}</CommonButton
          >
          <CommonButton
            v-for="command in handoffs(link).slice(isServer(link) ? 0 : 1)"
            :key="command.id"
            size="xs"
            variant="ghost"
            :data-testid="`projects.overview.handoff.${command.id}.${link.targetId}`"
            @click="run(command.id, link)"
            >{{ t(command.title) }}</CommonButton
          >
          <CommonButton
            size="icon-xs"
            variant="ghost"
            :aria-label="t('projects.overview.unlink', { name: link.name })"
            :title="t('projects.overview.unlink', { name: link.name })"
            :data-testid="`projects.overview.unlink.${link.targetId}`"
            @click="unlink(link)"
          >
            <Unlink class="size-3" />
          </CommonButton>
        </li>
      </ul>
    </div>
    <LinkPicker :project="project" :environment="environment" :linked="links" />
  </section>
</template>
