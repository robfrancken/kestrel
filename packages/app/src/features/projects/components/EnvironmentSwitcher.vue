<script setup lang="ts">
import type { EffectiveSafetyPolicy } from '@suite/contracts';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { Check, ChevronDown } from '@lucide/vue';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ConnectionColorDot from '#app/shared/components/ConnectionColorDot.vue';
import { useShell } from '#app/shell/use-shell';
import { useProjectsFlag } from '../composables/flag';
import { showProject } from '../composables/page';
import { protectionSentence } from '../composables/protection';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';

// The environment switcher, just under the Project switcher in the app's sidebar (UI design pass §1.1): a slim line
// with the active environment's coloured dot, its name and a chevron. Hidden without a Project, or when the Project's
// one environment is Local. Its menu lists the Project's environments, each with its dot, its name and one quiet line
// saying what its protection does (the Projects page's sentence), a check on the current one, then Edit environments….
// The title bar's environment chip opens the same menu (projects.switchEnvironment). Collapsed, it is the dot alone,
// with the environment in its tooltip.
const props = defineProps<{ collapsed?: boolean }>();
const ctx = useShell();
const flag = useProjectsFlag();
const { t, locale } = useI18n();
const store = useProjectsStore();
const ui = useProjectsUiStore();

const environments = computed(() => store.active?.project.environments ?? []);
const current = computed(() => store.active?.environment ?? null);
const shown = computed(() => flag.value && store.environmentSwitchable);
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
const protection = (key: string): string => {
  const policy = policies.value.get(key);
  return policy ? protectionSentence(policy, t, locale.value) : '';
};
</script>

<template>
  <CommonDropdownMenu v-if="shown && current" v-model:open="ui.environmentMenu">
    <CommonTooltip :disabled="!props.collapsed">
      <CommonTooltipTrigger as-child>
        <CommonDropdownMenuTrigger as-child>
          <CommonButton
            variant="ghost"
            class="text-text-2 hover:bg-surface-3 hover:text-text dark:hover:bg-surface-3 mt-1 h-[30px] min-w-0 rounded-[8px] font-normal"
            :class="props.collapsed ? 'size-[30px] self-center p-0' : 'w-full justify-start gap-2 px-2.5'"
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
          </CommonButton>
        </CommonDropdownMenuTrigger>
      </CommonTooltipTrigger>
      <CommonTooltipContent side="right">{{ label }}</CommonTooltipContent>
    </CommonTooltip>
    <CommonDropdownMenuContent
      align="start"
      :side="props.collapsed ? 'right' : 'bottom'"
      class="w-72 max-w-80"
      data-testid="projects.environment.menu"
    >
      <CommonDropdownMenuItem
        v-for="item in environments"
        :key="item.key"
        class="items-start"
        :data-testid="`projects.environment.${item.key}`"
        @select="store.selectEnvironment(item.key)"
      >
        <Check
          class="mt-0.5 size-3.5 shrink-0"
          :class="current.key === item.key ? '' : 'invisible'"
          aria-hidden="true"
        />
        <ConnectionColorDot class="mt-1.5 size-2 shrink-0" :color="null" :environment="item.tag" />
        <span class="grid min-w-0 gap-0.5">
          <span class="truncate" translate="no">{{ item.name }}</span>
          <span
            v-if="protection(item.key)"
            class="text-text-3 text-xs"
            :data-testid="`projects.environment.${item.key}.protection`"
            >{{ protection(item.key) }}</span
          >
        </span>
      </CommonDropdownMenuItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuItem
        data-testid="projects.environment.edit"
        @select="store.active && showProject(ctx.pages, store.active.project.id, { environments: true })"
      >
        {{ t('projects.command.editEnvironments') }}
      </CommonDropdownMenuItem>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>
