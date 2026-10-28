<script setup lang="ts">
import type { SslConfig } from '@suite/contracts';
import { CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';
import FileInput from '#app/shared/components/FileInput.vue';

// TLS: the mode, and the CA, client-certificate and client-key files (WP 1.11 scope item 2). An engine whose modes
// differ from the usual says so (`connections.tls.engines.<engine>`): on SQL Server, Prefer and Require encrypt
// without checking the certificate, and nothing falls back to plain text (review of #452).
const store = useConnectionDraftStore();
const i18n = useI18n();
const { t } = i18n;
const MODES: SslConfig['mode'][] = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'];
const FILES = ['caFile', 'certFile', 'keyFile'] as const;

const engineKey = (rest: string): string => `connections.tls.engines.${store.draft?.engine ?? ''}.${rest}`;
const modeLabel = (mode: SslConfig['mode']): string =>
  i18n.te(engineKey(`modes.${mode}`)) ? t(engineKey(`modes.${mode}`)) : t(`connections.tls.modes.${mode}`);
const help = computed(() => (i18n.te(engineKey('help')) ? t(engineKey('help')) : null));
</script>

<template>
  <fieldset v-if="store.draft" class="grid gap-3">
    <legend class="mb-2 text-sm font-medium">{{ t('connections.tls.title') }}</legend>
    <div class="grid gap-1">
      <CommonLabel for="connections-form-tls-mode">{{ t('connections.tls.mode') }}</CommonLabel>
      <CommonNativeSelect
        id="connections-form-tls-mode"
        v-model="store.draft.ssl.mode"
        class="w-full"
        data-testid="connections.form.tls.mode"
      >
        <CommonNativeSelectOption v-for="mode in MODES" :key="mode" :value="mode">{{
          modeLabel(mode)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
      <p v-if="help" class="text-muted-foreground text-xs" data-testid="connections.form.tls.help">
        {{ help }}
      </p>
    </div>
    <div v-for="file in FILES" :key="file" class="grid gap-1">
      <CommonLabel :for="`connections-form-tls-${file}`">{{ t(`connections.tls.${file}`) }}</CommonLabel>
      <FileInput
        :id="`connections-form-tls-${file}`"
        :test-id="`connections.form.tls.${file}`"
        grant="key"
        :model-value="store.draft.ssl[file]"
        @update:model-value="(v) => store.draft && (store.draft.ssl[file] = v)"
      />
    </div>
  </fieldset>
</template>
