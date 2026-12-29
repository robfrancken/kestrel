<script setup lang="ts">
import type { AuthConfig } from '@suite/contracts';
import { CommonInput, CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionDraftStore } from '../stores/draft';
import FieldError from './FieldError.vue';

// Google Cloud SQL IAM sign-in (B10, 2.75.0): the instance's connection name and how the user's Cloud SQL Auth Proxy
// reaches it. The proxy is the connection's tunnel, so Host and Port give way to it (rules.ts, fieldsBySignIn).
defineProps<{ errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const { t } = useI18n();

type CloudSqlAuth = Extract<AuthConfig, { kind: 'gcpCloudSqlIam' }>;
const IP_TYPES: readonly CloudSqlAuth['ipType'][] = ['public', 'private', 'psc'];
const auth = computed(() => (store.draft?.auth?.kind === 'gcpCloudSqlIam' ? store.draft.auth : null));
</script>

<template>
  <div v-if="auth" class="grid gap-2">
    <div class="grid grid-cols-[1fr_12rem] gap-2">
      <div class="grid gap-1">
        <CommonLabel for="connections-cloud-cloudSql-instance">{{
          t('connections.cloud.cloudSql.instance')
        }}</CommonLabel>
        <CommonInput
          id="connections-cloud-cloudSql-instance"
          size="form"
          :model-value="auth.instance"
          :placeholder="t('connections.cloud.cloudSql.instancePlaceholder')"
          :aria-invalid="errors['auth.instance'] !== undefined || undefined"
          data-testid="connections.cloud.cloudSql.instance"
          @update:model-value="(v) => auth && (auth.instance = String(v).trim())"
        />
        <FieldError :errors="errors" field="auth.instance" />
      </div>
      <div class="grid content-start gap-1">
        <CommonLabel for="connections-cloud-cloudSql-ipType">{{
          t('connections.cloud.cloudSql.ipType')
        }}</CommonLabel>
        <CommonNativeSelect
          id="connections-cloud-cloudSql-ipType"
          size="form"
          class="w-full"
          :model-value="auth.ipType"
          data-testid="connections.cloud.cloudSql.ipType"
          @change="
            (e: Event) =>
              auth && (auth.ipType = (e.target as HTMLSelectElement).value as CloudSqlAuth['ipType'])
          "
        >
          <CommonNativeSelectOption v-for="ipType in IP_TYPES" :key="ipType" :value="ipType">{{
            t(`connections.cloud.cloudSql.ipTypes.${ipType}`)
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
      </div>
    </div>
    <p class="text-muted-foreground text-xs" data-testid="connections.cloud.explain.gcpCloudSqlIam">
      {{ t('connections.cloud.explain.gcpCloudSqlIam') }}
    </p>
  </div>
</template>
