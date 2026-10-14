<script setup lang="ts">
import { EnvironmentTagSchema, type EnvironmentTag, type ProjectEnvironment } from '@suite/contracts';
import { CommonButton, CommonInput, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { Plus, Trash2 } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import { environmentKey } from '../composables/environments';

// Add, rename, re-tag and remove environments (suite integration §3.3). Removing one only takes it off the list:
// whoever saves the list asks first when it had links.
const environments = defineModel<ProjectEnvironment[]>({ required: true });
const { t } = useI18n();
const TAGS = EnvironmentTagSchema.options;

function patch(index: number, change: Partial<ProjectEnvironment>): void {
  environments.value = environments.value.map((e, i) => (i === index ? { ...e, ...change } : e));
}

function add(): void {
  const name = t('projects.environments.newName');
  const key = environmentKey(
    name,
    environments.value.map((e) => e.key),
  );
  environments.value = [...environments.value, { key, name, tag: 'development' }];
}

function remove(index: number): void {
  environments.value = environments.value.filter((_, i) => i !== index);
}
</script>

<template>
  <div class="grid gap-2" data-testid="projects.environments.editor">
    <div
      v-for="(environment, index) in environments"
      :key="environment.key"
      class="flex items-center gap-2"
      :data-testid="`projects.environments.row.${environment.key}`"
    >
      <CommonInput
        :model-value="environment.name"
        class="h-8 flex-1"
        :aria-label="t('projects.environments.name')"
        :data-testid="`projects.environments.name.${environment.key}`"
        @update:model-value="(value: string | number) => patch(index, { name: String(value) })"
      />
      <CommonNativeSelect
        :model-value="environment.tag"
        class="h-8"
        :aria-label="t('projects.environments.tag')"
        :data-testid="`projects.environments.tag.${environment.key}`"
        @change="
          (event: Event) => patch(index, { tag: (event.target as HTMLSelectElement).value as EnvironmentTag })
        "
      >
        <CommonNativeSelectOption v-for="tag in TAGS" :key="tag" :value="tag">{{
          t(`shell.environment.${tag}`)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
      <CommonButton
        type="button"
        size="icon-sm"
        variant="ghost"
        :disabled="environments.length === 1"
        :aria-label="t('projects.environments.remove', { name: environment.name })"
        :data-testid="`projects.environments.remove.${environment.key}`"
        @click="remove(index)"
      >
        <Trash2 class="size-3.5" />
      </CommonButton>
    </div>
    <CommonButton
      type="button"
      variant="outline"
      size="sm"
      class="justify-self-start"
      data-testid="projects.environments.add"
      @click="add"
    >
      <Plus class="size-3.5" />{{ t('projects.environments.add') }}
    </CommonButton>
  </div>
</template>
