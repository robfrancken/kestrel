<script setup lang="ts">
import { BRANCH_DATABASE_MODES } from '@suite/contracts';
import {
  CommonButton,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { X } from '@lucide/vue';
import { shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import type { RecipeForm } from '../composables/recipe-form';
import RecipeInput from './RecipeInput.vue';

// The Recipe tab's Run branch part (local sites design §4.3, §9): the database a branch run starts with, its setup and
// build commands, one per line, and the non-secret `.env` values it sets, by key. `error` gives a field's refusal (an
// i18n key) by its path; every change says `edited`.
defineProps<{ error: (field: string) => string | undefined }>();
const emit = defineEmits<{ edited: [] }>();
const database = defineModel<RecipeForm['database']>('database', { required: true });
const setup = defineModel<string>('setup', { required: true });
const build = defineModel<string>('build', { required: true });
const env = defineModel<RecipeForm['env']>('env', { required: true });
const { t } = useI18n();
const newEnvKey = shallowRef('');

function addEnv(): void {
  const key = newEnvKey.value.trim();
  if (key === '' || env.value.some((row) => row.key === key)) return;
  env.value = [...env.value, { key, value: '' }];
  newEnvKey.value = '';
  emit('edited');
}

function removeEnv(index: number): void {
  env.value = env.value.filter((_, at) => at !== index);
  emit('edited');
}
</script>

<template>
  <section class="grid gap-3" :aria-label="t('sites.recipe.branch.title')">
    <h3 class="text-text-3 text-xs font-medium">
      {{ t('sites.recipe.branch.title') }}
    </h3>
    <div class="grid content-start gap-1 sm:max-w-xs">
      <CommonLabel for="sites-recipe-branch-database" class="text-text-2 text-xs font-medium">{{
        t('sites.recipe.branch.database')
      }}</CommonLabel>
      <CommonNativeSelect
        id="sites-recipe-branch-database"
        v-model="database"
        size="form"
        class="w-full"
        data-testid="sites.recipe.branch.database"
        @change="emit('edited')"
      >
        <CommonNativeSelectOption value="">{{
          t('sites.recipe.branch.databaseDefault')
        }}</CommonNativeSelectOption>
        <CommonNativeSelectOption v-for="mode in BRANCH_DATABASE_MODES" :key="mode" :value="mode">{{
          t(`sites.branch.mode.${mode}`)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <div class="grid gap-3 sm:grid-cols-2">
      <RecipeInput
        v-model="setup"
        field="branch.setup"
        lines
        :label="t('sites.recipe.branch.setup')"
        :hint="t('sites.recipe.branch.linesHint')"
        :error="error('branch.setup')"
      />
      <RecipeInput
        v-model="build"
        field="branch.build"
        lines
        :label="t('sites.recipe.branch.build')"
        :hint="t('sites.recipe.branch.linesHint')"
        :error="error('branch.build')"
      />
    </div>
    <fieldset class="grid gap-1.5">
      <legend class="text-text-2 mb-1 text-xs font-medium">{{ t('sites.recipe.branch.env') }}</legend>
      <p class="text-text-3 text-xs">{{ t('sites.recipe.branch.envHint') }}</p>
      <div v-for="(row, index) in env" :key="row.key" class="grid gap-0.5">
        <div class="flex items-center gap-2">
          <label
            :for="`sites-recipe-env-${row.key}`"
            class="text-text w-48 shrink-0 truncate font-mono text-xs"
            :title="row.key"
            >{{ row.key }}</label
          >
          <CommonInput
            :id="`sites-recipe-env-${row.key}`"
            v-model="row.value"
            size="form"
            autocomplete="off"
            spellcheck="false"
            class="flex-1 font-mono"
            :aria-invalid="error(`branch.env.${row.key}`) ? true : undefined"
            :data-testid="`sites.recipe.branch.env.${row.key}`"
          />
          <CommonButton
            type="button"
            size="icon-sm"
            variant="ghost"
            :aria-label="t('sites.recipe.branch.envRemove', { key: row.key })"
            :title="t('sites.recipe.branch.envRemove', { key: row.key })"
            :data-testid="`sites.recipe.branch.env.${row.key}.remove`"
            @click="removeEnv(index)"
          >
            <X class="size-3.5" aria-hidden="true" />
          </CommonButton>
        </div>
        <p
          v-if="error(`branch.env.${row.key}`)"
          class="text-danger text-xs"
          :data-testid="`sites.recipe.branch.env.${row.key}.error`"
        >
          {{ t(error(`branch.env.${row.key}`) ?? '') }}
        </p>
      </div>
      <div class="flex items-center gap-2">
        <label for="sites-recipe-env-new" class="sr-only">{{ t('sites.recipe.branch.envKey') }}</label>
        <CommonInput
          id="sites-recipe-env-new"
          v-model="newEnvKey"
          size="form"
          autocomplete="off"
          spellcheck="false"
          maxlength="128"
          :placeholder="t('sites.recipe.branch.envKey')"
          class="w-48 font-mono"
          data-testid="sites.recipe.branch.env.new"
          @keydown.enter.prevent="addEnv"
        />
        <CommonButton
          type="button"
          size="sm"
          variant="outline"
          data-testid="sites.recipe.branch.env.add"
          @click="addEnv"
          >{{ t('sites.recipe.branch.envAdd') }}</CommonButton
        >
      </div>
    </fieldset>
  </section>
</template>
