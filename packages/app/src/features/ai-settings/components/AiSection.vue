<script setup lang="ts">
import type { AiProvider } from '@suite/contracts';
import { CommonLabel, CommonSwitch } from '@suite/ui-kit';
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
// shows and changes them. Everything a user or a provider wrote (names, models, errors) shows as text only.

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
    ...(cause instanceof Error ? { description: errorText(cause, shell.i18n) } : {}),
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
  <div class="flex flex-col gap-8" data-testid="ai-settings.section">
    <p class="text-text-2 text-sm" data-testid="ai-settings.intro">{{ t('ai-settings.intro') }}</p>
    <ErrorBlock v-if="ai.error.value" :error="ai.error.value" :title="t('ai-settings.loadFailed')" />

    <template v-if="ai.status.value">
      <section class="flex items-start gap-3" data-testid="ai-settings.switch">
        <CommonSwitch
          id="ai-settings-enabled"
          :model-value="ai.status.value.enabled"
          data-testid="ai-settings.enabled"
          @update:model-value="setEnabled"
        />
        <div class="flex min-w-0 flex-col gap-1">
          <CommonLabel for="ai-settings-enabled">{{ t('ai-settings.switch.label') }}</CommonLabel>
          <p class="text-text-2 text-sm">{{ t('ai-settings.switch.description') }}</p>
        </div>
      </section>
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

    <section class="flex flex-col gap-4" data-testid="ai-settings.limits">
      <h4 class="text-text text-sm font-medium">{{ t('ai-settings.limits.heading') }}</h4>
      <SettingNumberField
        v-for="limit in LIMITS"
        :key="limit.key"
        :setting-key="limit.key"
        :testid="`ai-settings.limits.${limit.field}`"
        :min="limit.min"
        :max="limit.max"
        :invalid-text="t('ai-settings.limits.invalid', { min: limit.min, max: limit.max })"
      />
    </section>

    <section class="flex flex-col gap-2" data-testid="ai-settings.policyText">
      <h4 class="text-text text-sm font-medium">{{ t('ai-settings.policy.heading') }}</h4>
      <PolicyText class="text-text-2" />
    </section>

    <PolicyDialog :open="asking" @confirm="turnOn" @cancel="asking = false" />
  </div>
</template>
