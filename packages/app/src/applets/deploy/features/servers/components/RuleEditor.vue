<script setup lang="ts">
import { Plus, Trash2 } from '@lucide/vue';
import {
  FIREWALL_ACTIONS,
  FIREWALL_PROTOCOLS,
  FIREWALL_RULES_MAX,
  type FirewallRule,
} from '@suite/contracts';
import { CommonButton, CommonInput, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { BLANK_RULE, draftOf, ruleOf, type RuleDraft } from '../composables/view';
import { useChangesStore } from '../stores/changes';

// The firewall's rules as an editable list (plan §3.5, DEPLOY-28), in ufw's order, first match wins. Each row is read
// with the contract's own schema and says which field is wrong. Apply reviews the whole list as one change set; the
// core's lockout guard refuses a list that drops this machine's SSH session before any plan exists, and the change
// set's job reverts by itself unless a fresh connection reaches the Server afterwards. Neither has a switch here.
const props = defineProps<{ rules: readonly FirewallRule[] }>();
const { t } = useI18n();
const changes = useChangesStore();

const drafts = ref<RuleDraft[]>([]);
const reset = (): void => {
  drafts.value = props.rules.map(draftOf);
};
// A refresh brings a new array with the same rules: only a real change on the Server replaces the edits.
watch(() => JSON.stringify(props.rules), reset, { immediate: true });

const parsed = computed(() => drafts.value.map(ruleOf));
const valid = computed(() => parsed.value.every((result) => 'rule' in result));
const dirty = computed(() => JSON.stringify(drafts.value) !== JSON.stringify(props.rules.map(draftOf)));
/** Why Add rule is off: the rule limit. */
const addOff = computed(() =>
  drafts.value.length >= FIREWALL_RULES_MAX
    ? t('deploy.server.off.rulesMax', { n: FIREWALL_RULES_MAX })
    : null,
);
/** Why Review is off: nothing changed, rules to fix, or a change on its way. */
const reviewOff = computed(() =>
  !dirty.value
    ? t('deploy.server.off.rulesSame')
    : !valid.value
      ? t('deploy.server.off.rulesInvalid')
      : changes.busy
        ? t('deploy.server.off.busy')
        : null,
);
/** Both reasons, said once below the buttons. */
const off = computed(() => [addOff.value, reviewOff.value].filter((reason) => reason !== null).join(' '));
const problem = (n: number): keyof RuleDraft | null => {
  const result = parsed.value[n];
  return result && 'field' in result ? result.field : null;
};

const add = (): void => void drafts.value.push({ ...BLANK_RULE });

function apply(): void {
  if (!valid.value) return;
  const rules = parsed.value.flatMap((result) => ('rule' in result ? [result.rule] : []));
  void changes.reviewHere({ area: 'firewall', action: 'apply', rules });
}

const COLUMNS = 'grid-cols-[1.5rem_6.5rem_5rem_5rem_5.5rem_minmax(8rem,1fr)_minmax(6rem,1fr)_2rem]';
const FIELD = 'w-full';
</script>

<template>
  <div class="grid gap-2">
    <div class="text-text-3 grid items-end gap-2 px-1 text-xs" :class="COLUMNS" aria-hidden="true">
      <span />
      <span>{{ t('deploy.server.firewall.field.action') }}</span>
      <span>{{ t('deploy.server.firewall.field.port') }}</span>
      <span>{{ t('deploy.server.firewall.field.toPort') }}</span>
      <span>{{ t('deploy.server.firewall.field.proto') }}</span>
      <span>{{ t('deploy.server.firewall.field.from') }}</span>
      <span>{{ t('deploy.server.firewall.field.comment') }}</span>
      <span />
    </div>
    <ol class="grid gap-1.5" :aria-label="t('deploy.server.firewall.rules')">
      <li
        v-for="(draft, n) in drafts"
        :key="n"
        class="grid items-center gap-2 px-1"
        :class="COLUMNS"
        :data-testid="`deploy.server.firewall.rule.${n}`"
      >
        <span class="text-text-3 text-xs tabular-nums">{{ n + 1 }}</span>
        <CommonNativeSelect
          v-model="draft.action"
          size="form"
          :class="FIELD"
          :aria-label="t('deploy.server.firewall.label.action', { n: n + 1 })"
          :data-testid="`deploy.server.firewall.rule.${n}.action`"
        >
          <CommonNativeSelectOption v-for="action in FIREWALL_ACTIONS" :key="action" :value="action">{{
            t(`deploy.server.firewall.action.${action}`)
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
        <CommonInput
          v-for="field in ['port', 'toPort'] as const"
          :key="field"
          v-model="draft[field]"
          size="form"
          inputmode="numeric"
          autocomplete="off"
          :class="FIELD"
          :aria-label="t(`deploy.server.firewall.label.${field}`, { n: n + 1 })"
          :aria-invalid="problem(n) === field ? true : undefined"
          :data-testid="`deploy.server.firewall.rule.${n}.${field}`"
        />
        <CommonNativeSelect
          v-model="draft.proto"
          size="form"
          :class="FIELD"
          :aria-label="t('deploy.server.firewall.label.proto', { n: n + 1 })"
          :aria-invalid="problem(n) === 'proto' ? true : undefined"
          :data-testid="`deploy.server.firewall.rule.${n}.proto`"
        >
          <CommonNativeSelectOption v-for="proto in FIREWALL_PROTOCOLS" :key="proto" :value="proto">{{
            t(`deploy.server.firewall.proto.${proto}`)
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
        <CommonInput
          v-for="field in ['from', 'comment'] as const"
          :key="field"
          v-model="draft[field]"
          size="form"
          autocomplete="off"
          spellcheck="false"
          :class="[FIELD, 'font-mono']"
          :aria-label="t(`deploy.server.firewall.label.${field}`, { n: n + 1 })"
          :aria-invalid="problem(n) === field ? true : undefined"
          :data-testid="`deploy.server.firewall.rule.${n}.${field}`"
        />
        <CommonButton
          size="icon-xs"
          variant="ghost"
          class="text-text-2"
          :aria-label="t('deploy.server.firewall.label.remove', { n: n + 1 })"
          :title="t('deploy.server.firewall.label.remove', { n: n + 1 })"
          :data-testid="`deploy.server.firewall.rule.${n}.remove`"
          @click="drafts.splice(n, 1)"
        >
          <Trash2 class="size-3.5" aria-hidden="true" />
        </CommonButton>
        <p
          v-if="problem(n)"
          class="text-danger col-span-full pl-8 text-xs"
          role="alert"
          :data-testid="`deploy.server.firewall.rule.${n}.error`"
        >
          {{ t(`deploy.server.firewall.invalid.${problem(n)}`, { n: n + 1 }) }}
        </p>
      </li>
    </ol>
    <p v-if="drafts.length === 0" class="text-text-2 text-sm">{{ t('deploy.server.firewall.empty') }}</p>
    <div class="flex flex-wrap items-center gap-2 pt-1">
      <CommonButton
        size="sm"
        variant="outline"
        :disabled-reason="addOff"
        data-testid="deploy.server.firewall.add"
        @click="add"
      >
        <Plus class="size-3.5" aria-hidden="true" />
        {{ t('deploy.server.firewall.add') }}
      </CommonButton>
      <CommonButton
        v-if="dirty"
        size="sm"
        variant="ghost"
        data-testid="deploy.server.firewall.reset"
        @click="reset"
        >{{ t('deploy.server.firewall.reset') }}</CommonButton
      >
      <CommonButton
        size="sm"
        class="ml-auto"
        :disabled-reason="reviewOff"
        data-testid="deploy.server.firewall.apply"
        @click="apply"
        >{{ t('deploy.server.review') }}</CommonButton
      >
    </div>
    <p v-if="off" class="text-text-3 text-xs" data-testid="deploy.server.firewall.disabledReason">
      {{ off }}
    </p>
  </div>
</template>
