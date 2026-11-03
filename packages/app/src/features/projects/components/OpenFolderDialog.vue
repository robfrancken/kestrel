<script setup lang="ts">
import { toSuiteError, type ProjectEnvironment, type ProjectFacts, type SuiteError } from '@suite/contracts';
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
} from '@suite/ui-kit';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { environmentsValid } from '../composables/environments';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import DetectedFacts from './DetectedFacts.vue';
import EnvironmentsEditor from './EnvironmentsEditor.vue';

// "Open folder as Project…" (suite integration §5.1): what the folder looks like (projects.detect), then a name and
// environments, then projects.create. A folder with a project file brings its own environments: detect doesn't say
// whether there is one, so the hint covers both cases and a toast says when the file's won (UI clarity audit 2, item 36).
const props = defineProps<{ rootPath: string }>();
const ctx = useShell();
const { t } = useI18n();
const store = useProjectsStore();
const ui = useProjectsUiStore();
const facts = shallowRef<ProjectFacts | null>(null);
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
/** The toast's left-out line, only when the user changed the default environments (review of #568). */
const typedLeftOut = (): string => {
  const [only, ...rest] = environments.value;
  const untouched =
    rest.length === 0 &&
    only?.key === DEFAULT_ENVIRONMENT.key &&
    only.name === DEFAULT_ENVIRONMENT.name &&
    only.tag === DEFAULT_ENVIRONMENT.tag;
  return untouched ? '' : ` ${t('projects.openFolder.typedLeftOut')}`;
};
const valid = computed(() => name.value.trim() !== '' && environmentsValid(environments.value));
/** Create's reason when it's off (UI clarity, pass 2): the first thing missing; null while it's on. */
const createBlocked = computed((): string | null => {
  if (busy.value) return t('projects.openFolder.creating');
  if (name.value.trim() === '') return t('projects.openFolder.nameNeeded');
  if (environments.value.length === 0) return t('projects.environments.saveNone');
  return environmentsValid(environments.value) ? null : t('projects.environments.saveUnnamed');
});

onMounted(async () => {
  try {
    facts.value = await ctx.core.projects.detect({ rootPath: props.rootPath });
  } catch (cause) {
    error.value = toSuiteError(cause);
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
        title: t('projects.openFolder.fromFile'),
        description:
          t('projects.openFolder.fromFileHelp', {
            names: project.environments.map((e) => e.name).join(', '),
          }) + typedLeftOut(),
      });
    else
      ctx.toasts.show({
        kind: 'warning',
        title: t('projects.file.invalid'),
        description: t('projects.openFolder.invalidFileHelp') + typedLeftOut(),
      });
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
      <form class="grid gap-4" @submit.prevent="valid && !busy && create()">
        <div class="grid gap-1.5">
          <CommonLabel for="projects-open-folder-name">{{ t('projects.openFolder.name') }}</CommonLabel>
          <CommonInput id="projects-open-folder-name" v-model="name" data-testid="projects.openFolder.name" />
        </div>
        <DetectedFacts v-if="facts" :facts="facts" />
        <div class="grid gap-1.5">
          <span class="text-text text-sm font-semibold">{{ t('projects.environments.title') }}</span>
          <p class="text-text-2 text-xs" data-testid="projects.openFolder.environmentsHint">
            {{ t('projects.openFolder.environmentsHint') }}
          </p>
          <EnvironmentsEditor v-model="environments" />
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
        <CommonButton variant="outline" data-testid="projects.openFolder.cancel" @click="close">{{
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
