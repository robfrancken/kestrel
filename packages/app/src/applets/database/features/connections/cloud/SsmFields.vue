<script setup lang="ts">
import { CommonInput, CommonLabel } from '@suite/ui-kit';
import { computed, reactive, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionDraftStore } from '../stores/draft';
import AwsCredentialFields from './AwsCredentialFields.vue';
import FieldError from './FieldError.vue';
import { httpPortThroughTunnel } from './rules';

// An AWS Systems Manager port forward (WP 5.19 plan §3.10): the instance or ECS task to forward through, the database's
// host and port as seen from there (Host and Port until edited), and the AWS credentials.
defineProps<{ errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const { t } = useI18n();

const tunnel = computed(() => (store.draft?.tunnel?.kind === 'awsSsm' ? store.draft.tunnel : null));
const port = (): number | null => store.draft?.port ?? store.driver?.defaultPort ?? null;
// The remote end follows Host and Port while it matches them; editing it stops that.
const follows = reactive({
  host: tunnel.value?.remoteHost === (store.draft?.host ?? ''),
  port: tunnel.value?.remotePort === port(),
});
watch(
  () => store.draft?.host,
  (host) => {
    if (follows.host && tunnel.value) tunnel.value.remoteHost = host ?? '';
  },
);
watch(port, (next) => {
  if (follows.port && tunnel.value && next !== null && !Number.isNaN(next)) tunnel.value.remotePort = next;
});

function setRemoteHost(value: string | number): void {
  follows.host = false;
  if (tunnel.value) tunnel.value.remoteHost = String(value).trim();
}
function setRemotePort(value: string | number): void {
  follows.port = false;
  if (tunnel.value) tunnel.value.remotePort = String(value).trim() === '' ? Number.NaN : Number(value);
}
const httpPort = computed(() => httpPortThroughTunnel(store.draft?.engine ?? ''));
</script>

<template>
  <div v-if="tunnel" class="grid gap-2">
    <div class="grid gap-1">
      <CommonLabel for="connections-cloud-ssm-target">{{ t('connections.cloud.ssm.target') }}</CommonLabel>
      <CommonInput
        id="connections-cloud-ssm-target"
        size="form"
        :model-value="tunnel.target"
        :placeholder="t('connections.cloud.ssm.targetPlaceholder')"
        :aria-invalid="errors['tunnel.target'] !== undefined || undefined"
        data-testid="connections.cloud.ssm.target"
        @update:model-value="(v) => tunnel && (tunnel.target = String(v).trim())"
      />
      <FieldError :errors="errors" field="tunnel.target" />
    </div>
    <div class="grid grid-cols-[1fr_8rem] gap-2">
      <div class="grid gap-1">
        <CommonLabel for="connections-cloud-ssm-remoteHost">{{
          t('connections.cloud.ssm.remoteHost')
        }}</CommonLabel>
        <CommonInput
          id="connections-cloud-ssm-remoteHost"
          size="form"
          :model-value="tunnel.remoteHost"
          :aria-invalid="errors['tunnel.remoteHost'] !== undefined || undefined"
          data-testid="connections.cloud.ssm.remoteHost"
          @update:model-value="setRemoteHost"
        />
        <FieldError :errors="errors" field="tunnel.remoteHost" />
      </div>
      <div class="grid gap-1">
        <CommonLabel for="connections-cloud-ssm-remotePort">{{
          t('connections.cloud.ssm.remotePort')
        }}</CommonLabel>
        <CommonInput
          id="connections-cloud-ssm-remotePort"
          size="form"
          type="number"
          :model-value="Number.isNaN(tunnel.remotePort) ? '' : String(tunnel.remotePort)"
          :aria-invalid="errors['tunnel.remotePort'] !== undefined || undefined"
          data-testid="connections.cloud.ssm.remotePort"
          @update:model-value="setRemotePort"
        />
        <FieldError :errors="errors" field="tunnel.remotePort" />
      </div>
    </div>
    <p
      v-if="httpPort !== null"
      class="text-muted-foreground text-xs"
      data-testid="connections.cloud.ssm.httpPort"
    >
      {{ t('connections.cloud.httpPort', { port: httpPort, engine: store.driver?.displayName ?? '' }) }}
    </p>
    <p class="text-muted-foreground text-xs">{{ t('connections.cloud.ssm.remoteHelp') }}</p>
    <AwsCredentialFields owner="tunnel" base="connections.cloud.ssm" :errors="errors" />
    <p class="text-muted-foreground text-xs" data-testid="connections.cloud.explain.awsSsm">
      {{ t('connections.cloud.explain.awsSsm') }}
    </p>
  </div>
</template>
