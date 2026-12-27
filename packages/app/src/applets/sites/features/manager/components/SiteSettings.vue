<script setup lang="ts">
import { SiteCommandSchema, type Project, type Site } from '@suite/contracts';
import {
  CommonButton,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSwitch,
} from '@suite/ui-kit';
import { X } from '@lucide/vue';
import { computed, onMounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { pickPhpBinary } from '../composables/pick';
import { argvText, parseArgv, personalRun } from '../composables/recipe-form';
import { hostsSites, validName, validPort } from '../composables/view';
import { useRecipeStore } from '../stores/recipe';
import { useSitesStore } from '../stores/sites';
import { useManagedStore } from '../stores/managed';
import { useManagerUiStore } from '../stores/ui';
import AddProcessForm from './AddProcessForm.vue';
import PhpPicker from './PhpPicker.vue';

// The Settings tab (local sites design §11.1): name, environment (only local, development or testing ones, §4.5), the
// PHP runtime (with Get PHP…, the runtimes panel: local sites Phase 3 plan §3.1), each process's switch and preferred port, the user's own processes (§10.1: added, edited and removed
// here, on this computer only, and run only after main's box approved their commands; a branch site runs its main
// site's recipe and has none), and Remove site, which forgets the record and touches no file. Each field saves on its
// own when it changes.
const props = defineProps<{ site: Site; project: Project | null }>();
const { t } = useI18n();
const ctx = useShell();
const store = useSitesStore();
const ui = useManagerUiStore();
const recipe = useRecipeStore();
const managed = useManagedStore();

const name = shallowRef(props.site.name);
watch(
  () => props.site.name,
  (saved) => (name.value = saved),
);
const ports = shallowRef<Record<string, string>>({});
watch(
  () => props.site.processes,
  (processes) => {
    ports.value = Object.fromEntries(
      processes.map((process) => [process.key, String(process.preferredPort ?? '')]),
    );
  },
  { immediate: true },
);

// A personal command as the user wrote it ({php} and {pm} unfilled): the lines main's box shows list it.
const commands = computed(() => (recipe.siteId === props.site.id ? (recipe.state?.commands ?? []) : []));
const personal = computed(() => props.site.processes.filter((process) => process.origin === 'personal'));
const runs = shallowRef<Record<string, string>>({});
const runErrors = shallowRef<Record<string, string>>({});
watch(
  () => JSON.stringify([personal.value, commands.value]),
  () => {
    runs.value = Object.fromEntries(
      personal.value.map((p) => [p.key, argvText(personalRun(commands.value, p.key) ?? p.argv)]),
    );
    runErrors.value = {};
  },
  { immediate: true },
);
const adding = shallowRef(false);
// The unknown kind's empty state asks for the form (ui.addProcess).
watch(
  () => ui.newProcessFor === props.site.id,
  (asked) => {
    if (!asked) return;
    adding.value = true;
    ui.newProcessFor = null;
  },
  { immediate: true },
);

const environments = computed(() => props.project?.environments.filter((env) => hostsSites(env.tag)) ?? []);
const settings = useSettingsStore();
/** The `.localhost` address the name sets, with the router's port as every other place shows it (hunt 7); none on 80. */
const address = computed(() => {
  const port = settings.settings['sites.routerPort'];
  return port === 80 ? `${props.site.slug}.localhost` : `${props.site.slug}.localhost:${port}`;
});
onMounted(() => {
  if (store.runtimes === null) void store.loadRuntimes();
});

async function saveName(): Promise<void> {
  const next = name.value.trim();
  if (!validName(next) || next === props.site.name) {
    name.value = props.site.name;
    return;
  }
  await store.update(props.site.id, { name: next });
}

async function savePort(key: string): Promise<void> {
  const port = validPort(ports.value[key] ?? '');
  const process = props.site.processes.find((p) => p.key === key);
  if (port === null || port === process?.preferredPort) return;
  await store.update(props.site.id, { processes: { [key]: { preferredPort: port } } });
}

/** Saves a personal process's command as typed, once it is a command the contract allows. */
async function saveRun(key: string): Promise<void> {
  const text = runs.value[key] ?? '';
  const argv = parseArgv(text);
  const problem =
    argv === null
      ? 'sites.recipe.invalid.quote'
      : SiteCommandSchema.safeParse(argv).success
        ? null
        : 'sites.recipe.invalid.run';
  runErrors.value = { ...runErrors.value, [key]: problem ?? '' };
  if (problem !== null || argv === null) return;
  if (argvText(argv) === argvText(personalRun(commands.value, key) ?? [])) return;
  if (await store.update(props.site.id, { processes: { [key]: { run: argv } } }))
    await recipe.load(props.site.id);
}

async function addProcess(process: { key: string; argv: string[]; port: boolean }): Promise<void> {
  const saved = await store.update(props.site.id, {
    processes: { [process.key]: { run: process.argv, port: process.port } },
  });
  if (!saved) return;
  adding.value = false;
  await recipe.load(props.site.id);
}

async function removeProcess(key: string): Promise<void> {
  if (await store.update(props.site.id, { processes: { [key]: { run: null } } }))
    await recipe.load(props.site.id);
}

async function choosePhp(): Promise<void> {
  const binary = await pickPhpBinary(ctx);
  if (binary) await store.update(props.site.id, { phpSetting: binary });
}

async function remove(): Promise<void> {
  const confirmed = await ctx.dialogs.confirm({
    title: t('sites.siteSettings.removeTitle', { name: props.site.name }),
    message: t('sites.siteSettings.removeMessage'),
    confirmLabel: t('sites.siteSettings.removeConfirm'),
    destructive: true,
  });
  if (confirmed && (await store.remove(props.site.id))) ui.chosenId = null;
}
</script>

<template>
  <form class="grid max-w-xl content-start gap-4 px-8 py-3" data-testid="sites.settings" @submit.prevent>
    <div class="grid gap-1">
      <CommonLabel for="sites-settings-name">{{ t('sites.siteSettings.name') }}</CommonLabel>
      <CommonInput
        id="sites-settings-name"
        v-model="name"
        size="form"
        maxlength="200"
        :aria-invalid="!validName(name) || undefined"
        aria-describedby="sites-settings-name-hint"
        data-testid="sites.settings.name"
        @change="saveName"
        @keydown.enter.prevent="saveName"
      />
      <p id="sites-settings-name-hint" class="text-text-3 text-xs" data-testid="sites.settings.name.hint">
        {{ t('sites.siteSettings.nameHint', { address }) }}
      </p>
    </div>
    <div v-if="site.projectId !== null && environments.length > 0" class="grid gap-1">
      <CommonLabel for="sites-settings-environment">{{ t('sites.siteSettings.environment') }}</CommonLabel>
      <CommonNativeSelect
        id="sites-settings-environment"
        size="form"
        :model-value="site.environmentKey ?? ''"
        class="w-full"
        data-testid="sites.settings.environment"
        @change="store.update(site.id, { environmentKey: ($event.target as HTMLSelectElement).value })"
      >
        <CommonNativeSelectOption v-for="env in environments" :key="env.key" :value="env.key">{{
          env.name
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <div v-if="site.kind === 'laravel' || site.kind === 'php'" class="grid gap-1">
      <CommonLabel for="sites-settings-php">{{ t('sites.siteSettings.php') }}</CommonLabel>
      <div class="flex items-center gap-2">
        <PhpPicker
          id="sites-settings-php"
          test-id="sites.settings.php"
          :model-value="site.php.setting"
          :runtimes="store.runtimes?.php ?? []"
          :automatic="site.php.setting === '' ? site.php.runtime : null"
          @update:model-value="(phpSetting) => store.update(site.id, { phpSetting })"
        />
        <CommonButton
          type="button"
          size="sm"
          variant="outline"
          class="h-auto shrink-0 self-stretch"
          data-testid="sites.settings.choosePhp"
          @click="choosePhp"
          >{{ t('sites.siteSettings.choosePhp') }}</CommonButton
        >
        <CommonButton
          type="button"
          size="sm"
          variant="ghost"
          class="shrink-0"
          data-testid="sites.settings.getPhp"
          @click="managed.show()"
          >{{ t('sites.siteSettings.getPhp') }}</CommonButton
        >
      </div>
    </div>
    <fieldset class="grid gap-2">
      <legend class="mb-1 text-sm font-medium">
        {{ t('sites.siteSettings.processes') }}
      </legend>
      <div v-for="process in site.processes" :key="process.key" class="grid gap-1">
        <!-- Every row as tall as one with a port field, so the rows keep one rhythm (UI polish 2026-12-24). -->
        <div class="flex min-h-8 items-center gap-3">
          <CommonSwitch
            :id="`sites-settings-enabled-${process.key}`"
            :model-value="process.enabled"
            :data-testid="`sites.settings.process.${process.key}.enabled`"
            @update:model-value="
              (enabled: boolean) => store.update(site.id, { processes: { [process.key]: { enabled } } })
            "
          />
          <CommonLabel :for="`sites-settings-enabled-${process.key}`" class="w-56 font-normal">{{
            t('sites.siteSettings.enabled', { key: process.key })
          }}</CommonLabel>
          <template v-if="process.preferredPort !== null">
            <label class="sr-only" :for="`sites-settings-port-${process.key}`">{{
              t('sites.siteSettings.port', { key: process.key })
            }}</label>
            <CommonInput
              :id="`sites-settings-port-${process.key}`"
              v-model="ports[process.key]"
              size="form"
              inputmode="numeric"
              class="w-24 font-mono tabular-nums"
              :aria-invalid="validPort(ports[process.key] ?? '') === null || undefined"
              :title="t('sites.siteSettings.portInvalid')"
              :data-testid="`sites.settings.process.${process.key}.port`"
              @change="savePort(process.key)"
            />
          </template>
        </div>
        <div v-if="process.origin === 'personal'" class="grid gap-0.5 pl-12">
          <div class="flex items-center gap-2">
            <label class="sr-only" :for="`sites-settings-run-${process.key}`">{{
              t('sites.siteSettings.run', { key: process.key })
            }}</label>
            <CommonInput
              :id="`sites-settings-run-${process.key}`"
              v-model="runs[process.key]"
              size="form"
              autocomplete="off"
              spellcheck="false"
              class="font-mono"
              :aria-invalid="runErrors[process.key] ? true : undefined"
              :data-testid="`sites.settings.process.${process.key}.run`"
              @change="saveRun(process.key)"
              @keydown.enter.prevent="saveRun(process.key)"
            />
            <CommonButton
              type="button"
              size="icon-sm"
              variant="ghost"
              :aria-label="t('sites.siteSettings.removeProcess', { key: process.key })"
              :title="t('sites.siteSettings.removeProcess', { key: process.key })"
              :data-testid="`sites.settings.process.${process.key}.remove`"
              @click="removeProcess(process.key)"
            >
              <X class="size-3.5" aria-hidden="true" />
            </CommonButton>
          </div>
          <p
            v-if="runErrors[process.key]"
            class="text-danger text-xs"
            :data-testid="`sites.settings.process.${process.key}.run.error`"
          >
            {{ t(runErrors[process.key] ?? '') }}
          </p>
        </div>
      </div>
      <AddProcessForm
        v-if="adding && site.branch === null"
        test-prefix="sites.settings"
        :taken="site.processes.map((process) => process.key)"
        @add="addProcess"
        @cancel="adding = false"
      />
      <CommonButton
        v-else-if="site.branch === null"
        type="button"
        size="sm"
        variant="outline"
        class="justify-self-start"
        data-testid="sites.settings.addProcess"
        @click="adding = true"
        >{{ t('sites.process.addTitle') }}</CommonButton
      >
      <p v-if="site.branch === null" class="text-text-3 text-xs">
        {{ t('sites.siteSettings.personalHint') }}
      </p>
    </fieldset>
    <div v-if="site.branch === null" class="border-line grid justify-items-start gap-1 border-t pt-4">
      <CommonButton
        type="button"
        size="sm"
        variant="destructive"
        data-testid="sites.settings.remove"
        @click="remove"
        >{{ t('sites.siteSettings.remove') }}</CommonButton
      >
      <p class="text-text-3 text-xs">{{ t('sites.siteSettings.removeHint') }}</p>
    </div>
  </form>
</template>
