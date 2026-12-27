<script setup lang="ts">
import type { ConnectionProposal } from '@suite/contracts';
import { CommonButton, CommonCard, CommonIconTile } from '@suite/ui-kit';
import { Bot } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import { useCore } from '#app/shell/use-shell';
import {
  describeProposal,
  reviewProposal,
  useProposals,
} from '#app/applets/database/features/connections/composables/proposals';

// 2.84.0: the connections coding agents proposed over MCP, a quiet card each, newest first, at the top of the list (and
// of the first run). Each names the agent and where the database is, with Review (the form, filled) and Dismiss. The
// agent's name is its client's own label, shown as text. Nothing here saves anything.
const core = useCore();
const { t } = useI18n();
const proposals = useProposals(core);

const dismiss = (proposal: ConnectionProposal): void =>
  void core.connections.proposals.dismiss({ id: proposal.id }).catch(() => undefined);
</script>

<template>
  <section
    v-if="proposals.length > 0"
    class="flex flex-col gap-2"
    :aria-label="t('connections.proposal.label')"
    data-testid="connections.proposals"
  >
    <CommonCard
      v-for="proposal in proposals"
      :key="proposal.id"
      class="flex-row items-center gap-3 px-3.5 py-3"
      role="status"
      :data-testid="`connections.proposal.${proposal.id}`"
    >
      <CommonIconTile :size="32"><Bot aria-hidden="true" /></CommonIconTile>
      <p class="m-0 min-w-0 flex-1 truncate">
        <b class="font-medium">{{ t('connections.proposal.suggested', { client: proposal.client }) }}</b>
        {{ ' ' }}
        <span class="text-text-2">{{ describeProposal(proposal) }}</span>
      </p>
      <CommonButton
        variant="outline"
        size="sm"
        :data-testid="`connections.proposal.${proposal.id}.review`"
        @click="reviewProposal(proposal)"
        >{{ t('connections.proposal.review') }}</CommonButton
      >
      <CommonButton
        variant="ghost"
        size="sm"
        :data-testid="`connections.proposal.${proposal.id}.dismiss`"
        @click="dismiss(proposal)"
        >{{ t('connections.proposal.dismiss') }}</CommonButton
      >
    </CommonCard>
  </section>
</template>
