<script setup lang="ts">
import type { ProjectEnvironment } from '@suite/contracts';
import {
  CommonAlert,
  CommonAlertDescription,
  CommonAlertTitle,
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { Copy, FolderSearch, Pencil, Trash2 } from '@lucide/vue';
import { computed, onMounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '../../../shell/use-shell';
import { attempt, locateFolder } from '../composables/actions';
import { environmentsValid } from '../composables/environments';
import { useProjectsStore } from '../stores/projects';
import { useServersStore } from '../stores/servers';
import { useProjectsUiStore } from '../stores/ui';
import DetectedFacts from './DetectedFacts.vue';
import EnvironmentSection from './EnvironmentSection.vue';
import EnvironmentsEditor from './EnvironmentsEditor.vue';
import FileStateBanner from './FileStateBanner.vue';

// The Project overview (suite integration §5.3), a shell view rather than an applet: every Project on the left
// (Manage Projects…), the chosen one on the right with its file state, detected facts, the .env suggestion and one
// section per environment. Other windows' changes arrive through `projects.changed`.
const ctx = useShell();
const { t } = useI18n();
const store = useProjectsStore();
const servers = useServersStore();
const ui = useProjectsUiStore();
const project = computed(() => (ui.overview === null ? undefined : store.byId(ui.overview)));
const draft = shallowRef<ProjectEnvironment[] | null>(null);

onMounted(() => {
  void attempt(ctx, 'projects.error.load', () =>
    Promise.all([store.refresh(ctx.core), servers.refresh(ctx.core)]),
  );
});

// Opening on the editor (Edit environments…) starts a draft; another Project drops it.
watch(
  () => [ui.overview, ui.editingEnvironments, project.value !== undefined] as const,
  ([, editing, known]) => {
    if (editing && known && project.value) draft.value = structuredClone(project.value.environments);
    else if (!editing) draft.value = null;
  },
  { immediate: true },
);

const close = (): void => {
  ui.overview = null;
  ui.editingEnvironments = false;
};

const envSuggestion = computed(() => {
  const db = project.value?.detected.envDatabase;
  if (!db) return null;
  const at = [db.host, db.port].filter((part) => part !== null).join(':');
  return [db.driver, at && `${db.username ? `${db.username}@` : ''}${at}`, db.database]
    .filter(Boolean)
    .join(' · ');
});

async function copySuggestion(): Promise<void> {
  if (envSuggestion.value) await ctx.platform.clipboard.writeText(envSuggestion.value);
}

function editEnvironments(): void {
  ui.editingEnvironments = true;
  if (project.value) draft.value = structuredClone(project.value.environments);
}

function cancelEdit(): void {
  ui.editingEnvironments = false;
  draft.value = null;
}

/** Saves the draft; removing an environment that has links asks first, naming them. */
async function saveEnvironments(): Promise<void> {
  const current = project.value;
  const next = draft.value;
  if (!current || !next || !environmentsValid(next)) return;
  const removed = current.environments.filter((e) => !next.some((n) => n.key === e.key));
  const linked = (
    await Promise.all(
      removed.map(async (environment) => {
        const resolved = await attempt(ctx, 'projects.error.load', () =>
          ctx.core.projects.resolve({ projectId: current.id, environmentKey: environment.key }),
        );
        return (resolved?.links ?? []).map((link) => `${environment.name}: ${link.name}`);
      }),
    )
  ).flat();
  if (
    removed.length > 0 &&
    !(await ctx.dialogs.confirm({
      title: t('projects.environments.removeTitle', { count: removed.length }),
      message:
        linked.length > 0
          ? t('projects.environments.removeLinks', { links: linked.join(', ') })
          : t('projects.environments.removeNoLinks', { names: removed.map((e) => e.name).join(', ') }),
      confirmLabel: t('projects.environments.removeConfirm'),
      destructive: true,
    }))
  )
    return;
  const saved = await attempt(ctx, 'projects.error.update', async () => {
    await ctx.core.projects.update({ projectId: current.id, patch: { environments: next } });
    await store.refresh(ctx.core);
    return true;
  });
  if (saved) cancelEdit();
}

async function removeProject(): Promise<void> {
  const current = project.value;
  if (!current) return;
  const confirmed = await ctx.dialogs.confirm({
    title: t('projects.overview.removeTitle', { name: current.name }),
    message: t('projects.overview.removeMessage'),
    confirmLabel: t('projects.overview.remove'),
    destructive: true,
  });
  if (!confirmed) return;
  if (store.active?.project.id === current.id) store.select(null);
  await attempt(ctx, 'projects.error.remove', async () => {
    await ctx.core.projects.remove({ projectId: current.id });
    await store.refresh(ctx.core);
    ui.overview = store.projects[0]?.id ?? null;
  });
}
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && close()">
    <CommonDialogContent
      class="grid h-[80vh] max-h-[48rem] grid-rows-[auto_1fr] sm:max-w-4xl"
      data-testid="projects.overview"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('projects.overview.title') }}</CommonDialogTitle>
        <CommonDialogDescription class="sr-only">{{
          t('projects.overview.description')
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div class="grid min-h-0 grid-cols-[12rem_1fr] gap-4">
        <nav class="min-h-0 overflow-auto border-r pr-2" :aria-label="t('projects.overview.list')">
          <ul class="grid gap-0.5">
            <li v-for="item in store.projects" :key="item.id">
              <CommonButton
                variant="ghost"
                size="sm"
                class="w-full justify-start"
                :class="item.id === ui.overview ? 'bg-accent' : ''"
                :aria-current="item.id === ui.overview ? 'page' : undefined"
                :title="item.rootPath"
                :data-testid="`projects.overview.project.${item.id}`"
                @click="((ui.overview = item.id), cancelEdit())"
              >
                <span class="truncate">{{ item.name }}</span>
              </CommonButton>
            </li>
          </ul>
        </nav>
        <div
          v-if="project"
          class="grid min-h-0 content-start gap-4 overflow-auto pr-1"
          data-testid="projects.overview.detail"
        >
          <header class="flex items-start gap-2">
            <div class="min-w-0 flex-1">
              <h2 class="truncate text-base font-semibold" data-testid="projects.overview.name">
                {{ project.name }}
              </h2>
              <p class="text-muted-foreground truncate font-mono text-xs" :title="project.rootPath">
                {{ project.rootPath }}
              </p>
            </div>
            <CommonButton
              size="sm"
              variant="ghost"
              data-testid="projects.overview.remove"
              @click="removeProject"
            >
              <Trash2 class="size-3.5" />{{ t('projects.overview.remove') }}
            </CommonButton>
          </header>

          <CommonAlert v-if="project.missing" variant="destructive" data-testid="projects.overview.missing">
            <CommonAlertTitle>{{ t('projects.overview.missingTitle') }}</CommonAlertTitle>
            <CommonAlertDescription class="flex items-center gap-2">
              <span class="flex-1">{{ t('projects.overview.missingBody') }}</span>
              <CommonButton
                size="sm"
                variant="outline"
                data-testid="projects.overview.locate"
                @click="locateFolder(ctx, project.id)"
              >
                <FolderSearch class="size-3.5" />{{ t('projects.overview.locate') }}
              </CommonButton>
            </CommonAlertDescription>
          </CommonAlert>

          <FileStateBanner :project="project" />
          <DetectedFacts :facts="project.detected" />
          <div
            v-if="envSuggestion"
            class="flex items-center gap-2 text-xs"
            data-testid="projects.overview.envSuggestion"
          >
            <span class="text-muted-foreground">{{ t('projects.overview.envSuggestion') }}</span>
            <code class="min-w-0 truncate">{{ envSuggestion }}</code>
            <CommonButton
              size="icon-xs"
              variant="ghost"
              :aria-label="t('projects.overview.copySuggestion')"
              data-testid="projects.overview.copySuggestion"
              @click="copySuggestion"
            >
              <Copy class="size-3" />
            </CommonButton>
          </div>

          <section class="grid gap-2">
            <header class="flex items-center gap-2">
              <h3 class="flex-1 text-sm font-medium">{{ t('projects.environments.title') }}</h3>
              <CommonButton
                v-if="draft === null"
                size="sm"
                variant="outline"
                data-testid="projects.overview.editEnvironments"
                @click="editEnvironments"
              >
                <Pencil class="size-3.5" />{{ t('projects.command.editEnvironments') }}
              </CommonButton>
            </header>
            <template v-if="draft !== null">
              <EnvironmentsEditor v-model="draft" />
              <div class="flex justify-end gap-2">
                <CommonButton
                  size="sm"
                  variant="outline"
                  data-testid="projects.environments.cancel"
                  @click="cancelEdit"
                  >{{ t('projects.action.cancel') }}</CommonButton
                >
                <CommonButton
                  size="sm"
                  :disabled="!environmentsValid(draft)"
                  data-testid="projects.environments.save"
                  @click="saveEnvironments"
                  >{{ t('projects.action.save') }}</CommonButton
                >
              </div>
            </template>
            <template v-else>
              <EnvironmentSection
                v-for="environment in project.environments"
                :key="environment.key"
                :project="project"
                :environment="environment"
              />
            </template>
          </section>
        </div>
        <p v-else class="text-muted-foreground text-sm" data-testid="projects.overview.empty">
          {{ t('projects.overview.empty') }}
        </p>
      </div>
    </CommonDialogContent>
  </CommonDialog>
</template>
