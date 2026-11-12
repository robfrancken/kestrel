<script setup lang="ts">
import { handoffSpec, type Project, type ProjectEnvironment, type ResolvedLink } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { Link2, Unlink } from '@lucide/vue';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import type { HandoffArgs } from '#app/shell/types';
import { useShell } from '#app/shell/use-shell';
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

// Hand-offs for the whole environment (the timeline, later applets' parity checks), and Copy link for any hand-off on
// the link allowlist that opens with no payload (suite principles §5.2).
const environmentHandoffs = computed(() => ctx.commands.handoffsFor('environment'));
const envelope = (): HandoffArgs => ({
  projectId: props.project.id,
  environmentKey: props.environment.key,
  payload: {},
});
const copyable = (commandId: string): boolean => {
  const spec = handoffSpec(commandId);
  return spec !== null && spec.link && spec.payload.safeParse({}).success;
};
const copyLink = (commandId: string, args: HandoffArgs): Promise<unknown> =>
  attempt(ctx, 'projects.error.copyLink', () => ctx.links.copy(commandId, args));

function runForEnvironment(commandId: string): void {
  ui.overview = null;
  void ctx.commands.execute(commandId, envelope()).catch(() => undefined);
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
    class="bg-surface-1 border-line grid gap-2 rounded-xl border p-3"
    :data-testid="`projects.overview.environment.${environment.key}`"
  >
    <header class="flex flex-wrap items-center gap-2">
      <h3 class="text-text truncate text-sm font-semibold" translate="no">{{ environment.name }}</h3>
      <EnvironmentBadge :environment="environment.tag" />
      <span class="ml-auto flex flex-wrap items-center justify-end gap-1">
        <template v-for="command in environmentHandoffs" :key="command.id">
          <CommonButton
            size="xs"
            variant="ghost"
            :data-testid="`projects.overview.envHandoff.${command.id}.${environment.key}`"
            @click="runForEnvironment(command.id)"
            >{{ t(command.title) }}</CommonButton
          >
          <CommonButton
            v-if="copyable(command.id)"
            size="icon-xs"
            variant="ghost"
            :aria-label="t('projects.overview.copyLink', { name: t(command.title) })"
            :title="t('projects.overview.copyLink', { name: t(command.title) })"
            :data-testid="`projects.overview.copyLink.${command.id}.${environment.key}`"
            @click="copyLink(command.id, envelope())"
          >
            <Link2 class="size-3" />
          </CommonButton>
        </template>
      </span>
    </header>
    <p v-if="links.length === 0" class="text-text-2 text-xs">
      {{ t('projects.overview.noLinks') }}
    </p>
    <div v-for="group in groups" :key="group.applet" class="grid gap-1">
      <h4 class="text-text-3 text-caption font-medium tracking-wide uppercase">{{ group.label }}</h4>
      <ul class="divide-line-faint grid divide-y">
        <li
          v-for="link in group.items"
          :key="`${link.kind}:${link.targetId}`"
          class="flex h-[var(--suite-sidebar-row-height)] items-center gap-2 text-sm"
          :data-testid="`projects.overview.link.${link.applet}.${link.kind}.${link.targetId}`"
        >
          <span class="min-w-0 flex-1 truncate" :title="link.name" translate="no">{{ link.name }}</span>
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
          <template v-for="command in handoffs(link)" :key="`copy:${command.id}`">
            <CommonButton
              v-if="copyable(command.id)"
              size="icon-xs"
              variant="ghost"
              :aria-label="t('projects.overview.copyLink', { name: t(command.title) })"
              :title="t('projects.overview.copyLink', { name: t(command.title) })"
              :data-testid="`projects.overview.copyLink.${command.id}.${link.targetId}`"
              @click="copyLink(command.id, args(link))"
            >
              <Link2 class="size-3" />
            </CommonButton>
          </template>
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
