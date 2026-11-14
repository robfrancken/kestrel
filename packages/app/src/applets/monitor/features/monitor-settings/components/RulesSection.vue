<script setup lang="ts">
import type { MonitorRules } from '@suite/contracts';
import { CommonCard, CommonCheckbox, CommonInput, CommonMoreFold, CommonSwitch } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import SettingNumberField from '#app/shared/components/SettingNumberField.vue';
import { useSettingsStore } from '#app/shell/stores/settings';

// Settings → {applet.monitor} → Notifications (monitor applet design §4.11, §5.4): each rule as a sentence with its
// thresholds ("Tell me when security updates wait more than [3] days") and a switch; the host-key rule is always on,
// so it is stated, not offered. How many notifications a server may send an hour folds under More. A number outside
// the rule's range is put back to the nearest one it allows, so the setting always parses.
const { t } = useI18n();
const settings = useSettingsStore();
const rules = computed(() => settings.settings['monitor.rules']);

/** Phase 3's rules, whose sentences arrive with its settings (after WP 16.15). */
type LaterRule = 'rebootFailed';
type Rule = Exclude<keyof MonitorRules, LaterRule>;
/** Each rule's thresholds, in the page's order (Phase 1's, then Phase 2's): its field and range, as the schema bounds it. */
const FIELDS: { [R in Rule]: { field: string; min: number; max: number }[] } = {
  securityUpdates: [
    { field: 'days', min: 1, max: 365 },
    { field: 'reminderDays', min: 1, max: 365 },
  ],
  kernel: [{ field: 'reminderDays', min: 1, max: 365 }],
  serviceDown: [],
  unreachable: [],
  errorSpike: [
    { field: 'minCount', min: 1, max: 100_000 },
    { field: 'factor', min: 1, max: 20 },
  ],
  newErrorGroup: [],
  disk: [{ field: 'pct', min: 50, max: 99 }],
  memory: [
    { field: 'availablePct', min: 1, max: 50 },
    { field: 'samples', min: 1, max: 20 },
  ],
  newLoginAddress: [{ field: 'days', min: 1, max: 365 }],
  vulnerability: [],
  certificate: [
    { field: 'days', min: 1, max: 90 },
    { field: 'criticalDays', min: 1, max: 30 },
  ],
  endOfLife: [],
  hardening: [],
};
const RULES = Object.keys(FIELDS) as Rule[];

async function write<R extends Rule>(rule: R, patch: Partial<MonitorRules[R]>): Promise<void> {
  await settings.set('monitor.rules', { ...rules.value, [rule]: { ...rules.value[rule], ...patch } });
}
function setNumber(rule: Rule, field: string, raw: string, min: number, max: number): void {
  const value = Number(raw);
  if (!Number.isFinite(value)) return;
  const clamped = Math.min(max, Math.max(min, field === 'factor' ? value : Math.round(value)));
  // A certificate's urgent warning comes at or before its first one: moving one moves the other with it.
  if (rule === 'certificate') {
    const { days, criticalDays } = { ...rules.value.certificate, [field]: clamped };
    void write(
      'certificate',
      field === 'days'
        ? { days, criticalDays: Math.min(criticalDays, days) }
        : { days: Math.max(days, criticalDays), criticalDays },
    );
    return;
  }
  void write(rule, { [field]: clamped });
}
const valueOf = (rule: Rule, field: string): number =>
  (rules.value[rule] as unknown as Record<string, number>)[field] ?? 0;
/** The sentence's parts around its thresholds, marked `[field]` in the text: "… wait more than [days] days". */
const partsOf = (rule: Rule): string[] => t(`monitor.settings.rule.${rule}`).split(/\[(\w+)\]/);
</script>

<template>
  <CommonCard class="gap-0 px-4 py-1" data-setting-key="monitor.rules" data-testid="monitor.settings.rules">
    <div
      v-for="rule in RULES"
      :key="rule"
      class="border-line-faint flex items-center justify-between gap-4 border-b py-3"
      :data-testid="`monitor.settings.rules.${rule}`"
    >
      <p class="text-text m-0 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
        <template v-for="(part, i) in partsOf(rule)" :key="i">
          <template v-if="i % 2 === 0">{{ part }}</template>
          <CommonInput
            v-else
            :model-value="String(valueOf(rule, part))"
            type="number"
            inputmode="numeric"
            :min="FIELDS[rule].find((f) => f.field === part)?.min"
            :max="FIELDS[rule].find((f) => f.field === part)?.max"
            class="h-7 w-20 px-2"
            :aria-label="t(`monitor.settings.field.${part}`)"
            :disabled="!rules[rule].enabled"
            :data-testid="`monitor.settings.rules.${rule}.${part}`"
            @change="
              (event: Event) =>
                setNumber(
                  rule,
                  part,
                  (event.target as HTMLInputElement).value,
                  FIELDS[rule].find((f) => f.field === part)?.min ?? 0,
                  FIELDS[rule].find((f) => f.field === part)?.max ?? 0,
                )
            "
          />
        </template>
        <label v-if="rule === 'newErrorGroup'" class="text-text-2 flex items-center gap-1.5">
          <CommonCheckbox
            :model-value="rules.newErrorGroup.allSources"
            :disabled="!rules.newErrorGroup.enabled"
            data-testid="monitor.settings.rules.newErrorGroup.allSources"
            @update:model-value="
              (checked: boolean | 'indeterminate') => write('newErrorGroup', { allSources: checked === true })
            "
          />{{ t('monitor.settings.allSources') }}
        </label>
      </p>
      <CommonSwitch
        :model-value="rules[rule].enabled"
        :aria-label="t(`monitor.rule.${rule}`)"
        :data-testid="`monitor.settings.rules.${rule}.enabled`"
        @update:model-value="(enabled: boolean) => write(rule, { enabled } as Partial<MonitorRules[Rule]>)"
      />
    </div>
    <p
      class="text-text-2 border-line-faint m-0 border-b py-3 text-sm"
      data-testid="monitor.settings.rules.hostKeyChanged"
    >
      {{ t('monitor.settings.hostKeyAlways') }}
    </p>
    <CommonMoreFold
      :label="t('monitor.settings.moreRateLimit')"
      class="py-3"
      data-testid="monitor.settings.rules.more"
    >
      <SettingNumberField
        setting-key="monitor.notifications.perServerPerHour"
        testid="monitor.settings.monitor.notifications.perServerPerHour"
        :min="1"
        :max="60"
        :invalid-text="t('monitor.settings.between', { min: 1, max: 60 })"
      />
    </CommonMoreFold>
  </CommonCard>
</template>
