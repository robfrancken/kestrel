<script setup lang="ts">
import type { DeployProjectSection } from '@suite/contracts';
import {
  CommonButton,
  CommonLabel,
  CommonSwitch,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { computed, onMounted, reactive, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { formErrors, fromForm, toForm, type RecipeForm } from '../composables/recipe-form';
import { PROJECT_FILE } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import RecipeField from './RecipeField.vue';

// The Recipe tab (deploy applet design §3.2, §4.1 "Recipe"): the project file's `deploy` key as a form, validated inline
// by the contract's schema, and Save to repository, which names the file it writes. Create recipe starts from the
// core's suggestion (detected facts only). The recipe is the team's: a saved change needs this machine's approval again
// before it runs (review of #147). Each environment's overrides are kept as the file has them.
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();
const ui = useDeployUiStore();

const base = computed((): DeployProjectSection | null => ui.draft ?? store.recipe?.section ?? null);
/** The section the form edits: without one, an empty recipe until the suggestion arrives. */
const form = reactive<RecipeForm>(toForm(base.value ?? { recipe: emptyRecipe(), environments: {} }));
const saving = shallowRef(false);
const touched = shallowRef(false);

function emptyRecipe(): DeployProjectSection['recipe'] {
  return {
    strategy: 'releases',
    keepReleases: 5,
    shared: ['.env', 'storage'],
    build: [],
    beforeSwitch: [],
    afterSwitch: [],
    healthCheck: null,
    timeoutMinutes: 30,
    steps: [],
  };
}

/** Every environment of the Project gets a row, the ones the recipe doesn't name yet blank. */
function addEnvironments(): void {
  for (const env of store.project?.environments ?? [])
    form.environments[env.key] ??= { path: '', branch: '' };
}

function reset(section: DeployProjectSection | null): void {
  Object.assign(form, toForm(section ?? { recipe: emptyRecipe(), environments: {} }));
  addEnvironments();
  touched.value = false;
}
watch(base, reset, { immediate: true });
watch(() => store.project, addEnvironments);

onMounted(async () => {
  if (base.value !== null) return;
  const suggested = await store.suggest();
  if (suggested && ui.draft === null && store.recipe?.section == null) ui.draft = suggested;
});

const section = (): DeployProjectSection => base.value ?? { recipe: emptyRecipe(), environments: {} };
const errors = computed(() => formErrors(form, section()));
const valid = computed(() => Object.keys(errors.value).length === 0);
const shownError = (field: string): string | undefined => (touched.value ? errors.value[field] : undefined);
const releases = computed(() => form.strategy === 'releases');
const detectedRemote = computed(() => store.project?.detected.gitRemote ?? '');

function onStrategy(value: unknown): void {
  if (value !== 'releases' && value !== 'script') return;
  form.strategy = value;
  touched.value = true;
}

function setPreview(on: boolean): void {
  form.migratePreview = on ? 'laravel' : 'none';
  touched.value = true;
}

async function save(): Promise<void> {
  touched.value = true;
  if (!valid.value || saving.value) return;
  saving.value = true;
  const saved = await store.saveRecipe(fromForm(form, section()));
  saving.value = false;
  if (!saved) return;
  ui.draft = null;
  ctx.toasts.show({ kind: 'success', title: t('deploy.recipe.saved', { file: PROJECT_FILE }) });
}
</script>

<template>
  <form
    class="grid max-w-3xl gap-4 px-4 py-3"
    data-testid="deploy.recipe"
    novalidate
    @submit.prevent="save"
    @input="touched = true"
  >
    <p v-if="ui.draft" class="text-text-2 text-xs" data-testid="deploy.recipe.suggested">
      {{ t('deploy.recipe.suggested') }}
    </p>

    <div class="grid gap-1">
      <CommonLabel id="deploy-recipe-strategy" class="text-text-2 text-xs font-medium">{{
        t('deploy.recipe.strategy')
      }}</CommonLabel>
      <CommonToggleGroup
        type="single"
        variant="outline"
        size="sm"
        :spacing="0"
        :model-value="form.strategy"
        aria-labelledby="deploy-recipe-strategy"
        class="justify-self-start"
        data-testid="deploy.recipe.strategy"
        @update:model-value="onStrategy"
      >
        <CommonToggleGroupItem
          v-for="strategy in ['releases', 'script']"
          :key="strategy"
          :value="strategy"
          class="px-3 text-xs"
          :data-testid="`deploy.recipe.strategy.${strategy}`"
          >{{ t(`deploy.recipe.strategyName.${strategy}`) }}</CommonToggleGroupItem
        >
      </CommonToggleGroup>
      <p class="text-text-3 text-xs">{{ t(`deploy.recipe.strategyHint.${form.strategy}`) }}</p>
    </div>

    <template v-if="releases">
      <div class="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <RecipeField
          v-model="form.repository"
          field="repository"
          :label="t('deploy.recipe.repository')"
          :hint="t('deploy.recipe.repositoryHint')"
          :placeholder="detectedRemote"
          :error="shownError('repository')"
        />
        <RecipeField
          v-model="form.php"
          field="php"
          :label="t('deploy.recipe.php')"
          :placeholder="t('deploy.recipe.phpPlaceholder')"
          :error="shownError('php')"
        />
      </div>
      <RecipeField
        v-model="form.shared"
        field="shared"
        kind="lines"
        :label="t('deploy.recipe.shared')"
        :hint="t('deploy.recipe.sharedHint')"
        :error="shownError('shared')"
      />
      <RecipeField
        v-for="list in ['build', 'beforeSwitch', 'afterSwitch'] as const"
        :key="list"
        v-model="form[list]"
        :field="list"
        kind="lines"
        :label="t(`deploy.recipe.${list}`)"
        :hint="t('deploy.recipe.linesHint')"
        :error="shownError(list)"
      />

      <fieldset class="border-line grid gap-2 rounded-[var(--suite-radius-card)] border px-3 py-2.5">
        <legend class="text-text-2 px-1 text-xs font-medium">{{ t('deploy.recipe.migrate') }}</legend>
        <label class="flex items-center gap-2 text-xs">
          <CommonSwitch
            v-model="form.migrateOn"
            data-testid="deploy.recipe.migrate"
            @update:model-value="touched = true"
          />
          {{ t('deploy.recipe.migrateOn') }}
        </label>
        <template v-if="form.migrateOn">
          <RecipeField
            v-model="form.migrateRun"
            field="migrateRun"
            :label="t('deploy.recipe.migrateRun')"
            :hint="t('deploy.recipe.migrateRunHint')"
            :placeholder="t('deploy.recipe.migratePlaceholder')"
            :error="shownError('migrateRun')"
          />
          <label class="flex items-center gap-2 text-xs">
            <CommonSwitch
              :model-value="form.migratePreview === 'laravel'"
              data-testid="deploy.recipe.migratePreview"
              @update:model-value="setPreview"
            />
            {{ t('deploy.recipe.migratePreview') }}
          </label>
        </template>
      </fieldset>

      <fieldset class="border-line grid gap-2 rounded-[var(--suite-radius-card)] border px-3 py-2.5">
        <legend class="text-text-2 px-1 text-xs font-medium">{{ t('deploy.recipe.health') }}</legend>
        <label class="flex items-center gap-2 text-xs">
          <CommonSwitch
            v-model="form.healthOn"
            data-testid="deploy.recipe.health"
            @update:model-value="touched = true"
          />
          {{ t('deploy.recipe.healthOn') }}
        </label>
        <div v-if="form.healthOn" class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_9rem]">
          <RecipeField
            v-model="form.healthUrl"
            field="healthUrl"
            :label="t('deploy.recipe.healthUrl')"
            :hint="t('deploy.recipe.healthUrlHint')"
            :error="shownError('healthUrl')"
          />
          <RecipeField
            v-model="form.healthStatus"
            field="healthStatus"
            kind="number"
            :label="t('deploy.recipe.healthStatus')"
            :error="shownError('healthStatus')"
          />
          <RecipeField
            v-model="form.healthTimeout"
            field="healthTimeout"
            kind="number"
            :label="t('deploy.recipe.healthTimeout')"
            :error="shownError('healthTimeout')"
          />
        </div>
      </fieldset>
    </template>

    <RecipeField
      v-else
      v-model="form.steps"
      field="steps"
      kind="lines"
      :label="t('deploy.recipe.steps')"
      :hint="t('deploy.recipe.stepsHint')"
      :error="shownError('steps')"
    />

    <div class="grid gap-4 sm:grid-cols-2">
      <RecipeField
        v-if="releases"
        v-model="form.keepReleases"
        field="keepReleases"
        kind="number"
        :label="t('deploy.recipe.keepReleases')"
        :error="shownError('keepReleases')"
      />
      <RecipeField
        v-model="form.timeoutMinutes"
        field="timeoutMinutes"
        kind="number"
        :label="t('deploy.recipe.timeoutMinutes')"
        :error="shownError('timeoutMinutes')"
      />
    </div>

    <fieldset class="border-line grid gap-3 rounded-[var(--suite-radius-card)] border px-3 py-2.5">
      <legend class="text-text-2 px-1 text-xs font-medium">{{ t('deploy.recipe.environments') }}</legend>
      <p class="text-text-3 text-xs">{{ t('deploy.recipe.environmentsHint') }}</p>
      <template v-for="env in store.project?.environments ?? []" :key="env.key">
        <div
          v-if="form.environments[env.key]"
          class="grid gap-3 sm:grid-cols-[8rem_minmax(0,2fr)_minmax(0,1fr)]"
          :data-testid="`deploy.recipe.env.${env.key}`"
        >
          <span class="text-text pt-6 text-xs font-medium">{{ env.name }}</span>
          <RecipeField
            v-model="form.environments[env.key]!.path"
            :field="`env.${env.key}.path`"
            :label="t('deploy.recipe.path')"
            :placeholder="t('deploy.recipe.pathPlaceholder')"
            :error="shownError(`environments.${env.key}.path`)"
          />
          <RecipeField
            v-model="form.environments[env.key]!.branch"
            :field="`env.${env.key}.branch`"
            :label="t('deploy.recipe.branch')"
            :placeholder="store.project?.detected.defaultBranch ?? ''"
            :error="shownError(`environments.${env.key}.branch`)"
          />
        </div>
      </template>
    </fieldset>

    <div class="flex flex-wrap items-center gap-2">
      <CommonButton
        type="submit"
        size="sm"
        :disabled="saving || (touched && !valid)"
        data-testid="deploy.recipe.save"
        >{{ t('deploy.recipe.save') }}</CommonButton
      >
      <CommonButton
        v-if="touched"
        type="button"
        size="sm"
        variant="ghost"
        data-testid="deploy.recipe.reset"
        @click="reset(base)"
        >{{ t('deploy.recipe.reset') }}</CommonButton
      >
      <span class="text-text-3 text-xs" data-testid="deploy.recipe.file">{{
        t('deploy.recipe.writes', { file: PROJECT_FILE })
      }}</span>
    </div>
  </form>
</template>
