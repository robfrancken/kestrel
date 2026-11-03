<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useChangesOff } from '../composables/changes-off';
import { useChangesStore } from '../stores/changes';
import { useServerPageStore } from '../stores/page';
import RuleEditor from './RuleEditor.vue';
import ServerSection from './ServerSection.vue';

// The Server's firewall (plan §3.5, DEPLOY-28): whether ufw is on and its default for incoming traffic, turning it on
// or off, and its rules. Every change is a change set, guarded so this machine's SSH session stays reachable.
const { t } = useI18n();
const page = useServerPageStore();
const changes = useChangesStore();
const changesOff = useChangesOff();
const firewall = computed(() => page.state?.firewall ?? null);
</script>

<template>
  <ServerSection section="firewall">
    <template v-if="firewall">
      <div class="flex flex-wrap items-center gap-2">
        <p class="text-text-2 text-sm" data-testid="deploy.server.firewall.status">
          {{
            t(firewall.active ? 'deploy.server.firewall.active' : 'deploy.server.firewall.inactive', {
              incoming: t(`deploy.server.firewall.incoming.${firewall.defaultIncoming}`),
            })
          }}
        </p>
        <CommonButton
          v-if="firewall.active"
          size="sm"
          variant="outline"
          class="ml-auto"
          :disabled-reason="changesOff"
          data-testid="deploy.server.firewall.disable"
          @click="changes.reviewHere({ area: 'firewall', action: 'disable' })"
          >{{ t('deploy.server.firewall.turnOff') }}</CommonButton
        >
        <CommonButton
          v-else
          size="sm"
          class="ml-auto"
          :disabled-reason="changesOff"
          data-testid="deploy.server.firewall.enable"
          @click="changes.reviewHere({ area: 'firewall', action: 'enable' })"
          >{{ t('deploy.server.firewall.turnOn') }}</CommonButton
        >
      </div>
      <p class="text-text-3 text-xs">{{ t('deploy.server.firewall.guard') }}</p>
      <RuleEditor :rules="firewall.rules" />
    </template>
    <p v-else class="text-text-2 text-sm" data-testid="deploy.server.firewall.unknown">
      {{ t('deploy.server.firewall.unknown') }}
    </p>
  </ServerSection>
</template>
