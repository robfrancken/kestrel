<script setup lang="ts">
import type { Project } from '@suite/contracts';
import { CommonBadge, CommonButton, CommonIconTile, CommonPageHeader } from '@suite/ui-kit';
import { Database, Folder, FolderOpen, Globe, Server, Share2, TriangleAlert } from '@lucide/vue';
import { shallowRef, watch, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { openFolderAsProject } from '../composables/actions';
import { showProject } from '../composables/page';
import { useProjectsStore } from '../stores/projects';

// "All projects" (UI design pass v2, board ProjList; principle 3, lists first): every Project as a card, opening its
// page: a folder tile, the name and folder, a dot per environment in its tag's colour, and how many databases, sites and
// servers its environments link, as pills in those applets' accents. The footer says the window has it open, its folder
// is missing, or its project file has an error (Fix it, on its page); else Open. Under them, the grey line on where
// the settings live. With none, the one way in is Open folder as Project… (UI clarity audit 2, item 18).
const ctx = useShell();
const { t } = useI18n();
const store = useProjectsStore();

/** The links counted on each card, each with its applet's accent and icon. */
const COUNTED: readonly { key: string; applet: string; kind: string; accent: string; icon: Component }[] = [
  { key: 'databases', applet: 'database', kind: 'connection', accent: 'database', icon: Database },
  { key: 'sites', applet: 'sites', kind: 'site', accent: 'sites', icon: Globe },
  { key: 'servers', applet: 'shared', kind: 'server', accent: 'deploy', icon: Server },
];
const counts = shallowRef<ReadonlyMap<string, Record<string, number>>>(new Map());
async function countOf(project: Project): Promise<Record<string, number>> {
  const resolved = await Promise.all(
    project.environments.map((environment) =>
      ctx.core.projects.resolve({ projectId: project.id, environmentKey: environment.key }).catch(() => null),
    ),
  );
  const links = resolved.flatMap((each) => each?.links ?? []);
  return Object.fromEntries(
    COUNTED.map(({ key, applet, kind }) => [
      key,
      new Set(
        links.filter((link) => link.applet === applet && link.kind === kind).map((link) => link.targetId),
      ).size,
    ]),
  );
}
watch(
  () => store.projects,
  async (projects) => {
    const pairs = await Promise.all(
      projects.map(async (project) => [project.id, await countOf(project)] as const),
    );
    counts.value = new Map(pairs);
  },
  { immediate: true },
);
</script>

<template>
  <div class="flex flex-col gap-5" data-testid="projects.list">
    <CommonPageHeader :menu-label="t('projects.page.listMore')" class="items-center">
      <template #lead>
        <CommonIconTile :size="44"><Folder aria-hidden="true" /></CommonIconTile>
      </template>
      <template #title>
        <span class="text-[calc(var(--suite-ui-font-size)*22/14)]">{{ t('projects.overview.title') }}</span>
      </template>
      <template #status>
        <p class="text-text-2 m-0 mt-1 text-sm">
          {{ t('projects.page.count', { count: store.projects.length }, store.projects.length) }}
        </p>
      </template>
      <template v-if="store.projects.length > 0" #actions>
        <CommonButton data-testid="projects.list.open" @click="openFolderAsProject(ctx)">
          <FolderOpen aria-hidden="true" />{{ t('projects.command.open') }}
        </CommonButton>
      </template>
    </CommonPageHeader>
    <template v-if="store.projects.length > 0">
      <ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" :aria-label="t('projects.overview.list')">
        <li v-for="item in store.projects" :key="item.id">
          <button
            type="button"
            class="bg-background focus-visible:ring-ring/50 dark:bg-card flex h-full w-full flex-col gap-3 rounded-[14px] p-4 text-start shadow-[0_0_0_1px_var(--border),0_1px_3px_var(--line-faint)] outline-none hover:shadow-[0_0_0_1px_var(--input),0_1px_3px_var(--line-faint)] focus-visible:ring-3"
            :aria-current="store.active?.project.id === item.id ? 'true' : undefined"
            :data-testid="`projects.overview.project.${item.id}`"
            @click="showProject(ctx.pages, item.id)"
          >
            <span class="flex min-w-0 items-center gap-3">
              <CommonIconTile :size="36"><Folder aria-hidden="true" /></CommonIconTile>
              <span class="grid min-w-0">
                <span class="text-text truncate font-semibold" translate="no">{{ item.name }}</span>
                <span class="text-text-3 truncate font-mono text-xs" translate="no" :title="item.rootPath">{{
                  item.rootPath
                }}</span>
              </span>
            </span>
            <span class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span
                v-for="env in item.environments"
                :key="env.key"
                class="text-text-2 flex items-center gap-1.5"
              >
                <span
                  class="size-1.5 rounded-full"
                  :style="{ background: `var(--env-${env.tag})` }"
                  aria-hidden="true"
                />
                <span translate="no">{{ env.name }}</span>
              </span>
            </span>
            <span class="flex flex-wrap items-center gap-1.5">
              <template v-for="counted in COUNTED" :key="counted.key">
                <span
                  v-if="(counts.get(item.id)?.[counted.key] ?? 0) > 0"
                  class="inline-flex h-[22px] items-center gap-1 rounded-[6px] px-1.5 text-xs font-medium tabular-nums"
                  :style="{
                    color: `var(--applet-${counted.accent})`,
                    backgroundColor: `color-mix(in srgb, var(--applet-${counted.accent}) 10%, transparent)`,
                  }"
                  :title="
                    t(
                      `projects.page.counted.${counted.key}`,
                      { n: counts.get(item.id)?.[counted.key] ?? 0 },
                      counts.get(item.id)?.[counted.key] ?? 0,
                    )
                  "
                  :data-testid="`projects.list.${item.id}.${counted.key}`"
                >
                  <component :is="counted.icon" class="size-3" aria-hidden="true" />
                  <span class="sr-only">{{
                    t(
                      `projects.page.counted.${counted.key}`,
                      { n: counts.get(item.id)?.[counted.key] ?? 0 },
                      counts.get(item.id)?.[counted.key] ?? 0,
                    )
                  }}</span>
                  <span aria-hidden="true">{{ counts.get(item.id)?.[counted.key] }}</span>
                </span>
              </template>
            </span>
            <span class="border-line-faint mt-auto flex items-center gap-2 border-t pt-3 text-xs">
              <span v-if="item.missing" class="text-danger flex min-w-0 flex-1 items-center gap-1.5">
                <TriangleAlert class="size-3.5 shrink-0" aria-hidden="true" />{{
                  t('projects.picker.missing')
                }}
              </span>
              <span
                v-else-if="item.fileState === 'invalid'"
                class="text-danger flex min-w-0 flex-1 items-center gap-1.5"
              >
                <TriangleAlert class="size-3.5 shrink-0" aria-hidden="true" />{{
                  t('projects.page.fileError')
                }}
              </span>
              <span v-else-if="store.active?.project.id === item.id" class="min-w-0 flex-1">
                <CommonBadge tone="success">{{ t('projects.page.openNow') }}</CommonBadge>
              </span>
              <span v-else class="flex-1" />
              <span
                class="text-text inline-flex h-8 shrink-0 items-center rounded-[9px] px-3 font-medium shadow-[0_0_0_1px_var(--border)]"
                >{{
                  item.fileState === 'invalid' && !item.missing
                    ? t('projects.page.fixIt')
                    : t('projects.page.open')
                }}</span
              >
            </span>
          </button>
        </li>
      </ul>
      <p
        class="bg-surface-2 text-text-2 flex items-center gap-2 justify-self-start self-start rounded-[10px] px-3 py-2 text-xs"
        data-testid="projects.list.shared"
      >
        <Share2 class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
        {{ t('projects.page.sharedHint') }}
      </p>
    </template>
    <div v-else class="grid justify-items-start gap-3" data-testid="projects.overview.empty">
      <p class="text-text-2 m-0">{{ t('projects.overview.empty') }}</p>
      <CommonButton data-testid="projects.overview.empty.open" @click="openFolderAsProject(ctx)">
        <FolderOpen aria-hidden="true" />{{ t('projects.command.open') }}
      </CommonButton>
    </div>
  </div>
</template>
