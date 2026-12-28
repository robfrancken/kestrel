<script setup lang="ts">
import type { Project, ProjectEnvironment } from '@suite/contracts';
import { Check, Folder, Share2 } from '@lucide/vue';
import {
  CommonBadge,
  CommonChip,
  CommonButton,
  CommonDropdownMenuItem,
  CommonIconTile,
  CommonMoreFold,
  CommonNotice,
  CommonPageHeader,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { attempt, locateFolder, removeProject, saveEnvironments } from '../composables/actions';
import { environmentsValid } from '../composables/environments';
import { showAllProjects } from '../composables/page';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import DetectedFacts from './DetectedFacts.vue';
import EnvironmentSection from './EnvironmentSection.vue';
import EnvironmentsEditor from './EnvironmentsEditor.vue';
import ProjectTimelineCard from './ProjectTimelineCard.vue';
import TimelineTab from './TimelineTab.vue';

// One Project on the Projects page (suite integration §5.3; board ProjPage v2): "← All projects", a folder tile, its
// name, its folder in mono with how many environments it has and where they live as badges, Edit environments as the
// main action and the rest in ···. At most one notice: a missing folder, an unreadable project file, else the database
// the folder's .env names. Then one card per environment, or their editor, the Timeline card, and what detection found
// under "More". Its timeline
// (suite principles §6) is a view of the same page, with the Project as its way back.
const props = defineProps<{ project: Project }>();
const ctx = useShell();
const settings = useSettingsStore();
const { t } = useI18n();
const store = useProjectsStore();
const ui = useProjectsUiStore();
const draft = shallowRef<ProjectEnvironment[] | null>(null);

// Opening on the editor (Edit environments…) starts a draft; leaving it drops it.
watch(
  () => ui.editingEnvironments,
  (editing) => {
    draft.value = editing ? structuredClone(props.project.environments) : null;
  },
  { immediate: true },
);

const editEnvironments = (): void => void (ui.editingEnvironments = true);
const cancelEdit = (): void => void (ui.editingEnvironments = false);

/** Where the environments live, as a badge: shared through the project file, or kept on this computer. */
const where = computed(() =>
  props.project.fileState === 'ok'
    ? t('projects.page.where.shared')
    : props.project.fileState === 'absent'
      ? t('projects.page.where.local')
      : null,
);

const envSuggestion = computed(() => {
  const db = props.project.detected.envDatabase;
  if (!db) return null;
  const at = [db.host, db.port].filter((part) => part !== null).join(':');
  return [db.driver, at && `${db.username ? `${db.username}@` : ''}${at}`, db.database]
    .filter(Boolean)
    .join(' · ');
});

async function copySuggestion(): Promise<void> {
  if (envSuggestion.value) await ctx.platform.clipboard.writeText(envSuggestion.value);
}

// 2.84.0 (workflow 5): {applet.database}'s new-connection form, filled from this Project's `.env` by the core, through
// the hand-off (features never import each other); there while that applet is.
const ADD_FROM_ENV = 'database.createConnectionFromEnv';
const canAddFromEnv = computed(() => ctx.commands.exists(ADD_FROM_ENV));
function addFromEnv(): void {
  void ctx.commands
    .execute(ADD_FROM_ENV, { projectId: props.project.id, payload: {} })
    .catch(() => undefined);
}

const fileError = computed(() => {
  const error = props.project.fileError;
  if (!error) return '';
  return error.line != null
    ? t('projects.file.errorAtLine', { line: error.line, message: error.message })
    : error.message;
});

const writeFile = (): Promise<unknown> =>
  attempt(ctx, 'projects.error.writeFile', async () => {
    await ctx.core.projects.writeFile({ projectId: props.project.id });
    await store.refresh(ctx.core);
  });

/** Save's reason when it's off (UI clarity, pass 2); null while it's on. */
const saveBlocked = computed((): string | null => {
  if (draft.value === null) return null;
  if (draft.value.length === 0) return t('projects.environments.saveNone');
  return environmentsValid(draft.value) ? null : t('projects.environments.saveUnnamed');
});

// Set before the first await: Save and Delete ask first, so a double press would otherwise ask, and act, twice.
let saving = false;
let removing = false;

async function save(): Promise<void> {
  if (saving || !draft.value) return;
  saving = true;
  try {
    if (await saveEnvironments(ctx, props.project, draft.value, settings.settings['safety.ladder']))
      cancelEdit();
  } finally {
    saving = false;
  }
}

async function remove(): Promise<void> {
  if (removing) return;
  removing = true;
  try {
    await removeProject(ctx, props.project);
  } finally {
    removing = false;
  }
}

function showTimeline(): void {
  cancelEdit();
  ui.timelineFilter = {};
  ui.tab = 'timeline';
}
</script>

<template>
  <div v-if="ui.tab === 'timeline'" class="flex flex-col gap-7" data-testid="projects.overview.detail">
    <CommonPageHeader :menu-label="t('projects.page.more', { name: project.name })">
      <template #breadcrumb>
        <CommonButton
          variant="link"
          class="text-text-2 h-auto p-0 text-xs"
          data-testid="projects.page.backToProject"
          @click="ui.tab = 'overview'"
          >{{ t('projects.page.back', { name: project.name }) }}</CommonButton
        >
      </template>
      <template #title>
        <span class="text-[calc(var(--suite-ui-font-size)*22/14)]">{{
          t('projects.overview.tab.timeline')
        }}</span>
      </template>
      <template #status>
        <p class="text-text-2 m-0 mt-1 flex flex-wrap items-center gap-2 text-sm">
          <CommonChip translate="no">{{ project.name }}</CommonChip>
          {{ t('projects.timeline.local') }}
        </p>
      </template>
    </CommonPageHeader>
    <TimelineTab :project="project" />
  </div>

  <div v-else class="flex flex-col gap-7" data-testid="projects.overview.detail">
    <CommonPageHeader
      :menu-label="t('projects.page.more', { name: project.name })"
      data-testid="projects.page.header"
    >
      <template #breadcrumb>
        <CommonButton
          variant="link"
          class="text-text-2 h-auto p-0 text-xs"
          data-testid="projects.page.allProjects"
          @click="showAllProjects(ctx.pages)"
          >{{ t('projects.page.allProjects') }}</CommonButton
        >
      </template>
      <template #lead>
        <CommonIconTile :size="44"><Folder aria-hidden="true" /></CommonIconTile>
      </template>
      <template #title>
        <span
          class="text-[calc(var(--suite-ui-font-size)*22/14)]"
          translate="no"
          data-testid="projects.overview.name"
          >{{ project.name }}</span
        >
      </template>
      <template #status>
        <div
          class="text-text-2 mt-1 flex flex-wrap items-center gap-2 text-xs"
          :data-file-state="project.fileState"
          data-testid="projects.overview.folder"
        >
          <Folder class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
          <span class="font-mono break-all" translate="no">{{ project.rootPath }}</span>
          <CommonBadge tone="neutral" :dot="false">{{
            t('projects.page.environments', project.environments.length)
          }}</CommonBadge>
          <CommonBadge v-if="where" tone="info" :dot="false" data-testid="projects.overview.where">{{
            where
          }}</CommonBadge>
        </div>
      </template>
      <template v-if="draft === null" #actions>
        <CommonButton data-testid="projects.overview.editEnvironments" @click="editEnvironments">{{
          t('projects.page.editEnvironments')
        }}</CommonButton>
      </template>
      <template v-else #actions>
        <CommonButton variant="secondary" data-testid="projects.environments.cancel" @click="cancelEdit">{{
          t('projects.action.cancel')
        }}</CommonButton>
        <CommonButton :disabled-reason="saveBlocked" data-testid="projects.environments.save" @click="save">
          <Check aria-hidden="true" />{{ t('projects.action.save') }}
        </CommonButton>
      </template>
      <template #menu>
        <CommonDropdownMenuItem data-testid="projects.overview.timeline" @select="showTimeline">{{
          t('projects.overview.tab.timeline')
        }}</CommonDropdownMenuItem>
        <CommonDropdownMenuItem
          v-if="project.fileState === 'absent' && !project.missing"
          class="max-w-72 flex-col items-start gap-0.5"
          data-testid="projects.file.save"
          @select="writeFile"
        >
          <span>{{ t('projects.file.save') }}</span>
          <span class="text-text-2 text-xs whitespace-normal" data-testid="projects.file.saveHint">{{
            t('projects.file.saveHint')
          }}</span>
        </CommonDropdownMenuItem>
        <CommonDropdownMenuItem data-testid="projects.overview.remove" @select="remove">{{
          t('projects.overview.remove')
        }}</CommonDropdownMenuItem>
      </template>
    </CommonPageHeader>

    <CommonNotice v-if="project.missing" tone="failed" data-testid="projects.overview.missing">
      {{ t('projects.overview.missingBody') }}
      <template #action>
        <CommonButton
          size="sm"
          variant="outline"
          data-testid="projects.overview.locate"
          @click="locateFolder(ctx, project.id)"
          >{{ t('projects.overview.locate') }}</CommonButton
        >
      </template>
    </CommonNotice>
    <CommonNotice
      v-else-if="project.fileState === 'invalid'"
      tone="failed"
      data-testid="projects.file.invalid"
    >
      {{ t('projects.page.invalid') }}
      <span data-testid="projects.file.error">{{ fileError }}</span>
    </CommonNotice>
    <CommonNotice v-else-if="envSuggestion" data-testid="projects.overview.envSuggestion">
      {{ t('projects.page.envDatabase') }}
      <code class="break-words" translate="no">{{ envSuggestion }}</code>
      <template #action>
        <span class="flex flex-wrap items-center gap-2">
          <CommonButton
            v-if="canAddFromEnv"
            size="sm"
            variant="outline"
            data-testid="projects.overview.addConnection"
            @click="addFromEnv"
            >{{ t('projects.overview.addConnection') }}</CommonButton
          >
          <CommonButton
            size="sm"
            variant="outline"
            data-testid="projects.overview.copySuggestion"
            @click="copySuggestion"
            >{{ t('projects.overview.copySuggestion') }}</CommonButton
          >
        </span>
      </template>
    </CommonNotice>

    <section v-if="draft !== null" class="grid gap-3" :aria-label="t('projects.environments.title')">
      <EnvironmentsEditor
        v-model="draft"
        :saved="project.environments"
        :ladder="settings.settings['safety.ladder']"
      />
      <p v-if="saveBlocked" class="text-text-2 text-xs" data-testid="projects.environments.saveBlocked">
        {{ saveBlocked }}
      </p>
      <p
        v-if="project.fileState !== 'absent'"
        class="bg-info-soft text-info flex items-center gap-2 justify-self-start rounded-[10px] px-3 py-2 text-xs"
        data-testid="projects.environments.shared"
      >
        <Share2 class="size-3.5 shrink-0" aria-hidden="true" />
        {{ t('projects.environments.shared') }}
      </p>
    </section>
    <div v-else class="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
      <EnvironmentSection
        v-for="environment in project.environments"
        :key="environment.key"
        :project="project"
        :environment="environment"
      />
    </div>

    <ProjectTimelineCard v-if="draft === null" :project="project" @all="showTimeline" />

    <CommonMoreFold :label="t('projects.page.detected')" data-testid="projects.overview.detected">
      <DetectedFacts :facts="project.detected" />
    </CommonMoreFold>
  </div>
</template>
