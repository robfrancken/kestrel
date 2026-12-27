<script setup lang="ts">
import { Cloud, Layers, X } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { SECTION_LABEL } from '../components/form/cards';
import PickCards from '../components/form/PickCards.vue';
import { useConnectionDraftStore } from '../stores/draft';
import FieldError from './FieldError.vue';
import KubernetesFields from './KubernetesFields.vue';
import { blankTunnel, TUNNEL_KINDS, type TunnelKind } from './rules';
import SsmFields from './SsmFields.vue';
import { useCloudFormStore } from './store';

// A cloud tunnel instead of SSH (WP 5.19 plan §3.10): none, an AWS Systems Manager port forward, or a Kubernetes
// port-forward, run by the user's own aws and kubectl. A connection can't use SSH and a cloud tunnel together
// (`cloudConflict`'s `tunnelConflict`), so while SSH hops are set these picks are disabled, and SshSection is while a
// tunnel is set; each says why. UI-27 (board NebCloud): the choices are pick cards with a small icon and one line each,
// drawn as the form's other cards (board NebAdd).
defineProps<{ errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const cloud = useCloudFormStore();
const { t } = useI18n();

const kind = computed<TunnelKind | 'none'>(() => store.draft?.tunnel?.kind ?? 'none');
const sshSet = computed(() => store.sshOn);
const ICON = { none: X, awsSsm: Cloud, kubernetes: Layers } as const;
const OPTIONS: readonly (TunnelKind | 'none')[] = ['none', ...TUNNEL_KINDS];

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
    <div class="grid gap-2">
      <span id="connections-cloud-tunnel-kind" :class="SECTION_LABEL">{{
        t('connections.cloud.tunnel.kind')
      }}</span>
      <PickCards
        :model-value="kind"
        :options="OPTIONS"
        :disabled="sshSet"
        test-id="connections.cloud.tunnel.kind"
        labelledby="connections-cloud-tunnel-kind"
        class="grid grid-cols-1 gap-2 sm:grid-cols-3"
        @update:model-value="choose"
      >
        <template #title="{ option }">
          <component :is="ICON[option]" class="text-text-2 size-4 shrink-0" aria-hidden="true" />
          {{
            option === 'none'
              ? t('connections.cloud.tunnel.none')
              : t(`connections.cloud.tunnel.kinds.${option}`)
          }}
        </template>
        <template #default="{ option }">{{ t(`connections.cloud.tunnel.help.${option}`) }}</template>
      </PickCards>
      <p v-if="sshSet" class="text-muted-foreground text-xs" data-testid="connections.cloud.tunnel.conflict">
        {{ t('connections.cloud.tunnel.sshSet') }}
      </p>
      <FieldError :errors="errors" field="tunnel" />
    </div>
    <SsmFields v-if="kind === 'awsSsm'" :errors="errors" />
    <KubernetesFields v-else-if="kind === 'kubernetes'" :errors="errors" />
  </fieldset>
</template>
