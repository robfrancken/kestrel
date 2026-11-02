<script setup lang="ts">
import { CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionDraftStore } from '../stores/draft';
import FieldError from './FieldError.vue';
import KubernetesFields from './KubernetesFields.vue';
import { blankTunnel, TUNNEL_KINDS, type TunnelKind } from './rules';
import SsmFields from './SsmFields.vue';
import { useCloudFormStore } from './store';

// A cloud tunnel instead of SSH (WP 5.19 plan §3.10): none, an AWS Systems Manager port forward, or a Kubernetes
// port-forward, run by the user's own aws and kubectl. A connection can't use SSH and a cloud tunnel together
// (`cloudConflict`'s `tunnelConflict`), so while SSH hops are set this select is disabled, and SshSection is while a
// tunnel is set; each says why.
defineProps<{ errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const cloud = useCloudFormStore();
const { t } = useI18n();

const kind = computed<TunnelKind | 'none'>(() => store.draft?.tunnel?.kind ?? 'none');
const sshSet = computed(() => (store.draft?.ssh?.hops.length ?? 0) > 0);

function choose(next: string): void {
  const draft = store.draft;
  if (!draft) return;
  cloud.accessKey.tunnel = false;
  draft.tunnel = next === 'none' ? null : blankTunnel(next as TunnelKind, draft, store.driver);
}
</script>

<template>
  <fieldset v-if="store.draft" class="grid gap-3">
    <legend class="sr-only">{{ t('connections.cloud.tunnel.title') }}</legend>
    <div class="grid gap-1">
      <CommonLabel for="connections-cloud-tunnel-kind">{{ t('connections.cloud.tunnel.kind') }}</CommonLabel>
      <CommonNativeSelect
        id="connections-cloud-tunnel-kind"
        class="w-full"
        :model-value="kind"
        :disabled="sshSet"
        data-testid="connections.cloud.tunnel.kind"
        @change="(e: Event) => choose((e.target as HTMLSelectElement).value)"
      >
        <CommonNativeSelectOption value="none">{{
          t('connections.cloud.tunnel.none')
        }}</CommonNativeSelectOption>
        <CommonNativeSelectOption v-for="option in TUNNEL_KINDS" :key="option" :value="option">{{
          t(`connections.cloud.tunnel.kinds.${option}`)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
      <p v-if="sshSet" class="text-muted-foreground text-xs" data-testid="connections.cloud.tunnel.conflict">
        {{ t('connections.cloud.tunnel.sshSet') }}
      </p>
      <FieldError :errors="errors" field="tunnel" />
    </div>
    <SsmFields v-if="kind === 'awsSsm'" :errors="errors" />
    <KubernetesFields v-else-if="kind === 'kubernetes'" :errors="errors" />
  </fieldset>
</template>
