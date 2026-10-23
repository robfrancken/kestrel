<script setup lang="ts">
import type { FirewallRule } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { SectionRow } from '../composables/view';
import { useServerPageStore } from '../stores/page';
import ServerSection from './ServerSection.vue';

// The Server's firewall (plan §3.5): whether ufw is on, its default for incoming traffic, and its rules in the order
// ufw matches them.
const { t } = useI18n();
const page = useServerPageStore();
const firewall = computed(() => page.state?.firewall ?? null);

const ports = (rule: FirewallRule): string =>
  `${rule.port}${rule.toPort === null ? '' : `:${rule.toPort}`}${rule.proto === 'any' ? '' : `/${rule.proto}`}`;

const rows = computed((): SectionRow[] =>
  (firewall.value?.rules ?? []).map((rule, n) => ({
    key: String(n),
    title: t('deploy.server.firewall.rule', {
      action: t(`deploy.server.firewall.action.${rule.action}`),
      ports: ports(rule),
      from: rule.from === 'any' ? t('deploy.server.firewall.anywhere') : rule.from,
    }),
    details: rule.comment === '' ? [] : [{ text: rule.comment }],
  })),
);
</script>

<template>
  <ServerSection section="firewall" :rows="rows" :empty="t('deploy.server.firewall.empty')">
    <p v-if="firewall" class="text-text-2 text-sm" data-testid="deploy.server.firewall.status">
      {{
        t(firewall.active ? 'deploy.server.firewall.active' : 'deploy.server.firewall.inactive', {
          incoming: t(`deploy.server.firewall.incoming.${firewall.defaultIncoming}`),
        })
      }}
    </p>
  </ServerSection>
</template>
