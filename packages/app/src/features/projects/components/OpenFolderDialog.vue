<script setup lang="ts">
import {
  toSuiteError,
  type ProjectDetection,
  type ProjectEnvironment,
  type ProjectFileState,
  type SuiteError,
} from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
  CommonNotice,
} from '@suite/ui-kit';
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { PROJECT_FILE } from '#app/shared/project-file';
import { useShell } from '#app/shell/use-shell';
import { environmentsValid } from '../composables/environments';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import DetectedFacts from './DetectedFacts.vue';
import EnvironmentsEditor from './EnvironmentsEditor.vue';

// "Open folder as Project…" (suite integration §5.1): what the folder looks like (projects.detect), then a name and
// environments, then projects.create. A folder with a project file brings its own environments, so detect's fileState
// (2.52.0) decides what shows: the environments editor only without a file, else a line about the file. Create waits
// for the check. A core that doesn't say (or a failed detect) gets the editor and a hint that covers both cases.
const props = defineProps<{ rootPath: string }>();
const ctx = useShell();
const { t } = useI18n();
const store = useProjectsStore();
const ui = useProjectsUiStore();
const facts = shallowRef<ProjectDetection | null>(null);
/** The folder's project file: null until detect answers, and while the state is unknown. */
const fileState = shallowRef<ProjectFileState | null>(null);
const checking = shallowRef(true);
const error = shallowRef<SuiteError | null>(null);
const busy = shallowRef(false);
const name = shallowRef(
  props.rootPath
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() ?? '',
);
// The path line: its start, which truncates, and the folder name, which stays, so a long path elides its middle (the
// title shows all of it).
const pathMatch = /^(.*)([\\/][^\\/]+[\\/]*)$/.exec(props.rootPath);
const pathStart = pathMatch?.[1] ?? '';
const pathFolder = pathMatch?.[2] ?? props.rootPath;
const DEFAULT_ENVIRONMENT: ProjectEnvironment = {
  key: 'local',
  name: t('shell.environment.local'),
  tag: 'local',
};
const environments = shallowRef<ProjectEnvironment[]>([DEFAULT_ENVIRONMENT]);
/** The environments typed here are the Project's only when the folder has no project file. */
const editsEnvironments = computed(() => fileState.value !== 'ok' && fileState.value !== 'invalid');
/** Create's reason when it's off (UI clarity, pass 2): the first thing missing; null while it's on. */
const createBlocked = computed((): string | null => {
  if (busy.value) return t('projects.openFolder.creating');
  if (checking.value) return t('projects.openFolder.checking');
  if (name.value.trim() === '') return t('projects.openFolder.nameNeeded');
  if (environments.value.length === 0) return t('projects.environments.saveNone');
  return environmentsValid(environments.value) ? null : t('projects.environments.saveUnnamed');
});

// A new pick remounts the dialog (ProjectsOverlay keys it on the folder), so an answer that lands after this one is
// gone belongs to the old folder and is dropped.
let gone = false;
onBeforeUnmount(() => {
  gone = true;
});
onMounted(async () => {
  try {
    const detected = await ctx.core.projects.detect({ rootPath: props.rootPath });
    if (gone) return;
    facts.value = detected;
    fileState.value = detected.fileState ?? null;
  } catch (cause) {
    if (!gone) error.value = toSuiteError(cause);
  } finally {
    checking.value = false;
  }
});

const close = (): void => {
  ui.openFolder = null;
};

async function create(): Promise<void> {
  busy.value = true;
  error.value = null;
  try {
    let project = await ctx.core.projects.create({ rootPath: props.rootPath, name: name.value.trim() });
    // A project file is the source of environments; without one, the ones typed here are the Project's.
    if (project.fileState === 'absent')
      project = await ctx.core.projects.update({
        projectId: project.id,
        patch: { environments: environments.value },
      });
    else if (project.fileState === 'ok')
      ctx.toasts.show({
        kind: 'info',
        title: t('projects.openFolder.fromFile', {
          names: project.environments.map((e) => e.name).join(', '),
        }),
      });
    // An invalid file needs fixing: the dialog's notice said so before Create, and the Project overview shows what's
    // wrong (UI-14: not a toast).
    await store.refresh(ctx.core);
    store.select(project.id);
    close();
  } catch (cause) {
    error.value = toSuiteError(cause);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && close()">
    <CommonDialogContent class="sm:max-w-lg" data-testid="projects.openFolder">
      <!-- min-w-0: the dialog's grid column never widens to fit the path (a long one would push Create off screen). -->
      <CommonDialogHeader class="min-w-0">
        <CommonDialogTitle>{{ t('projects.openFolder.title') }}</CommonDialogTitle>
        <CommonDialogDescription
          class="text-text-2 flex justify-center sm:justify-start"
          :title="rootPath"
          data-testid="projects.openFolder.path"
          ><span class="truncate">{{ pathStart }}</span
          ><span class="max-w-full shrink-0 truncate">{{ pathFolder }}</span></CommonDialogDescription
        >
      </CommonDialogHeader>
      <form class="grid gap-4" @submit.prevent="createBlocked === null && create()">
        <div class="grid gap-1.5">
          <CommonLabel for="projects-open-folder-name">{{ t('projects.openFolder.name') }}</CommonLabel>
          <CommonInput
            id="projects-open-folder-name"
            v-model="name"
            size="form"
            data-testid="projects.openFolder.name"
          />
        </div>
        <DetectedFacts v-if="facts" :facts="facts" />
        <div v-if="!checking" class="grid gap-1.5">
          <span class="text-text text-sm font-semibold">{{ t('projects.environments.title') }}</span>
          <p
            v-if="!editsEnvironments && fileState === 'ok'"
            class="text-text-2 text-xs"
            data-testid="projects.openFolder.fileState"
          >
            {{ t('projects.openFolder.fileOk', { file: PROJECT_FILE }) }}
          </p>
          <CommonNotice v-else-if="!editsEnvironments" tone="needsYou">
            <span data-testid="projects.openFolder.fileState">{{
              t('projects.openFolder.fileInvalid', { file: PROJECT_FILE })
            }}</span>
          </CommonNotice>
          <template v-else>
            <p class="text-text-2 text-xs" data-testid="projects.openFolder.environmentsHint">
              {{
                t(
                  fileState === 'absent'
                    ? 'projects.openFolder.noFileHint'
                    : 'projects.openFolder.environmentsHint',
                )
              }}
            </p>
            <EnvironmentsEditor v-model="environments" />
          </template>
        </div>
        <ErrorBlock v-if="error" :error="error" :title="t('projects.error.create')" />
      </form>
      <CommonDialogFooter class="items-center">
        <p
          v-if="createBlocked"
          class="text-text-2 me-auto text-xs"
          data-testid="projects.openFolder.createBlocked"
        >
          {{ createBlocked }}
        </p>
        <CommonButton variant="secondary" data-testid="projects.openFolder.cancel" @click="close">{{
          t('projects.action.cancel')
        }}</CommonButton>
        <CommonButton
          :disabled-reason="createBlocked"
          data-testid="projects.openFolder.create"
          @click="create"
          >{{ t('projects.openFolder.create') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
