<script setup lang="ts">
import { toSuiteError, type SiteDetection } from '@suite/contracts';
import { Check, Folder, Play } from '@lucide/vue';
import {
  CommonButton,
  CommonCard,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
  CommonListCard,
  CommonSpinner,
  CommonSwitch,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { useShell } from '#app/shell/use-shell';
import { pickSiteFolder } from '../composables/pick';
import { useProject } from '../composables/project';
import { commandLine, hostsSites, validName, withPhp } from '../composables/view';
import { useSitesStore, type CreateSiteParams } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';
import PhpPicker from './PhpPicker.vue';

// Add site (local sites design §11.1, SITES-1, SITES-7; UI design pass v2, board OutAdd): the folder (the active
// Project's when it has no site yet, a hand-off's, or one chosen with the folder dialog and its `project` grant), what
// detection found as small cards (the kind, PHP, Vite, the database), the name, the PHP and the processes ("Starts with
// the site", each with its switch); Add site, or Add and start, the main button. The site joins the active Project
// when it is that Project's folder.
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
/** A process's command line as the site will run it: with the PHP picked, not Automatic's (hunt 7 S2). */
const preview = (argv: readonly string[]): string =>
  commandLine(
    withPhp(
      argv,
      phpSetting.value,
      (store.runtimes?.php ?? []).map((runtime) => runtime.binary),
    ),
    null,
  );
/** The site that serves the chosen folder already, among the window's: a folder has one site (hunt 7 S8). */
const existing = computed(() =>
  rootPath.value === ''
    ? null
    : (store.sites.find(
        (site) => site.branch === null && trimmed(site.rootPath) === trimmed(rootPath.value),
      ) ?? null),
);
const valid = computed(
  () => detection.value !== null && existing.value === null && validName(name.value) && !saving.value,
);
// Why Add site and Add and start are off (UI clarity, pass 2), the first reason that holds: their tooltip says so.
const why = computed(() => {
  let submit: string | undefined;
  if (detection.value === null)
    submit = detecting.value ? t('sites.add.why.detecting') : t('sites.add.noFolder');
  else if (existing.value !== null) submit = t('sites.add.why.exists', { name: existing.value.name });
  else if (!validName(name.value)) submit = t('sites.add.why.noName');
  else if (saving.value) submit = t('sites.add.why.saving');
  const none = detection.value?.processes.length === 0 ? t('sites.add.why.noProcesses') : undefined;
  return { submit, start: submit ?? none };
});

/** What detection found, in one line: "Laravel · serves public · PHP ^8.3 · npm". */
/** What detection found, one card each (UI design pass v2, board OutAdd): the kind, PHP, Vite and the database. */
const foundCards = computed(() => {
  const d = detection.value;
  if (d === null) return [];
  const cards: {
    id: string;
    title: string;
    detail: string | null;
  }[] = [
    {
      id: 'kind',
      title: t(`sites.kind.${d.kind}`),
      detail: d.docroot ? t('sites.add.docroot', { docroot: d.docroot }) : d.packageManager,
    },
  ];
  // "PHP ^8.3 · from composer.json", as board OutAdd draws it: a plain PHP folder's kind is "PHP" too.
  if (d.phpConstraint)
    cards.push({
      id: 'php',
      title: t('sites.add.phpFound', { constraint: d.phpConstraint }),
      detail: t('sites.add.phpFrom'),
    });
  if (d.vite)
    cards.push({
      id: 'vite',
      title: t('sites.add.viteFound'),
      detail: d.devScript,
    });
  if (d.database)
    cards.push({
      id: 'database',
      title: d.database.driver,
      detail: [d.database.host, d.database.port].filter((part) => part !== null).join(':') || null,
    });
  return cards;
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

/** Shows the site that already serves the folder, in place of adding a second one. */
function openExisting(): void {
  if (existing.value === null) return;
  ui.select(existing.value.id);
  close();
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
    <CommonDialogContent v-if="open" class="sm:max-w-[760px]" data-testid="sites.add.dialog">
      <CommonDialogHeader class="flex-row items-start gap-3 text-left">
        <div class="grid min-w-0 gap-1">
          <CommonDialogTitle>{{ t('sites.add.title') }}</CommonDialogTitle>
          <CommonDialogDescription>{{ t('sites.add.description') }}</CommonDialogDescription>
        </div>
      </CommonDialogHeader>
      <form class="grid gap-4" @submit.prevent="submit(false)">
        <div class="grid gap-1">
          <CommonLabel for="sites-add-folder">{{ t('sites.add.folder') }}</CommonLabel>
          <div class="flex items-center gap-2">
            <span class="relative min-w-0 flex-1">
              <Folder
                class="text-text-3 pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
                aria-hidden="true"
              />
              <CommonInput
                id="sites-add-folder"
                size="form"
                :model-value="rootPath"
                readonly
                class="pl-9 font-mono placeholder:font-sans"
                :placeholder="t('sites.add.noFolder')"
                data-testid="sites.add.folder"
              />
            </span>
            <CommonButton
              type="button"
              size="sm"
              variant="outline"
              class="h-auto shrink-0 self-stretch"
              data-testid="sites.add.chooseFolder"
              @click="chooseFolder"
              >{{ t('sites.add.chooseFolder') }}</CommonButton
            >
          </div>
          <p v-if="problem" class="text-danger text-xs" role="alert" data-testid="sites.add.problem">
            {{ problem }}
          </p>
          <div
            v-else-if="existing"
            class="flex flex-wrap items-center gap-2 text-xs"
            role="alert"
            data-testid="sites.add.existing"
          >
            <span class="text-text-2 min-w-0 flex-1">{{
              t('sites.add.existing', { name: existing.name })
            }}</span>
            <CommonButton
              type="button"
              size="xs"
              variant="outline"
              data-testid="sites.add.existing.open"
              @click="openExisting"
              >{{ t('sites.add.openExisting', { name: existing.name }) }}</CommonButton
            >
          </div>
        </div>
        <p v-if="detecting" class="text-text-3 flex items-center gap-2 text-xs" role="status">
          <CommonSpinner class="size-3.5" aria-hidden="true" />
          {{ t('sites.add.detecting') }}
        </p>
        <template v-if="detection">
          <section class="grid gap-2" aria-labelledby="sites-add-found">
            <h3 id="sites-add-found" class="text-sm font-medium">
              {{ t('sites.add.foundTitle') }}
            </h3>
            <ul class="grid gap-2 sm:grid-cols-3" data-testid="sites.add.kind">
              <li v-for="card in foundCards" :key="card.id" :data-testid="`sites.add.found.${card.id}`">
                <CommonCard class="flex-row items-center gap-3 px-3.5 py-3">
                  <span class="grid min-w-0 flex-1">
                    <span class="text-text truncate text-sm font-medium">{{ card.title }}</span>
                    <span v-if="card.detail" class="text-text-3 truncate text-xs">{{ card.detail }}</span>
                  </span>
                  <Check class="text-success size-4 shrink-0" aria-hidden="true" />
                </CommonCard>
              </li>
            </ul>
          </section>
          <div class="grid gap-1">
            <CommonLabel for="sites-add-name">{{ t('sites.add.name') }}</CommonLabel>
            <CommonInput
              id="sites-add-name"
              v-model="name"
              size="form"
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
          <CommonListCard :title="t('sites.add.processes')">
            <p
              v-if="detection.processes.length === 0"
              class="text-text-2 px-3 text-xs"
              data-testid="sites.add.noProcesses"
            >
              {{ t('sites.add.noProcesses') }}
            </p>
            <ul class="divide-line-faint grid divide-y px-3">
              <li
                v-for="process in detection.processes"
                :key="process.key"
                class="flex min-w-0 items-center gap-3 py-2"
              >
                <CommonLabel :for="`sites-add-process-${process.key}`" class="block w-24 shrink-0 truncate">{{
                  process.key
                }}</CommonLabel>
                <code
                  class="text-text-3 min-w-0 flex-1 truncate font-mono text-xs"
                  :title="preview(process.argv)"
                  :data-testid="`sites.add.process.${process.key}.command`"
                  >{{ preview(process.argv) }}</code
                >
                <CommonSwitch
                  :id="`sites-add-process-${process.key}`"
                  :model-value="enabled[process.key] ?? process.enabled"
                  :data-testid="`sites.add.process.${process.key}`"
                  @update:model-value="(on: boolean) => (enabled = { ...enabled, [process.key]: on })"
                />
              </li>
            </ul>
          </CommonListCard>
        </template>
      </form>
      <CommonDialogFooter>
        <CommonButton variant="secondary" data-testid="sites.add.cancel" @click="close">{{
          t('sites.add.cancel')
        }}</CommonButton>
        <CommonButton
          variant="outline"
          :disabled-reason="why.submit"
          data-testid="sites.add.submit"
          @click="submit(false)"
          >{{ t('sites.add.submit') }}</CommonButton
        >
        <CommonButton
          :disabled-reason="why.start"
          data-testid="sites.add.submitAndStart"
          @click="submit(true)"
        >
          <Play class="size-3.5" aria-hidden="true" />
          {{ t('sites.add.submitAndStart') }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
