<script setup lang="ts">
import type { EffectiveSafetyPolicy } from '@suite/contracts';
import {
  CommonBadge,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { Check, ChevronDown, Settings2 } from '@lucide/vue';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ConnectionColorDot from '#app/shared/components/ConnectionColorDot.vue';
import { useShell } from '#app/shell/use-shell';
import { useProjectsFlag } from '../composables/flag';
import { showProject } from '../composables/page';
import { LEVEL_BADGE, protectionLevel, protectionSentence } from '../composables/protection';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import SwitcherTrigger from './SwitcherTrigger.vue';

// The environment switcher, just under the Project switcher in the app's sidebar (UI design pass §1.1): a slim line
// with the active environment's coloured dot, its name and a chevron. Shown whenever a Project is open, with one
// environment too, so the window says where it is and the menu can add another. Its menu lists the Project's environments, each with its dot, its name and one quiet line
// saying what its protection does (the Projects page's sentence), a check on the current one, then Edit environments….
// The title bar's environment chip opens the same menu (projects.switchEnvironment). Collapsed, it is the dot alone,
// with the environment in its tooltip. v2 (board ShellEnv): the menu opens with "Environments of <project>"; each row
// has its environment's colour as a dot, its name, its protection as a badge (icon and two words, the sentence
// in its tooltip and for screen readers) and a tick on the current one.
const props = defineProps<{ collapsed?: boolean }>();
const ctx = useShell();
const flag = useProjectsFlag();
const { t, locale } = useI18n();
const store = useProjectsStore();
const ui = useProjectsUiStore();

const environments = computed(() => store.active?.project.environments ?? []);
const current = computed(() => store.active?.environment ?? null);
const shown = computed(() => flag.value && store.active !== null);
const label = computed(() =>
  current.value
    ? t('projects.picker.environmentLabel', {
        environment: current.value.name,
        tag: t(`shell.environment.${current.value.tag}`),
      })
    : '',
);

/** Each environment's protection in words, loaded when the menu opens. */
const policies = shallowRef<ReadonlyMap<string, EffectiveSafetyPolicy>>(new Map());
watch(
  () => ui.environmentMenu,
  async (open) => {
    const projectId = store.active?.project.id;
    if (!open || projectId === undefined) return;
    const found = await Promise.all(
      environments.value.map((environment) =>
        ctx.core.safety
          .effectivePolicy({ projectId, environmentKey: environment.key })
          .then((policy) => [environment.key, policy] as const)
          .catch(() => null),
      ),
    );
    policies.value = new Map(found.filter((entry) => entry !== null));
  },
);
/** The menu's rows: each environment with its protection badge, once its policy has loaded. */
const rows = computed(() =>
  environments.value.map((environment) => {
    const policy = policies.value.get(environment.key);
    const level = policy ? protectionLevel(policy) : null;
    return {
      environment,
      badge:
        policy && level
          ? { level, ...LEVEL_BADGE[level], sentence: protectionSentence(policy, t, locale.value) }
          : null,
    };
  }),
);
</script>

<template>
  <CommonDropdownMenu v-if="shown && current" v-model:open="ui.environmentMenu">
    <CommonDropdownMenuTrigger as-child>
      <SwitcherTrigger
        slim
        :collapsed="props.collapsed"
        :tooltip="label"
        :aria-label="label"
        data-testid="projects.environment.trigger"
      >
        <ConnectionColorDot class="size-2 shrink-0" :color="null" :environment="current.tag" />
        <template v-if="!props.collapsed">
          <span
            class="min-w-0 flex-1 truncate text-left"
            :title="current.name"
            translate="no"
            data-testid="projects.environment.name"
            >{{ current.name }}</span
          >
          <ChevronDown class="text-text-3 size-3 shrink-0" aria-hidden="true" />
        </template>
      </SwitcherTrigger>
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent
      align="start"
      :side="props.collapsed ? 'right' : 'bottom'"
      class="w-72 max-w-80"
      data-testid="projects.environment.menu"
    >
      <CommonDropdownMenuLabel
        class="text-text-3 text-xs font-medium"
        data-testid="projects.environment.heading"
      >
        {{ t('projects.picker.environmentsOf', { project: store.active?.project.name ?? '' }) }}
      </CommonDropdownMenuLabel>
      <CommonDropdownMenuItem
        v-for="{ environment: item, badge } in rows"
        :key="item.key"
        class="gap-2.5"
        :data-testid="`projects.environment.${item.key}`"
        @select="store.selectEnvironment(item.key)"
      >
        <ConnectionColorDot class="size-2.5 shrink-0" :color="null" :environment="item.tag" />
        <!-- A long name is cut; the row says it whole on hover (UI hunt 4, #14), as the trigger does. -->
        <span class="min-w-0 flex-1 truncate font-medium" translate="no" :title="item.name">{{
          item.name
        }}</span>
        <CommonBadge
          v-if="badge"
          :tone="badge.tone"
          :dot="false"
          class="shrink-0"
          :title="badge.sentence"
          :data-testid="`projects.environment.${item.key}.protection`"
        >
          <component :is="badge.icon" aria-hidden="true" />{{ t(`projects.protection.level.${badge.level}`) }}
          <span class="sr-only">{{ badge.sentence }}</span>
        </CommonBadge>
        <Check
          class="size-3.5 shrink-0"
          :class="current.key === item.key ? '' : 'invisible'"
          aria-hidden="true"
        />
      </CommonDropdownMenuItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuItem
        data-testid="projects.environment.edit"
        @select="store.active && showProject(ctx.pages, store.active.project.id, { environments: true })"
      >
        <Settings2 aria-hidden="true" />{{ t('projects.command.editEnvironments') }}
      </CommonDropdownMenuItem>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>
