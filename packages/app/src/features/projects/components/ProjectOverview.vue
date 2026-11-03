<script setup lang="ts">
import type { ProjectEnvironment } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { Copy, FolderOpen, FolderSearch, Pencil, Trash2 } from '@lucide/vue';
import { computed, onMounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell, useShellInternal } from '#app/shell/use-shell';
import {
  attempt,
  locateFolder,
  openFolderAsProject,
  removeProject,
  saveEnvironments,
} from '../composables/actions';
import { environmentsValid } from '../composables/environments';
import { useProjectsStore } from '../stores/projects';
import { useServersStore } from '../stores/servers';
import { useProjectsUiStore } from '../stores/ui';
import DetectedFacts from './DetectedFacts.vue';
import EnvironmentSection from './EnvironmentSection.vue';
import EnvironmentsEditor from './EnvironmentsEditor.vue';
import FileStateBanner from './FileStateBanner.vue';
import TimelineTab from './TimelineTab.vue';

// The Project overview (suite integration §5.3), a shell view rather than an applet: every Project on the left
// (Manage Projects…), the chosen one on the right with its file state, detected facts, the .env suggestion and one
// section per environment, and its Timeline tab (suite principles §6). Other windows' changes arrive through
// `projects.changed`.
const ctx = useShell();
const settings = useShellInternal().settings;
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

/** Another Project from the list: its overview, with no filter carried over from this one. */
function choose(projectId: string): void {
  ui.overview = projectId;
  ui.timelineFilter = {};
  cancelEdit();
}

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

/** Save's reason when it's off (UI clarity, pass 2); null while it's on. */
const saveBlocked = computed((): string | null => {
  if (draft.value === null) return null;
  if (draft.value.length === 0) return t('projects.environments.saveNone');
  return environmentsValid(draft.value) ? null : t('projects.environments.saveUnnamed');
});

// Set before the first await: Save and Remove ask first, so a double press would otherwise ask, and act, twice.
let saving = false;
let removing = false;

async function save(): Promise<void> {
  if (saving || !project.value || !draft.value) return;
  saving = true;
  try {
    if (await saveEnvironments(ctx, project.value, draft.value, settings.settings['safety.ladder']))
      cancelEdit();
  } finally {
    saving = false;
  }
}

/** The empty state's way in: the overview closes, so the folder picker and its dialog aren't behind it. */
function openFolder(): void {
  close();
  void openFolderAsProject(ctx);
}

async function remove(): Promise<void> {
  if (removing || !project.value) return;
  removing = true;
  try {
    await removeProject(ctx, project.value);
  } finally {
    removing = false;
  }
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
      <!-- minmax(0, 1fr) here and in the detail: a long folder path never widens a column past the dialog. -->
      <div class="grid min-h-0 grid-cols-[12rem_minmax(0,1fr)] gap-4">
        <nav
          class="border-line min-h-0 overflow-auto border-r pr-2"
          :aria-label="t('projects.overview.list')"
        >
          <ul class="grid gap-0.5">
            <li v-for="item in store.projects" :key="item.id">
              <CommonButton
                variant="ghost"
                size="sm"
                class="w-full justify-start"
                :class="
                  item.id === ui.overview ? 'bg-accent-soft text-text ring-accent-ring ring-1' : 'text-text-2'
                "
                :aria-current="item.id === ui.overview ? 'page' : undefined"
                :title="item.rootPath"
                :data-testid="`projects.overview.project.${item.id}`"
                @click="choose(item.id)"
              >
                <span class="truncate" translate="no">{{ item.name }}</span>
              </CommonButton>
            </li>
          </ul>
        </nav>
        <div
          v-if="project"
          class="grid min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr] gap-3"
          data-testid="projects.overview.detail"
        >
          <header class="flex items-start gap-2">
            <div class="min-w-0 flex-1">
              <h2
                class="text-screen truncate font-semibold"
                translate="no"
                data-testid="projects.overview.name"
              >
                {{ project.name }}
              </h2>
              <p class="text-text-2 truncate font-mono text-xs" :title="project.rootPath" translate="no">
                {{ project.rootPath }}
              </p>
            </div>
            <CommonButton size="sm" variant="ghost" data-testid="projects.overview.remove" @click="remove">
              <Trash2 class="size-3.5" />{{ t('projects.overview.remove') }}
            </CommonButton>
          </header>

          <CommonTabs
            :model-value="ui.tab"
            class="flex min-h-0 flex-col"
            @update:model-value="(tab) => (ui.tab = tab === 'timeline' ? 'timeline' : 'overview')"
          >
            <CommonTabsList class="self-start">
              <CommonTabsTrigger value="overview" data-testid="projects.overview.tab.overview">{{
                t('projects.overview.tab.overview')
              }}</CommonTabsTrigger>
              <CommonTabsTrigger value="timeline" data-testid="projects.overview.tab.timeline">{{
                t('projects.overview.tab.timeline')
              }}</CommonTabsTrigger>
            </CommonTabsList>
            <CommonTabsContent value="overview" class="grid min-h-0 content-start gap-4 overflow-auto pr-1">
              <div
                v-if="project.missing"
                role="alert"
                class="bg-danger-soft text-danger border-line grid gap-1 rounded-xl border px-3 py-2 text-sm"
                data-tone="danger"
                data-testid="projects.overview.missing"
              >
                <p class="font-medium">{{ t('projects.overview.missingTitle') }}</p>
                <div class="flex items-center gap-2">
                  <span class="flex-1 text-xs">{{ t('projects.overview.missingBody') }}</span>
                  <CommonButton
                    size="sm"
                    variant="outline"
                    data-testid="projects.overview.locate"
                    @click="locateFolder(ctx, project.id)"
                  >
                    <FolderSearch class="size-3.5" />{{ t('projects.overview.locate') }}
                  </CommonButton>
                </div>
              </div>

              <FileStateBanner :project="project" />
              <DetectedFacts :facts="project.detected" />
              <div
                v-if="envSuggestion"
                class="flex items-center gap-2 text-xs"
                data-testid="projects.overview.envSuggestion"
              >
                <span class="text-text-2">{{ t('projects.overview.envSuggestion') }}</span>
                <code class="min-w-0 truncate">{{ envSuggestion }}</code>
                <CommonTooltipProvider :delay-duration="400">
                  <CommonTooltip>
                    <CommonTooltipTrigger as-child>
                      <CommonButton
                        size="icon-xs"
                        variant="ghost"
                        :aria-label="t('projects.overview.copySuggestion')"
                        data-testid="projects.overview.copySuggestion"
                        @click="copySuggestion"
                      >
                        <Copy class="size-3" />
                      </CommonButton>
                    </CommonTooltipTrigger>
                    <CommonTooltipContent data-testid="projects.overview.copySuggestion.tooltip">{{
                      t('projects.overview.copySuggestionTip')
                    }}</CommonTooltipContent>
                  </CommonTooltip>
                </CommonTooltipProvider>
              </div>

              <section class="grid gap-2">
                <header class="flex items-center gap-2">
                  <h3 class="text-text flex-1 text-sm font-semibold">
                    {{ t('projects.environments.title') }}
                  </h3>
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
                  <EnvironmentsEditor
                    v-model="draft"
                    :saved="project.environments"
                    :ladder="settings.settings['safety.ladder']"
                  />
                  <div class="flex items-center justify-end gap-2">
                    <p
                      v-if="saveBlocked"
                      class="text-text-2 me-auto text-xs"
                      data-testid="projects.environments.saveBlocked"
                    >
                      {{ saveBlocked }}
                    </p>
                    <CommonButton
                      size="sm"
                      variant="outline"
                      data-testid="projects.environments.cancel"
                      @click="cancelEdit"
                      >{{ t('projects.action.cancel') }}</CommonButton
                    >
                    <CommonButton
                      size="sm"
                      :disabled-reason="saveBlocked"
                      data-testid="projects.environments.save"
                      @click="save"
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
            </CommonTabsContent>
            <CommonTabsContent value="timeline" class="min-h-0 overflow-auto pr-1">
              <TimelineTab :project="project" />
            </CommonTabsContent>
          </CommonTabs>
        </div>
        <div
          v-else
          class="grid content-start justify-items-start gap-3"
          data-testid="projects.overview.empty"
        >
          <p class="text-text-2 text-sm">{{ t('projects.overview.empty') }}</p>
          <CommonButton size="sm" data-testid="projects.overview.empty.open" @click="openFolder">
            <FolderOpen class="size-3.5" aria-hidden="true" />{{ t('projects.command.open') }}
          </CommonButton>
        </div>
      </div>
    </CommonDialogContent>
  </CommonDialog>
</template>
