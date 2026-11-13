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
import { Code, Lock, PenLine, Rocket, Server, Shield, Trash2 } from '@lucide/vue';
import {
  CommonCard,
  CommonIconTile,
  CommonMoreFold,
  CommonSegmented,
  CommonSettingRow,
  CommonSwitch,
  CommonToggleGroup,
  CommonToggleGroupItem,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed, shallowRef, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

// The user's own safety ladder (suite principles §4.2; UI design pass §2, board "Settings · Protected environments"):
// pick an environment, then one row per risk class that reads as a sentence ("In Production, before {brand}… changes
// data") with its rung, and the read-only-by-default flag. Personal rungs may go either way; a rung or flag looser
// than the default says so under its row. Settings v2 (board SetProtection): the rows sit in one card headed by that
// sentence's start, each led by its action's tile, and the rung is a level control whose chosen step fills with its
// colour (Allow green, Confirm amber, Preview first blue, Type the name and Block red).
const props = defineProps<{ ladder: SafetyLadder }>();
const emit = defineEmits<{ change: [ladder: SafetyLadder] }>();
const { t } = useI18n();

const TAGS = EnvironmentTagSchema.options;
// Production first: it is the one people come here for.
const tag = shallowRef<EnvironmentTag>('production');

const looser = (riskClass: RiskClass): boolean =>
  rungRank(props.ladder[tag.value][riskClass]) < rungRank(DEFAULT_SAFETY_LADDER[tag.value][riskClass]);
const looserReadOnly = (): boolean =>
  DEFAULT_SAFETY_LADDER[tag.value].readOnlyByDefault && !props.ladder[tag.value].readOnlyByDefault;

function set(change: Partial<SafetyLadder[EnvironmentTag]>): void {
  emit('change', {
    ...structuredClone(props.ladder),
    [tag.value]: { ...props.ladder[tag.value], ...change },
  });
}

const onRung = (riskClass: RiskClass, rung: string): void => set({ [riskClass]: rung as Rung });

const TONE: Record<Rung, CommonStatusTone> = {
  allow: 'success',
  confirm: 'warning',
  preview: 'info',
  typed: 'danger',
  block: 'danger',
};
const rungs = computed(() =>
  RUNGS.map((rung) => ({ value: rung, label: t(`settings.protection.rung.${rung}`), tone: TONE[rung] })),
);
const ICON: Record<RiskClass, Component> = {
  write: PenLine,
  destructive: Trash2,
  execute: Code,
  deploy: Rocket,
  provision: Server,
};

/** A single toggle group can be emptied by pressing the pressed item: keep the environment instead. */
function pick(value: unknown): void {
  if (typeof value === 'string' && (TAGS as readonly string[]).includes(value))
    tag.value = value as EnvironmentTag;
}
</script>

<template>
  <div class="flex flex-col gap-6" data-testid="settings.protection.ladder">
    <CommonToggleGroup
      type="single"
      variant="outline"
      class="self-start"
      :model-value="tag"
      :aria-label="t('settings.protection.environment')"
      data-testid="settings.protection.environments"
      @update:model-value="pick"
    >
      <CommonToggleGroupItem
        v-for="each in TAGS"
        :key="each"
        :value="each"
        class="gap-1.5 px-3"
        :data-testid="`settings.protection.env.${each}`"
      >
        <span
          aria-hidden="true"
          class="size-[7px] rounded-full"
          :style="{ background: `var(--env-${each})` }"
        />
        {{ t(`shell.environment.${each}`) }}
      </CommonToggleGroupItem>
    </CommonToggleGroup>

    <CommonCard
      class="gap-0 px-4 py-1"
      role="group"
      :aria-label="t(`shell.environment.${tag}`)"
      :data-testid="`settings.protection.row.${tag}`"
    >
      <h3
        class="text-text m-0 flex items-center gap-2 pt-3 pb-1 text-sm font-semibold"
        data-testid="settings.protection.lead"
      >
        <Shield class="text-text-3 size-4 shrink-0" aria-hidden="true" />
        {{ t('settings.protection.lead', { environment: t(`shell.environment.${tag}`) }) }}
      </h3>
      <CommonSettingRow
        v-for="riskClass in RISK_CLASSES"
        :id="`settings-protection-${tag}-${riskClass}`"
        :key="`${tag}.${riskClass}`"
        :label="t(`settings.protection.action.${riskClass}`)"
        :help="t(`settings.protection.actionHelp.${riskClass}`)"
      >
        <template #lead>
          <CommonIconTile :size="30"><component :is="ICON[riskClass]" aria-hidden="true" /></CommonIconTile>
        </template>
        <template #default="{ id, labelId, describedBy }">
          <CommonSegmented
            :id="id"
            :model-value="ladder[tag][riskClass]"
            :options="rungs"
            :aria-labelledby="labelId"
            :aria-describedby="describedBy"
            :data-testid="`settings.protection.rung.${tag}.${riskClass}`"
            @update:model-value="onRung(riskClass, $event)"
          />
        </template>
        <template v-if="looser(riskClass)" #message>
          <p class="text-warning text-xs" :data-testid="`settings.protection.looser.${tag}.${riskClass}`">
            {{ t('settings.protection.looser') }}
          </p>
        </template>
      </CommonSettingRow>
      <CommonSettingRow
        :id="`settings-protection-${tag}-readOnly`"
        :label="t('settings.protection.readOnly')"
        :help="t('settings.protection.readOnlyHelp')"
      >
        <template #lead>
          <CommonIconTile :size="30"><Lock aria-hidden="true" /></CommonIconTile>
        </template>
        <template #default="{ id, describedBy }">
          <CommonSwitch
            :id="id"
            :model-value="ladder[tag].readOnlyByDefault"
            :aria-describedby="describedBy"
            :data-testid="`settings.protection.readOnly.${tag}`"
            @update:model-value="(value: boolean) => set({ readOnlyByDefault: value })"
          />
        </template>
        <template v-if="looserReadOnly()" #message>
          <p class="text-warning text-xs" :data-testid="`settings.protection.looser.${tag}.readOnly`">
            {{ t('settings.protection.looser') }}
          </p>
        </template>
      </CommonSettingRow>
    </CommonCard>

    <CommonMoreFold :label="t('settings.protection.whatChoicesMean')" data-testid="settings.protection.more">
      <dl
        class="text-text-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs"
        data-testid="settings.protection.help"
      >
        <template v-for="rung in RUNGS" :key="rung">
          <dt class="text-text font-medium">{{ t(`settings.protection.rung.${rung}`) }}</dt>
          <dd>{{ t(`settings.protection.rungHelp.${rung}`) }}</dd>
        </template>
      </dl>
    </CommonMoreFold>
  </div>
</template>
