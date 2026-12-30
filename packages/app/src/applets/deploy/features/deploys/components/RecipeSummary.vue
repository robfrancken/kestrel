<script setup lang="ts">
import type { DeployProjectSection } from '@suite/contracts';
import { Plus } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonListCard,
  CommonListRow,
  CommonMetaLine,
  CommonMoreFold,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { recipeMore, recipeSummary } from '../composables/recipe-summary';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// The saved recipe, read-only (UI design pass v2, board OrbRecipe): Getting the code, Building and Going live as list
// cards, one row per setting or step with its value as plain text (commands, paths and versions in mono; calm-UI pass
// 11: no chips), "Destructive ones flagged" on migrations whose SQL the plan shows and "Rolls back if not" on the health
// check, then More with the shared paths, the commands around the switch and each environment's overrides. Add a step
// and the tab's Edit recipe open the form.
const props = defineProps<{ section: DeployProjectSection }>();
const emit = defineEmits<{ edit: [] }>();
const { t, locale } = useI18n();
const store = useTargetsStore();
const ui = useDeployUiStore();

const environments = computed(() => store.project?.environments ?? []);
const groups = computed(() => {
  const shown = environments.value.find((env) => env.key === ui.shownKey) ?? null;
  return recipeSummary(t, props.section, {
    environment: shown === null ? null : { key: shown.key, name: shown.name },
    gitRemote: store.project?.detected.gitRemote ?? '',
    defaultBranch: store.project?.detected.defaultBranch ?? '',
  });
});
const more = computed(() => recipeMore(t, props.section, environments.value));
const moreLabel = computed(() =>
  t('deploy.recipe.summary.more', {
    items: new Intl.ListFormat(locale.value, { type: 'unit' }).format(more.value.map((row) => row.label)),
  }),
);

const BADGES = {
  flagged: { key: 'deploy.recipe.summary.flagged', tone: 'warning' },
  rollsBack: { key: 'deploy.recipe.summary.rollsBack', tone: 'success' },
} as const;
</script>

<template>
  <div class="grid gap-4" data-testid="deploy.recipe.summary">
    <CommonListCard
      v-for="group in groups"
      :key="group.id"
      :title="t(`deploy.recipe.group.${group.id}`)"
      :data-testid="`deploy.recipe.summary.${group.id}`"
    >
      <template v-if="group.id === 'build'" #action>
        <CommonButton size="sm" variant="ghost" data-testid="deploy.recipe.addStep" @click="emit('edit')">
          <Plus class="size-3.5" aria-hidden="true" />
          {{ t('deploy.recipe.summary.addStep') }}
        </CommonButton>
      </template>
      <ul class="grid">
        <li v-for="row in group.rows" :key="row.id" :data-testid="`deploy.recipe.summary.${row.id}`">
          <CommonListRow :title="row.label">
            <template #trailing>
              <span
                v-for="value in row.values"
                :key="value.text"
                class="text-text-2 max-w-[22rem] truncate"
                :class="value.mono ? 'font-mono text-xs' : 'text-sm'"
                :translate="value.mono ? 'no' : undefined"
                :title="value.text"
                >{{ value.text }}</span
              >
              <CommonBadge v-if="row.badge" :tone="BADGES[row.badge].tone" dot>{{
                t(BADGES[row.badge].key)
              }}</CommonBadge>
            </template>
          </CommonListRow>
        </li>
      </ul>
    </CommonListCard>

    <CommonMoreFold v-if="more.length > 0" :label="moreLabel" data-testid="deploy.recipe.summary.more">
      <ul class="grid gap-2">
        <li
          v-for="row in more"
          :key="row.id"
          class="grid gap-1.5"
          :data-testid="`deploy.recipe.summary.${row.id}`"
        >
          <p class="text-text-2 text-xs font-medium">{{ row.label }}</p>
          <CommonMetaLine class="text-sm">
            <span
              v-for="value in row.values"
              :key="value.text"
              :class="value.mono && 'font-mono text-xs'"
              :translate="value.mono ? 'no' : undefined"
              >{{ value.text }}</span
            >
          </CommonMetaLine>
        </li>
      </ul>
    </CommonMoreFold>
  </div>
</template>
