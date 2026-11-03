<script setup lang="ts">
import { toSuiteError, type SiteDetection } from '@suite/contracts';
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
  CommonSpinner,
  CommonSwitch,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { useShell } from '#app/shell/use-shell';
import { pickSiteFolder } from '../composables/pick';
import { useProject } from '../composables/project';
import { commandLine, hostsSites, validName } from '../composables/view';
import { useSitesStore, type CreateSiteParams } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';
import PhpPicker from './PhpPicker.vue';

// Add site (local sites design §11.1, SITES-1, SITES-7): the folder (the active Project's when it has no site yet, a
// hand-off's, or one chosen with the folder dialog and its `project` grant), what detection found, the name, the PHP
// and the processes; Add site, or Add and start. The site joins the active Project when it is that Project's folder.
const { t } = useI18n();
const ctx = useShell();
const workspace = useWorkspaceStore();
const store = useSitesStore();
const ui = useManagerUiStore();
const project = useProject(() => store.projectId);

const rootPath = shallowRef('');
const detection = shallowRef<SiteDetection | null>(null);
const detecting = shallowRef(false);
const problem = shallowRef<string | null>(null);
const name = shallowRef('');
const nameTouched = shallowRef(false);
const phpSetting = shallowRef('');
const enabled = shallowRef<Record<string, boolean>>({});
const saving = shallowRef(false);

const open = computed(() => ui.addDialog !== null);
const trimmed = (path: string): string => path.replace(/[\\/]+$/, '');
const projectHasSite = computed(
  () =>
    project.value !== null && store.sites.some((s) => s.projectId === project.value?.id && s.branch === null),
);
const inProject = computed(
  () =>
    project.value !== null &&
    rootPath.value !== '' &&
    trimmed(project.value.rootPath) === trimmed(rootPath.value),
);
const usesPhp = computed(() => detection.value?.kind === 'laravel' || detection.value?.kind === 'php');
const valid = computed(() => detection.value !== null && validName(name.value) && !saving.value);
// Why Add site and Add and start are off (UI clarity, pass 2), the first reason that holds: their tooltip says so.
const why = computed(() => {
  let submit: string | undefined;
  if (detection.value === null)
    submit = detecting.value ? t('sites.add.why.detecting') : t('sites.add.noFolder');
  else if (!validName(name.value)) submit = t('sites.add.why.noName');
  else if (saving.value) submit = t('sites.add.why.saving');
  const none = detection.value?.processes.length === 0 ? t('sites.add.why.noProcesses') : undefined;
  return { submit, start: submit ?? none };
});

/** What detection found, in one line: "Laravel · serves public · PHP ^8.3 · npm". */
const found = computed(() => {
  const d = detection.value;
  if (d === null) return '';
  return [
    t(`sites.kind.${d.kind}`),
    d.docroot ? t('sites.add.docroot', { docroot: d.docroot }) : null,
    d.phpConstraint ? t('sites.add.constraint', { constraint: d.phpConstraint }) : null,
    d.packageManager,
  ]
    .filter((part): part is string => part !== null)
    .join(` ${t('sites.header.separator')} `);
});

/** The folder's last name, as the core names a site by default. */
const folderName = (path: string): string => trimmed(path).split(/[\\/]/).pop() ?? '';

/** The active Project's folder while that Project has no site yet; '' otherwise. */
const projectFolder = (): string => (project.value && !projectHasSite.value ? project.value.rootPath : '');

// Detection reads files only. It runs on every open and every pick, so a folder macOS refused to read (its privacy
// prompt) can be read again; a newer folder wins over a slower older one.
let asked = 0;
async function detect(path: string): Promise<void> {
  const mine = (asked += 1);
  rootPath.value = path;
  detection.value = null;
  problem.value = null;
  detecting.value = path !== '';
  if (!nameTouched.value) name.value = folderName(path);
  if (path === '') return;
  try {
    const found = await ctx.core.sites.detect({ rootPath: path });
    if (mine !== asked) return;
    detection.value = found;
    enabled.value = Object.fromEntries(found.processes.map((process) => [process.key, process.enabled]));
  } catch (error) {
    if (mine === asked) problem.value = toSuiteError(error).message;
  } finally {
    if (mine === asked) detecting.value = false;
  }
}

// Each opening starts afresh, from the hand-off's folder, else the active Project's while it has no site.
watch(
  () => ui.addDialog,
  (dialog) => {
    if (dialog === null) return;
    nameTouched.value = false;
    phpSetting.value = '';
    enabled.value = {};
    saving.value = false;
    if (store.runtimes === null) void store.loadRuntimes();
    void detect(dialog.rootPath ?? projectFolder());
  },
  { immediate: true },
);

// The active Project can load after the dialog opened without a folder: its folder fills the dialog then.
watch(project, () => {
  if (ui.addDialog?.rootPath === null && rootPath.value === '' && projectFolder() !== '')
    void detect(projectFolder());
});

async function chooseFolder(): Promise<void> {
  const picked = await pickSiteFolder(ctx);
  if (picked) await detect(picked);
}

function close(): void {
  ui.addDialog = null;
}

async function submit(andStart: boolean): Promise<void> {
  const found = detection.value;
  if (!found || !valid.value) return;
  const patches = Object.fromEntries(
    found.processes
      .filter((process) => enabled.value[process.key] !== process.enabled)
      .map((process) => [process.key, { enabled: enabled.value[process.key] ?? process.enabled }]),
  );
  const params: CreateSiteParams = { rootPath: rootPath.value, name: name.value.trim() };
  if (phpSetting.value !== '') params.phpSetting = phpSetting.value;
  if (Object.keys(patches).length > 0) params.processes = patches;
  if (inProject.value && project.value) {
    params.projectId = project.value.id;
    // The window's environment when a site may belong to it (§4.5), else the first local one, else the first
    // development or testing one: the core refuses staging and production.
    const environments = project.value.environments.filter((env) => hostsSites(env.tag));
    const key = workspace.activeProject?.environmentKey;
    const environment =
      environments.find((env) => env.key === key) ??
      environments.find((env) => env.tag === 'local') ??
      environments[0];
    if (environment) params.environmentKey = environment.key;
  }
  saving.value = true;
  const site = await store.create(params);
  saving.value = false;
  if (!site) return;
  close();
  ui.select(site.id);
  if (andStart) await store.start(site.id);
}
</script>

<template>
  <CommonDialog :open="open" @update:open="(next: boolean) => !next && close()">
    <CommonDialogContent v-if="open" class="sm:max-w-xl" data-testid="sites.add.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('sites.add.title') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('sites.add.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid gap-4" @submit.prevent="submit(false)">
        <div class="grid gap-1">
          <CommonLabel for="sites-add-folder">{{ t('sites.add.folder') }}</CommonLabel>
          <div class="flex items-center gap-2">
            <CommonInput
              id="sites-add-folder"
              :model-value="rootPath"
              readonly
              class="font-mono"
              :placeholder="t('sites.add.noFolder')"
              data-testid="sites.add.folder"
            />
            <CommonButton
              type="button"
              size="sm"
              variant="outline"
              class="shrink-0"
              data-testid="sites.add.chooseFolder"
              @click="chooseFolder"
              >{{ t('sites.add.chooseFolder') }}</CommonButton
            >
          </div>
          <p v-if="problem" class="text-danger text-xs" role="alert" data-testid="sites.add.problem">
            {{ problem }}
          </p>
        </div>
        <p v-if="detecting" class="text-text-3 flex items-center gap-2 text-xs" role="status">
          <CommonSpinner class="size-3.5" aria-hidden="true" />
          {{ t('sites.add.detecting') }}
        </p>
        <template v-if="detection">
          <p class="text-text-2 text-xs" data-testid="sites.add.kind">
            {{ t('sites.add.found', { what: found }) }}
          </p>
          <div class="grid gap-1">
            <CommonLabel for="sites-add-name">{{ t('sites.add.name') }}</CommonLabel>
            <CommonInput
              id="sites-add-name"
              v-model="name"
              maxlength="200"
              :aria-invalid="!validName(name) || undefined"
              data-testid="sites.add.name"
              @input="nameTouched = true"
            />
          </div>
          <div v-if="usesPhp" class="grid gap-1">
            <CommonLabel for="sites-add-php">{{ t('sites.add.php') }}</CommonLabel>
            <PhpPicker
              id="sites-add-php"
              v-model="phpSetting"
              test-id="sites.add.php"
              :runtimes="store.runtimes?.php ?? []"
              :automatic="null"
            />
          </div>
          <fieldset class="grid gap-2">
            <legend class="text-text-3 text-caption mb-1 font-medium tracking-wide uppercase">
              {{ t('sites.add.processes') }}
            </legend>
            <p
              v-if="detection.processes.length === 0"
              class="text-text-2 text-xs"
              data-testid="sites.add.noProcesses"
            >
              {{ t('sites.add.noProcesses') }}
            </p>
            <div
              v-for="process in detection.processes"
              :key="process.key"
              class="flex min-w-0 items-center gap-3"
            >
              <CommonSwitch
                :id="`sites-add-process-${process.key}`"
                :model-value="enabled[process.key] ?? process.enabled"
                :data-testid="`sites.add.process.${process.key}`"
                @update:model-value="(on: boolean) => (enabled = { ...enabled, [process.key]: on })"
              />
              <CommonLabel :for="`sites-add-process-${process.key}`" class="w-16 shrink-0">{{
                process.key
              }}</CommonLabel>
              <code
                class="text-text-3 min-w-0 truncate font-mono text-xs"
                :title="commandLine(process.argv, null)"
                >{{ commandLine(process.argv, null) }}</code
              >
            </div>
          </fieldset>
        </template>
      </form>
      <CommonDialogFooter>
        <CommonButton variant="ghost" data-testid="sites.add.cancel" @click="close">{{
          t('sites.add.cancel')
        }}</CommonButton>
        <CommonButton
          variant="outline"
          :disabled="!valid || detection?.processes.length === 0"
          :title="why.start"
          data-testid="sites.add.submitAndStart"
          @click="submit(true)"
          >{{ t('sites.add.submitAndStart') }}</CommonButton
        >
        <CommonButton
          :disabled="!valid"
          :title="why.submit"
          data-testid="sites.add.submit"
          @click="submit(false)"
          >{{ t('sites.add.submit') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
