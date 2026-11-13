<script setup lang="ts">
import { CommonIconTile, CommonRadioCard, CommonRadioCardGroup } from '@suite/ui-kit';
import { Cloud, Layers, X } from '@lucide/vue';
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
// (`cloudConflict`'s `tunnelConflict`), so while SSH hops are set these picks are disabled, and SshSection is while a
// tunnel is set; each says why. UI-27 (board NebCloud): the choices are pick cards with a tile and one line each.
defineProps<{ errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const cloud = useCloudFormStore();
const { t } = useI18n();

const kind = computed<TunnelKind | 'none'>(() => store.draft?.tunnel?.kind ?? 'none');
const sshSet = computed(() => store.sshOn);
const TONE = { none: 'neutral', awsSsm: 'warning', kubernetes: 'info' } as const;
const ICON = { none: X, awsSsm: Cloud, kubernetes: Layers } as const;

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
      <span
        id="connections-cloud-tunnel-kind"
        class="text-text-3 text-xs font-medium tracking-wide uppercase"
        >{{ t('connections.cloud.tunnel.kind') }}</span
      >
      <CommonRadioCardGroup
        :model-value="kind"
        :disabled="sshSet"
        class="grid grid-cols-1 gap-2 sm:grid-cols-3"
        aria-labelledby="connections-cloud-tunnel-kind"
        data-testid="connections.cloud.tunnel.kind"
        @update:model-value="(value) => choose(String(value))"
      >
        <CommonRadioCard
          v-for="option in ['none', ...TUNNEL_KINDS]"
          :key="option"
          :value="option"
          :data-testid="`connections.cloud.tunnel.kind.${option}`"
        >
          <template #title>
            <CommonIconTile :size="30" :tone="TONE[option as keyof typeof TONE]"
              ><component :is="ICON[option as keyof typeof ICON]" aria-hidden="true"
            /></CommonIconTile>
            {{
              option === 'none'
                ? t('connections.cloud.tunnel.none')
                : t(`connections.cloud.tunnel.kinds.${option}`)
            }}
          </template>
          {{ t(`connections.cloud.tunnel.help.${option}`) }}
        </CommonRadioCard>
      </CommonRadioCardGroup>
      <p v-if="sshSet" class="text-muted-foreground text-xs" data-testid="connections.cloud.tunnel.conflict">
        {{ t('connections.cloud.tunnel.sshSet') }}
      </p>
      <FieldError :errors="errors" field="tunnel" />
    </div>
    <SsmFields v-if="kind === 'awsSsm'" :errors="errors" />
    <KubernetesFields v-else-if="kind === 'kubernetes'" :errors="errors" />
  </fieldset>
</template>
