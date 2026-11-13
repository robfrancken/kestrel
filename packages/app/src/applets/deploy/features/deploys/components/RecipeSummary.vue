<script setup lang="ts">
import type { DeployProjectSection } from '@suite/contracts';
import {
  Activity,
  Clock,
  Database,
  FolderOpen,
  GitBranch,
  Layers,
  Link,
  Plus,
  Rocket,
  ShieldCheck,
  SquareTerminal,
  Upload,
  type LucideIcon,
} from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonIconTile,
  CommonListCard,
  CommonListRow,
  CommonMoreFold,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { recipeMore, recipeSummary, type SummaryRowKind } from '../composables/recipe-summary';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// The saved recipe, read-only (UI design pass v2, board OrbRecipe): Getting the code, Building and Going live as list
// cards, one row per setting or step with its value as a chip (commands, paths and versions in mono), "Destructive
// ones flagged" on migrations whose SQL the plan shows and "Rolls back if not" on the health check, then More with
// the shared paths, the commands around the switch and each environment's overrides. Add a step and the tab's Edit
// recipe open the form.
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

const TILES: Readonly<Record<SummaryRowKind, { icon: LucideIcon; tone?: CommonStatusTone }>> = {
  strategy: { icon: Rocket },
  source: { icon: Upload },
  repository: { icon: Link },
  branch: { icon: GitBranch },
  path: { icon: FolderOpen },
  php: { icon: SquareTerminal },
  step: { icon: SquareTerminal, tone: 'info' },
  noSteps: { icon: SquareTerminal },
  timeout: { icon: Clock },
  migrate: { icon: Database, tone: 'info' },
  keepReleases: { icon: Layers },
  health: { icon: Activity, tone: 'success' },
  smoke: { icon: ShieldCheck, tone: 'success' },
  shared: { icon: FolderOpen },
  beforeSwitch: { icon: SquareTerminal },
  afterSwitch: { icon: SquareTerminal },
  overrides: { icon: Layers },
};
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
            <template #lead>
              <CommonIconTile :size="30" :tone="TILES[row.kind].tone"
                ><component :is="TILES[row.kind].icon" aria-hidden="true"
              /></CommonIconTile>
            </template>
            <template #trailing>
              <CommonChip
                v-for="value in row.values"
                :key="value.text"
                :mono="value.mono"
                class="max-w-[22rem] truncate"
                :title="value.text"
                >{{ value.text }}</CommonChip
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
          <div class="flex flex-wrap gap-1.5">
            <CommonChip v-for="value in row.values" :key="value.text" :mono="value.mono">{{
              value.text
            }}</CommonChip>
          </div>
        </li>
      </ul>
    </CommonMoreFold>
  </div>
</template>
