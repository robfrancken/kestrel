<script setup lang="ts">
import type { EnvironmentTag } from '@suite/contracts';
import { CommonBadge, CommonMetaLine } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { executionDanger } from '../execution-danger';
import EnvironmentBadge from './EnvironmentBadge.vue';

// The head of a dialog that asks before SQL runs (UI-33, board PatDialogs: Production), for the shell's default
// execution confirm and the database's own: the question (the default slot, which the dialog fills with its title),
// then one quiet line of facts: the environment, the statement count in words and "Destructive" as a red badge when a
// statement destroys data. No tile (calm-UI pass 10): the environment's own badge, "Destructive" and the dialog's red
// button already say how loud it is, by the shared `executionDanger` rule. It only shows: what is asked, when, and
// what must be typed stay with the dialog. Each part's test id is `testIdPrefix` plus `.badges`, `.environment`,
// `.count` and `.destructiveBadge`, so each dialog keeps its own. A dialog whose app translates through its own
// function passes it as `t`; the count picks its form here rather than through the plural API, so both ways read it
// the same.
const props = defineProps<{
  environment: EnvironmentTag;
  statements: readonly { classification: { destructive: boolean } }[];
  testIdPrefix: string;
  /** The dialog's own translate function, where its app's i18n isn't the component's (the database's dialog). */
  t?: (key: string, params?: Record<string, unknown>) => string;
}>();
const i18n = useI18n();
const t = (key: string, params?: Record<string, unknown>): string =>
  props.t ? props.t(key, params) : i18n.t(key, params ?? {});

const danger = computed(() => executionDanger(props));
const count = computed(() => props.statements.length);
</script>

<template>
  <slot />
  <CommonMetaLine class="text-xs" :data-testid="`${testIdPrefix}.badges`">
    <span class="inline-flex" :data-testid="`${testIdPrefix}.environment`"
      ><EnvironmentBadge :environment="environment"
    /></span>
    <span :data-testid="`${testIdPrefix}.count`">{{
      count === 1 ? t('shell.dialog.execution.countOne') : t('shell.dialog.execution.count', { count })
    }}</span>
    <CommonBadge
      v-if="danger.destructive"
      tone="danger"
      :dot="false"
      :data-testid="`${testIdPrefix}.destructiveBadge`"
      >{{ t('shell.dialog.execution.destructive') }}</CommonBadge
    >
  </CommonMetaLine>
</template>
