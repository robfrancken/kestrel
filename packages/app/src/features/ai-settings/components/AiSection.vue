<script setup lang="ts">
import type { AiProvider } from '@suite/contracts';
import { Gauge, ScrollText, ShieldCheck, Sparkles } from '@lucide/vue';
import { CommonCard, CommonChip, CommonIconTile, CommonLabel, CommonSwitch } from '@suite/ui-kit';
import { onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import SettingNumberField from '#app/shared/components/SettingNumberField.vue';
import { useCore, useShell } from '#app/shell/use-shell';
import { useAiSettings } from '../composables/ai-settings';
import type { PresetId } from '../composables/providers';
import AiConnections from './AiConnections.vue';
import PolicyDialog from './PolicyDialog.vue';
import PolicyText from './PolicyText.vue';
import ProviderDialog from './ProviderDialog.vue';
import ProviderList from './ProviderList.vue';

// Settings → AI (WP 5.16 plan §3.8): Use AI behind the data policy, the providers, each connection's opt-in, the
// limits and the policy again. The core holds the switch, the providers, their keys and the access; this section only
// shows and changes them. Everything a user or a provider wrote (names, models, errors) shows as text only. Settings
// v2 (board SetAI): a blue card says what AI sees, as chips; the switch, the limits and the policy are cards.

/** What AI sees, as the blue card's chips (board SetAI v2). */
const SEES = ['query', 'plan', 'rows', 'noPasswords'] as const;

const LIMITS = [
  { key: 'ai.maxContextTokens', field: 'maxContextTokens', min: 1000, max: 200_000 },
  { key: 'ai.maxOutputTokens', field: 'maxOutputTokens', min: 256, max: 32_000 },
] as const;

const shell = useShell();
const { t } = useI18n();
const ai = useAiSettings(useCore());
onMounted(() => void ai.load());

const failed = (cause: unknown): void =>
  shell.toasts.show({
    kind: 'error',
    title: t('ai-settings.saveFailed'),
    ...(cause instanceof Error ? { reason: errorText(cause, shell.i18n) } : {}),
  });
/** Runs a change, saying so in a toast when the core refuses it. */
const change = (run: () => Promise<unknown>): Promise<void> => run().then(() => undefined, failed);

/** Turning AI on shows the data policy first; turning it off needs nothing. */
const asking = shallowRef(false);
function setEnabled(enabled: boolean): void {
  if (enabled) asking.value = true;
  else void change(() => ai.setEnabled(false));
}
function turnOn(): void {
  asking.value = false;
  void change(() => ai.setEnabled(true));
}

const editing = shallowRef<{ provider: AiProvider } | { preset: PresetId } | null>(null);
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="ai-settings.section">
    <CommonCard
      class="bg-info-soft dark:bg-info-soft flex-row items-center gap-3.5 p-4"
      :title="t('ai-settings.intro')"
      data-testid="ai-settings.intro"
    >
      <CommonIconTile tone="info" :size="40"><ShieldCheck aria-hidden="true" /></CommonIconTile>
      <div class="min-w-0 flex-1">
        <p class="text-text m-0 font-semibold">{{ t('ai-settings.sees.title') }}</p>
        <div class="mt-1.5 flex flex-wrap gap-1.5">
          <CommonChip v-for="what in SEES" :key="what">{{ t(`ai-settings.sees.${what}`) }}</CommonChip>
        </div>
      </div>
    </CommonCard>
    <ErrorBlock v-if="ai.error.value" :error="ai.error.value" :title="t('ai-settings.loadFailed')" />

    <template v-if="ai.status.value">
      <CommonCard class="flex-row items-center gap-3 p-4" data-testid="ai-settings.switch">
        <CommonIconTile applet="code" :size="30"><Sparkles aria-hidden="true" /></CommonIconTile>
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <CommonLabel for="ai-settings-enabled">{{ t('ai-settings.switch.label') }}</CommonLabel>
          <p class="text-text-2 m-0 text-xs">{{ t('ai-settings.switch.description') }}</p>
        </div>
        <CommonSwitch
          id="ai-settings-enabled"
          :model-value="ai.status.value.enabled"
          data-testid="ai-settings.enabled"
          @update:model-value="setEnabled"
        />
      </CommonCard>
      <ProviderList
        :providers="ai.status.value.providers"
        :default-provider-id="ai.status.value.defaultProviderId"
        @add="(preset) => (editing = { preset })"
        @edit="(provider) => (editing = { provider })"
        @remove="(provider) => change(() => ai.removeProvider(provider.id))"
        @set-default="(id) => change(() => ai.setDefault(id))"
      />
      <ProviderDialog
        :request="editing"
        :enabled="ai.status.value.enabled"
        :settings="ai"
        @close="editing = null"
      />
    </template>

    <AiConnections :groups="ai.groups.value" :set-access="ai.setAccess" @failed="failed" />

    <CommonCard class="gap-4 p-4" data-testid="ai-settings.limits">
      <h4 class="text-text m-0 flex items-center gap-2 text-sm font-semibold">
        <Gauge class="text-text-3 size-4 shrink-0" aria-hidden="true" />{{ t('ai-settings.limits.heading') }}
      </h4>
      <SettingNumberField
        v-for="limit in LIMITS"
        :key="limit.key"
        :setting-key="limit.key"
        :testid="`ai-settings.limits.${limit.field}`"
        :min="limit.min"
        :max="limit.max"
        :invalid-text="t('ai-settings.limits.invalid', { min: limit.min, max: limit.max })"
      />
    </CommonCard>

    <CommonCard class="gap-2 p-4" data-testid="ai-settings.policyText">
      <h4 class="text-text m-0 flex items-center gap-2 text-sm font-semibold">
        <ScrollText class="text-text-3 size-4 shrink-0" aria-hidden="true" />{{
          t('ai-settings.policy.heading')
        }}
      </h4>
      <PolicyText class="text-text-2" />
    </CommonCard>

    <PolicyDialog :open="asking" @confirm="turnOn" @cancel="asking = false" />
  </div>
</template>
