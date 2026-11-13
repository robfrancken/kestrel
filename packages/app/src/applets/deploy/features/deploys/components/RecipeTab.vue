<script setup lang="ts">
import { Pencil, Share2 } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import RecipeEditor from './RecipeEditor.vue';
import RecipeSummary from './RecipeSummary.vue';

// The Recipe tab (deploy applet design §3.2, §4.1 "Recipe"; UI design pass v2, board OrbRecipe): under the blue
// "saved in the project file" strip, the saved recipe as a read-only summary, with Edit recipe opening the form. A
// Project with no recipe yet, or with Create recipe's suggestion, goes straight to the form.
const { t } = useI18n();
const store = useTargetsStore();
const ui = useDeployUiStore();

const saved = computed(() => store.recipe?.section ?? null);
const editing = computed(() => ui.editingRecipe || ui.draft !== null || saved.value === null);
</script>

<template>
  <div class="grid gap-6" data-testid="deploy.recipe">
    <div class="grid gap-1">
      <div class="flex flex-wrap items-center gap-2">
        <p
          class="bg-info-soft text-info inline-flex items-center gap-2 rounded-[10px] px-3 py-2 text-xs font-medium"
          data-testid="deploy.recipe.intro"
        >
          <Share2 class="size-3.5 shrink-0" aria-hidden="true" />
          {{ t('deploy.recipe.intro', { project: store.project?.name ?? '' }) }}
        </p>
        <CommonButton
          v-if="!editing"
          size="sm"
          variant="outline"
          class="ml-auto"
          data-testid="deploy.recipe.edit"
          @click="ui.editingRecipe = true"
        >
          <Pencil class="size-3.5" aria-hidden="true" />
          {{ t('deploy.recipe.summary.edit') }}
        </CommonButton>
      </div>
      <p v-if="ui.draft" class="text-text-2 text-xs" data-testid="deploy.recipe.suggested">
        {{ t('deploy.recipe.suggested') }}
      </p>
    </div>
    <RecipeEditor v-if="editing" />
    <RecipeSummary v-else-if="saved" :section="saved" @edit="ui.editingRecipe = true" />
  </div>
</template>
