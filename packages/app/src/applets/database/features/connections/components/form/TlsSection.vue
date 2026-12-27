<script setup lang="ts">
import type { SslConfig } from '@suite/contracts';
import { CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';
import FileInput from '#app/shared/components/FileInput.vue';

// TLS: the mode, and the CA, client-certificate and client-key files (WP 1.11 scope item 2).
const store = useConnectionDraftStore();
const { t } = useI18n();
const MODES: SslConfig['mode'][] = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'];
const FILES = ['caFile', 'certFile', 'keyFile'] as const;
</script>

<template>
  <fieldset v-if="store.draft" class="grid gap-3">
    <legend class="mb-2 text-sm font-medium">{{ t('connections.tls.title') }}</legend>
    <div class="grid gap-1">
      <CommonLabel for="connections-form-tls-mode">{{ t('connections.tls.mode') }}</CommonLabel>
      <CommonNativeSelect
        id="connections-form-tls-mode"
        v-model="store.draft.ssl.mode"
        size="form"
        class="w-full"
        data-testid="connections.form.tls.mode"
      >
        <CommonNativeSelectOption v-for="mode in MODES" :key="mode" :value="mode">{{
          t(`connections.tls.modes.${mode}`)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <div v-for="file in FILES" :key="file" class="grid gap-1">
      <CommonLabel :for="`connections-form-tls-${file}`">{{ t(`connections.tls.${file}`) }}</CommonLabel>
      <FileInput
        :id="`connections-form-tls-${file}`"
        size="form"
        :test-id="`connections.form.tls.${file}`"
        grant="key"
        :model-value="store.draft.ssl[file]"
        @update:model-value="(v) => store.draft && (store.draft.ssl[file] = v)"
      />
    </div>
  </fieldset>
</template>
