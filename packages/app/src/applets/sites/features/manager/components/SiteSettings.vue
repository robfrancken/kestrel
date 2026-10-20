<script setup lang="ts">
import type { Project, Site } from '@suite/contracts';
import {
  CommonButton,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSwitch,
} from '@suite/ui-kit';
import { computed, onMounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { pickPhpBinary } from '../composables/pick';
import { validName, validPort } from '../composables/view';
import { useSitesStore } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';
import PhpPicker from './PhpPicker.vue';

// The Settings tab (local sites design §11.1): name, environment (only local, development or testing ones, §4.5), the
// PHP runtime, each process's switch and preferred port, and Remove site, which forgets the record and touches no file.
// Each field saves on its own when it changes.
const LOCAL_TAGS = new Set(['local', 'development', 'testing']);
const props = defineProps<{ site: Site; project: Project | null }>();
const { t } = useI18n();
const ctx = useShell();
const store = useSitesStore();
const ui = useManagerUiStore();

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

const environments = computed(
  () => props.project?.environments.filter((env) => LOCAL_TAGS.has(env.tag)) ?? [],
);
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
  <form class="grid max-w-xl content-start gap-4 px-4 py-3" data-testid="sites.settings" @submit.prevent>
    <div class="grid gap-1">
      <CommonLabel for="sites-settings-name">{{ t('sites.siteSettings.name') }}</CommonLabel>
      <CommonInput
        id="sites-settings-name"
        v-model="name"
        maxlength="200"
        :aria-invalid="!validName(name) || undefined"
        data-testid="sites.settings.name"
        @change="saveName"
        @keydown.enter.prevent="saveName"
      />
    </div>
    <div v-if="site.projectId !== null && environments.length > 0" class="grid gap-1">
      <CommonLabel for="sites-settings-environment">{{ t('sites.siteSettings.environment') }}</CommonLabel>
      <CommonNativeSelect
        id="sites-settings-environment"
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
          class="shrink-0"
          data-testid="sites.settings.choosePhp"
          @click="choosePhp"
          >{{ t('sites.siteSettings.choosePhp') }}</CommonButton
        >
      </div>
    </div>
    <fieldset v-if="site.processes.length > 0" class="grid gap-2">
      <legend class="text-text-3 text-caption mb-1 font-medium tracking-wide uppercase">
        {{ t('sites.siteSettings.processes') }}
      </legend>
      <div v-for="process in site.processes" :key="process.key" class="flex items-center gap-3">
        <CommonSwitch
          :id="`sites-settings-enabled-${process.key}`"
          :model-value="process.enabled"
          :data-testid="`sites.settings.process.${process.key}.enabled`"
          @update:model-value="
            (enabled: boolean) => store.update(site.id, { processes: { [process.key]: { enabled } } })
          "
        />
        <CommonLabel :for="`sites-settings-enabled-${process.key}`" class="w-48 font-normal">{{
          t('sites.siteSettings.enabled', { key: process.key })
        }}</CommonLabel>
        <template v-if="process.preferredPort !== null">
          <label class="sr-only" :for="`sites-settings-port-${process.key}`">{{
            t('sites.siteSettings.port', { key: process.key })
          }}</label>
          <CommonInput
            :id="`sites-settings-port-${process.key}`"
            v-model="ports[process.key]"
            inputmode="numeric"
            class="w-24 font-mono tabular-nums"
            :aria-invalid="validPort(ports[process.key] ?? '') === null || undefined"
            :title="t('sites.siteSettings.portInvalid')"
            :data-testid="`sites.settings.process.${process.key}.port`"
            @change="savePort(process.key)"
          />
        </template>
      </div>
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
