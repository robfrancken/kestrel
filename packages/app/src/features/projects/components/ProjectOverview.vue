<script setup lang="ts">
import type { Project, ProjectEnvironment } from '@suite/contracts';
import {
  CommonButton,
  CommonDropdownMenuItem,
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
import TimelineTab from './TimelineTab.vue';

// One Project on the Projects page (suite integration §5.3; UI design pass, UI-9, board ProjPage): "← All projects",
// its name, its folder and where its environments live as a sentence, Edit environments as the main action and the
// rest in ···. At most one notice: a missing folder, an unreadable project file, else the database the folder's .env
// names. Then one section per environment, or their editor, and what detection found under "More". Its timeline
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

/** Where the environments live, as the status sentence's end. */
const folder = computed(() => {
  const params = { path: props.project.rootPath, count: props.project.environments.length };
  const state =
    props.project.fileState === 'ok' ? 'shared' : props.project.fileState === 'absent' ? 'local' : 'plain';
  return t(`projects.page.folder.${state}`, params, params.count);
});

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
      <template #title>{{ t('projects.overview.tab.timeline') }}</template>
      <template #status>
        <p class="text-text-2 m-0 text-[15px]">{{ t('projects.timeline.local') }}</p>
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
      <template #title>
        <span translate="no" data-testid="projects.overview.name">{{ project.name }}</span>
      </template>
      <template #status>
        <p
          class="text-text-2 m-0 text-[15px] break-words"
          :data-file-state="project.fileState"
          data-testid="projects.overview.folder"
        >
          {{ folder }}
        </p>
      </template>
      <template v-if="draft === null" #actions>
        <CommonButton data-testid="projects.overview.editEnvironments" @click="editEnvironments">{{
          t('projects.page.editEnvironments')
        }}</CommonButton>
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
      <code class="break-all" translate="no">{{ envSuggestion }}</code>
      <template #action>
        <CommonButton
          size="sm"
          variant="outline"
          data-testid="projects.overview.copySuggestion"
          @click="copySuggestion"
          >{{ t('projects.overview.copySuggestion') }}</CommonButton
        >
      </template>
    </CommonNotice>

    <section v-if="draft !== null" class="grid gap-3" :aria-label="t('projects.environments.title')">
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
    </section>
    <template v-else>
      <EnvironmentSection
        v-for="environment in project.environments"
        :key="environment.key"
        :project="project"
        :environment="environment"
      />
    </template>

    <CommonMoreFold :label="t('projects.page.detected')" data-testid="projects.overview.detected">
      <DetectedFacts :facts="project.detected" />
    </CommonMoreFold>
  </div>
</template>
