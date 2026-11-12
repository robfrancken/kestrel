<script setup lang="ts">
import { toSuiteError, type Server, type ServerUse, type SuiteError } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { Plus } from '@lucide/vue';
import { onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { attempt } from '../composables/actions';
import { serverAddress, serverUses, testServer, type TestOutcome } from '../composables/servers';
import { useServersStore } from '../stores/servers';
import { useProjectsUiStore } from '../stores/ui';
import ServerTestOutcome from './ServerTestOutcome.vue';

// Settings → Servers (suite integration §5.4): list, create, edit, test and delete. Deleting a Server something still
// uses shows what uses it (SERVER_IN_USE).
const ctx = useShell();
const { t } = useI18n();
const servers = useServersStore();
const ui = useProjectsUiStore();
const tests = shallowRef<Record<string, TestOutcome | 'running'>>({});
const blocked = shallowRef<{ serverId: string; uses: ServerUse[] } | null>(null);
const removeError = shallowRef<SuiteError | null>(null);

onMounted(() => void attempt(ctx, 'projects.error.load', () => servers.refresh(ctx.core)));

async function test(server: Server): Promise<void> {
  tests.value = { ...tests.value, [server.id]: 'running' };
  const outcome = await testServer(ctx, server.id);
  tests.value = { ...tests.value, [server.id]: outcome };
}

// Set before the confirm, so a double press asks, and removes, once.
let removing = false;

async function remove(server: Server): Promise<void> {
  if (removing) return;
  removing = true;
  blocked.value = null;
  removeError.value = null;
  try {
    const confirmed = await ctx.dialogs.confirm({
      title: t('projects.servers.removeTitle', { name: server.name }),
      message: t('projects.servers.removeMessage'),
      confirmLabel: t('projects.servers.removeConfirm'),
      destructive: true,
    });
    if (!confirmed) return;
    await ctx.core.servers.remove({ id: server.id });
    await servers.refresh(ctx.core);
  } catch (cause) {
    const error = toSuiteError(cause);
    const uses = serverUses(error);
    if (uses) blocked.value = { serverId: server.id, uses };
    else removeError.value = error;
  } finally {
    removing = false;
  }
}

/** A finished test's outcome; null while none ran or one is running. */
const outcomeOf = (serverId: string): TestOutcome | null => {
  const outcome = tests.value[serverId];
  return outcome === undefined || outcome === 'running' ? null : outcome;
};
</script>

<template>
  <div class="grid gap-3" data-testid="projects.servers">
    <p class="text-text-2 text-sm">{{ t('projects.servers.description') }}</p>
    <CommonButton
      size="sm"
      class="justify-self-start"
      data-testid="projects.servers.new"
      @click="ui.serverForm = { serverId: null, linkTo: null }"
    >
      <Plus class="size-3.5" />{{ t('projects.servers.new') }}
    </CommonButton>
    <p v-if="servers.servers.length === 0" class="text-text-2 text-sm" data-testid="projects.servers.empty">
      {{ t('projects.servers.empty') }}
    </p>
    <ul class="grid gap-2">
      <li
        v-for="server in servers.servers"
        :key="server.id"
        class="bg-surface-1 border-line grid gap-2 rounded-xl border p-3"
        :data-testid="`projects.servers.item.${server.id}`"
      >
        <div class="flex items-center gap-2">
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium">{{ server.name }}</p>
            <p class="text-text-2 truncate font-mono text-xs">
              {{ serverAddress(server) }}
              <span v-if="server.jumpHosts.length > 0">{{
                t('projects.servers.jumps', { count: server.jumpHosts.length }, server.jumpHosts.length)
              }}</span>
            </p>
          </div>
          <EnvironmentBadge :environment="server.environment" />
          <CommonButton
            size="sm"
            variant="outline"
            :disabled="tests[server.id] === 'running'"
            :data-testid="`projects.servers.test.${server.id}`"
            @click="test(server)"
            >{{
              tests[server.id] === 'running' ? t('projects.servers.testing') : t('projects.servers.test')
            }}</CommonButton
          >
          <CommonButton
            size="sm"
            variant="outline"
            :data-testid="`projects.servers.edit.${server.id}`"
            @click="ui.serverForm = { serverId: server.id, linkTo: null }"
            >{{ t('projects.servers.edit') }}</CommonButton
          >
          <CommonButton
            size="sm"
            variant="ghost"
            :data-testid="`projects.servers.remove.${server.id}`"
            @click="remove(server)"
            >{{ t('projects.servers.remove') }}</CommonButton
          >
        </div>
        <ServerTestOutcome :outcome="outcomeOf(server.id)" :testid="`projects.servers.testOk.${server.id}`" />
        <div
          v-if="blocked?.serverId === server.id"
          class="text-sm"
          :data-testid="`projects.servers.inUse.${server.id}`"
        >
          <p class="font-medium">{{ t('projects.servers.inUse') }}</p>
          <ul class="text-text-2 list-disc pl-5 text-xs">
            <li
              v-for="use in blocked.uses"
              :key="use.kind === 'projectLink' ? `${use.projectId}.${use.environmentKey}` : use.connectionId"
            >
              {{
                use.kind === 'projectLink'
                  ? t('projects.servers.usedBy', {
                      project: use.projectName,
                      environment: use.environmentKey,
                    })
                  : t('projects.servers.usedByConnection', { connection: use.connectionName })
              }}
            </li>
          </ul>
        </div>
      </li>
    </ul>
    <ErrorBlock v-if="removeError" :error="removeError" :title="t('projects.error.removeServer')" />
  </div>
</template>
