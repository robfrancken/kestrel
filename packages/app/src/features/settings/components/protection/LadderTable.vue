<script setup lang="ts">
import {
  DEFAULT_SAFETY_LADDER,
  EnvironmentTagSchema,
  RISK_CLASSES,
  rungRank,
  RUNGS,
  type EnvironmentTag,
  type RiskClass,
  type Rung,
  type SafetyLadder,
} from '@suite/contracts';
import {
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSwitch,
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// The user's own safety ladder (suite principles §4.2): one rung per environment tag and risk class, and the
// read-only-by-default flag. Personal rungs may go either way; a rung or flag looser than the default says so. The
// selects keep their natural width, so a rung's name is never cut: the table scrolls sideways when the window is too
// narrow.
const props = defineProps<{ ladder: SafetyLadder }>();
const emit = defineEmits<{ change: [ladder: SafetyLadder] }>();
const { t } = useI18n();

const TAGS = EnvironmentTagSchema.options;

const looser = (tag: EnvironmentTag, riskClass: RiskClass): boolean =>
  rungRank(props.ladder[tag][riskClass]) < rungRank(DEFAULT_SAFETY_LADDER[tag][riskClass]);
const looserReadOnly = (tag: EnvironmentTag): boolean =>
  DEFAULT_SAFETY_LADDER[tag].readOnlyByDefault && !props.ladder[tag].readOnlyByDefault;

function set(tag: EnvironmentTag, change: Partial<SafetyLadder[EnvironmentTag]>): void {
  emit('change', { ...structuredClone(props.ladder), [tag]: { ...props.ladder[tag], ...change } });
}

const onRung = (tag: EnvironmentTag, riskClass: RiskClass, event: Event): void =>
  set(tag, { [riskClass]: (event.target as HTMLSelectElement).value as Rung });
</script>

<template>
  <div class="flex flex-col gap-3">
    <CommonTable data-testid="settings.protection.ladder">
      <CommonTableHeader>
        <CommonTableRow>
          <CommonTableHead>{{ t('settings.protection.environment') }}</CommonTableHead>
          <CommonTableHead v-for="riskClass in RISK_CLASSES" :key="riskClass">{{
            t(`shell.riskClass.${riskClass}`)
          }}</CommonTableHead>
          <CommonTableHead class="min-w-32 whitespace-normal">{{
            t('settings.protection.readOnly')
          }}</CommonTableHead>
        </CommonTableRow>
      </CommonTableHeader>
      <CommonTableBody>
        <CommonTableRow v-for="tag in TAGS" :key="tag" :data-testid="`settings.protection.row.${tag}`">
          <CommonTableCell class="font-medium">{{ t(`shell.environment.${tag}`) }}</CommonTableCell>
          <CommonTableCell v-for="riskClass in RISK_CLASSES" :key="riskClass" class="px-1 align-top">
            <CommonNativeSelect
              class="h-8 w-auto py-1 pl-2 text-xs"
              :model-value="ladder[tag][riskClass]"
              :aria-label="
                t('settings.protection.cellLabel', {
                  environment: t(`shell.environment.${tag}`),
                  riskClass: t(`shell.riskClass.${riskClass}`),
                })
              "
              :data-testid="`settings.protection.rung.${tag}.${riskClass}`"
              @change="onRung(tag, riskClass, $event)"
            >
              <CommonNativeSelectOption v-for="rung in RUNGS" :key="rung" :value="rung">{{
                t(`settings.protection.rung.${rung}`)
              }}</CommonNativeSelectOption>
            </CommonNativeSelect>
            <p
              v-if="looser(tag, riskClass)"
              class="text-warning mt-1 text-xs"
              :data-testid="`settings.protection.looser.${tag}.${riskClass}`"
            >
              {{ t('settings.protection.looser') }}
            </p>
          </CommonTableCell>
          <CommonTableCell class="align-top">
            <CommonSwitch
              :model-value="ladder[tag].readOnlyByDefault"
              :aria-label="
                t('settings.protection.readOnlyLabel', { environment: t(`shell.environment.${tag}`) })
              "
              :data-testid="`settings.protection.readOnly.${tag}`"
              @update:model-value="(value: boolean) => set(tag, { readOnlyByDefault: value })"
            />
            <p
              v-if="looserReadOnly(tag)"
              class="text-warning mt-1 text-xs"
              :data-testid="`settings.protection.looser.${tag}.readOnly`"
            >
              {{ t('settings.protection.looser') }}
            </p>
          </CommonTableCell>
        </CommonTableRow>
      </CommonTableBody>
    </CommonTable>
    <dl
      class="text-text-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs"
      data-testid="settings.protection.help"
    >
      <template v-for="rung in RUNGS" :key="rung">
        <dt class="text-text font-medium">{{ t(`settings.protection.rung.${rung}`) }}</dt>
        <dd>{{ t(`settings.protection.rungHelp.${rung}`) }}</dd>
      </template>
      <dt class="text-text font-medium">{{ t('settings.protection.readOnly') }}</dt>
      <dd>{{ t('settings.protection.readOnlyHelp') }}</dd>
    </dl>
  </div>
</template>
