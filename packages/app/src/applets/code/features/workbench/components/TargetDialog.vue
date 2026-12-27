<script setup lang="ts">
import type { CodeEnvironmentSettings, Project } from '@suite/contracts';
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
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonNotice,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { attempt, workbench } from '../composables/context';
import { useTargetsStore } from '../stores/targets';
import { useWorkbenchUiStore } from '../stores/ui';

// Configure target… (run-code design §3.3): where an environment's runs go, written to the `code` section of the
// project file (code.environments.save). Without a project file it explains that targets live there and offers to
// write the file first (projects.writeFile). A `sites` target, which this dialog doesn't edit, shows as itself: Save
// keeps it as written unless another target is chosen (UI clarity audit item 56). When the current target can't be
// read, Save stays off and says why: the form's Local is then a guess, which must never overwrite the file's target.
const { t } = useI18n();
const ui = useWorkbenchUiStore();
const targets = useTargetsStore();

type Kind = CodeEnvironmentSettings['target'];
const EDITABLE: Kind[] = ['local', 'server', 'docker'];

const place = computed(() => ui.targetDialog);
const project = shallowRef<Project | null>(null);
const services = shallowRef<string[]>([]);
const kind = shallowRef<Kind>('local');
const path = shallowRef('');
const service = shallowRef('');
const composeFile = shallowRef('');
const saving = shallowRef(false);
/** The environment's settings as the project file has them. */
const current = shallowRef<CodeEnvironmentSettings | undefined>(undefined);
/** The environments' targets couldn't be read: the form doesn't show what the file has. */
const unread = shallowRef(false);
const kinds = computed<Kind[]>(() => (current.value?.target === 'sites' ? [...EDITABLE, 'sites'] : EDITABLE));

const environment = computed(
  () => project.value?.environments.find((e) => e.key === place.value?.environmentKey) ?? null,
);
const hasFile = computed(() => project.value?.fileState === 'ok');

/** Fills the form from the environment's current settings. */
function fill(settings: CodeEnvironmentSettings | undefined): void {
  current.value = settings;
  kind.value = settings?.target ?? 'local';
  path.value = settings && 'path' in settings && typeof settings.path === 'string' ? settings.path : '';
  service.value = settings?.target === 'docker' ? settings.service : '';
  composeFile.value = settings?.target === 'docker' ? (settings.composeFile ?? '') : '';
}

watch(
  place,
  async (where) => {
    project.value = null;
    services.value = [];
    unread.value = false;
    if (!where) return;
    const core = workbench().core;
    const [found, infos, detected] = await Promise.all([
      core.projects.get({ projectId: where.projectId }).catch(() => null),
      targets.environments(where.projectId).catch(() => null),
      targets.detect({ kind: 'environment', ...where }).catch(() => null),
    ]);
    if (ui.targetDialog !== where) return;
    project.value = found;
    services.value = detected?.dockerServices ?? [];
    unread.value = infos === null;
    fill(infos?.find((info) => info.environmentKey === where.environmentKey)?.settings);
  },
  { immediate: true },
);

const absolute = (value: string): boolean => value.trim().startsWith('/');
const valid = computed(() => {
  if (kind.value === 'local' || kind.value === 'sites') return true;
  if (!absolute(path.value)) return false;
  return kind.value === 'server' || service.value.trim() !== '';
});
// Why Save is off (UI clarity, pass 2), the first reason that holds: its tooltip says so. Without a project file, the
// box above already says why and offers to write it.
const saveWhy = computed(() => {
  if (unread.value) return t('code.targetDialog.unread');
  if (!hasFile.value)
    return project.value?.fileState === 'invalid' ? t('code.why.invalidFile') : t('code.why.noFile');
  if (!valid.value) return t('code.why.path');
  return saving.value ? t('code.why.saving') : undefined;
});

function settings(): CodeEnvironmentSettings {
  if (kind.value === 'server') return { target: 'server', path: path.value.trim() };
  if (kind.value === 'docker')
    return {
      target: 'docker',
      service: service.value.trim(),
      path: path.value.trim(),
      ...(composeFile.value.trim() ? { composeFile: composeFile.value.trim() } : {}),
    };
  return { target: 'local' };
}

function close(): void {
  ui.targetDialog = null;
}

async function writeFile(): Promise<void> {
  const where = place.value;
  if (!where) return;
  const written = await attempt('code.error.writeFile', () =>
    workbench().core.projects.writeFile({ projectId: where.projectId }),
  );
  if (written && ui.targetDialog === where) project.value = written;
}

async function save(): Promise<void> {
  const where = place.value;
  if (!where || !valid.value || !hasFile.value || unread.value) return;
  // Still the target the file has: nothing to write.
  if (kind.value === 'sites') return close();
  saving.value = true;
  const saved = await attempt('code.error.saveTarget', async () => {
    await workbench().core.code.environments.save({ ...where, settings: settings() });
    return true;
  });
  saving.value = false;
  if (!saved) return;
  targets.forget(where.projectId);
  close();
}
</script>

<template>
  <CommonDialog :open="place !== null" @update:open="(open: boolean) => !open && close()">
    <CommonDialogContent class="sm:max-w-md" data-testid="code.targetDialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{
          t('code.targetDialog.title', { environment: environment?.name ?? place?.environmentKey ?? '' })
        }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('code.targetDialog.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <!-- The kit's one notice at the top of a page, as the reference form's (#1003): amber, it needs you first. -->
      <CommonNotice v-if="project && !hasFile" tone="needsYou" data-testid="code.targetDialog.noFile">
        {{
          project.fileState === 'invalid'
            ? t('code.targetDialog.invalidFile', { project: project.name })
            : t('code.targetDialog.noFile', { project: project.name })
        }}
        <template v-if="project.fileState === 'absent'" #action>
          <CommonButton
            variant="outline"
            size="sm"
            data-testid="code.targetDialog.writeFile"
            @click="writeFile"
            >{{ t('code.targetDialog.writeFile') }}</CommonButton
          >
        </template>
      </CommonNotice>
      <form class="grid gap-4" :aria-disabled="!hasFile || undefined" @submit.prevent="save">
        <div class="grid gap-1.5">
          <CommonLabel for="code-target-kind">{{ t('code.targetDialog.kind') }}</CommonLabel>
          <CommonNativeSelect
            id="code-target-kind"
            size="form"
            class="w-full"
            :model-value="kind"
            :disabled="!hasFile"
            data-testid="code.targetDialog.kind"
            @change="kind = ($event.target as HTMLSelectElement).value as Kind"
          >
            <CommonNativeSelectOption v-for="option in kinds" :key="option" :value="option">{{
              t(`code.targetDialog.kinds.${option}`)
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
          <p v-if="kind === 'server'" class="text-text-3 text-xs">{{ t('code.targetDialog.serverHint') }}</p>
          <p
            v-else-if="kind === 'sites'"
            class="text-text-3 text-xs"
            data-testid="code.targetDialog.sitesHint"
          >
            {{ t('code.targetDialog.sitesHint') }}
          </p>
          <p v-else-if="kind === 'local'" class="text-text-3 text-xs">
            {{ t('code.targetDialog.localHint') }}
          </p>
        </div>
        <div v-if="kind === 'docker'" class="grid gap-1.5">
          <CommonLabel for="code-target-service">{{ t('code.targetDialog.service') }}</CommonLabel>
          <CommonNativeSelect
            v-if="services.length > 0"
            id="code-target-service"
            size="form"
            class="w-full"
            :model-value="service"
            :disabled="!hasFile"
            data-testid="code.targetDialog.service"
            @change="service = ($event.target as HTMLSelectElement).value"
          >
            <CommonNativeSelectOption value="" disabled>{{
              t('code.targetDialog.chooseService')
            }}</CommonNativeSelectOption>
            <CommonNativeSelectOption v-for="option in services" :key="option" :value="option">{{
              option
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
          <CommonInput
            v-else
            id="code-target-service"
            v-model="service"
            size="form"
            :disabled="!hasFile"
            data-testid="code.targetDialog.service"
          />
        </div>
        <div v-if="kind === 'server' || kind === 'docker'" class="grid gap-1.5">
          <CommonLabel for="code-target-path">{{ t(`code.targetDialog.path.${kind}`) }}</CommonLabel>
          <CommonInput
            id="code-target-path"
            v-model="path"
            size="form"
            :disabled="!hasFile"
            :placeholder="t('code.targetDialog.pathExample')"
            :aria-invalid="(path !== '' && !absolute(path)) || undefined"
            data-testid="code.targetDialog.path"
          />
        </div>
        <div v-if="kind === 'docker'" class="grid gap-1.5">
          <CommonLabel for="code-target-compose">{{ t('code.targetDialog.composeFile') }}</CommonLabel>
          <CommonInput
            id="code-target-compose"
            v-model="composeFile"
            size="form"
            :disabled="!hasFile"
            :placeholder="t('code.targetDialog.composeExample')"
            data-testid="code.targetDialog.composeFile"
          />
        </div>
      </form>
      <p v-if="unread" class="text-danger text-xs" role="alert" data-testid="code.targetDialog.unread">
        {{ t('code.targetDialog.unread') }}
      </p>
      <CommonDialogFooter>
        <CommonButton variant="secondary" data-testid="code.targetDialog.cancel" @click="close">{{
          t('code.targetDialog.cancel')
        }}</CommonButton>
        <CommonButton :disabled-reason="saveWhy" data-testid="code.targetDialog.save" @click="save">{{
          t('code.targetDialog.save')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
