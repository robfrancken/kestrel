<script setup lang="ts">
import { toSuiteError, type Server, type ServerUse, type SuiteError } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
  CommonIconTile,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { Info, MoreHorizontal, Server as ServerIcon } from '@lucide/vue';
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
// uses shows what uses it (SERVER_IN_USE). Settings v2 (board SetServers): Add a server sits in the page header
// (ServersActions); each Server is a card with its tile, name, address in mono, environment badge and a badge for its
// last test (Reachable, Not reachable, Not checked), with Test, Edit and Delete in its ··· menu.
const ctx = useShell();
const { t } = useI18n();
const servers = useServersStore();
const ui = useProjectsUiStore();
const tests = shallowRef<Record<string, TestOutcome | 'running'>>({});
const blocked = shallowRef<{ serverId: string; uses: ServerUse[] } | null>(null);
const removeError = shallowRef<SuiteError | null>(null);

onMounted(() => void attempt(ctx, 'projects.error.load', () => servers.refresh(ctx.core)));

/** The badge for a Server's last test in this view. */
function testBadge(serverId: string): { tone: CommonStatusTone; key: string } {
  const outcome = tests.value[serverId];
  if (outcome === undefined) return { tone: 'neutral', key: 'projects.servers.state.notChecked' };
  if (outcome === 'running') return { tone: 'info', key: 'projects.servers.testing' };
  return outcome.ok
    ? { tone: 'success', key: 'projects.servers.state.reachable' }
    : { tone: 'danger', key: 'projects.servers.state.unreachable' };
}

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
    <p v-if="servers.servers.length === 0" class="text-text-2 text-sm" data-testid="projects.servers.empty">
      {{ t('projects.servers.empty') }}
    </p>
    <ul class="m-0 grid list-none gap-3 p-0">
      <li
        v-for="server in servers.servers"
        :key="server.id"
        :data-testid="`projects.servers.item.${server.id}`"
      >
        <CommonCard class="gap-2 p-4">
          <div class="flex items-center gap-3">
            <CommonIconTile :size="40"><ServerIcon aria-hidden="true" /></CommonIconTile>
            <div class="min-w-0 flex-1">
              <p class="m-0 truncate text-sm font-semibold" translate="no">{{ server.name }}</p>
              <p class="text-text-2 m-0 truncate font-mono text-xs" translate="no">
                {{ serverAddress(server) }}
                <span v-if="server.jumpHosts.length > 0">{{
                  t('projects.servers.jumps', { count: server.jumpHosts.length }, server.jumpHosts.length)
                }}</span>
              </p>
              <div class="mt-1.5 flex flex-wrap gap-1.5">
                <EnvironmentBadge :environment="server.environment" />
              </div>
            </div>
            <CommonBadge
              :tone="testBadge(server.id).tone"
              :data-testid="`projects.servers.state.${server.id}`"
              >{{ t(testBadge(server.id).key) }}</CommonBadge
            >
            <CommonDropdownMenu>
              <CommonDropdownMenuTrigger as-child>
                <CommonButton
                  variant="ghost"
                  size="icon-sm"
                  :aria-label="t('projects.page.more', { name: server.name })"
                  :data-testid="`projects.servers.more.${server.id}`"
                >
                  <MoreHorizontal aria-hidden="true" />
                </CommonButton>
              </CommonDropdownMenuTrigger>
              <CommonDropdownMenuContent align="end">
                <CommonDropdownMenuItem
                  :disabled="tests[server.id] === 'running'"
                  :data-testid="`projects.servers.test.${server.id}`"
                  @select="test(server)"
                  >{{ t('projects.servers.test') }}</CommonDropdownMenuItem
                >
                <CommonDropdownMenuItem
                  :data-testid="`projects.servers.edit.${server.id}`"
                  @select="ui.serverForm = { serverId: server.id, linkTo: null }"
                  >{{ t('projects.servers.edit') }}</CommonDropdownMenuItem
                >
                <CommonDropdownMenuItem
                  :data-testid="`projects.servers.remove.${server.id}`"
                  @select="remove(server)"
                  >{{ t('projects.servers.remove') }}</CommonDropdownMenuItem
                >
              </CommonDropdownMenuContent>
            </CommonDropdownMenu>
          </div>
          <ServerTestOutcome
            :outcome="outcomeOf(server.id)"
            :testid="`projects.servers.testOk.${server.id}`"
          />
          <div
            v-if="blocked?.serverId === server.id"
            class="text-sm"
            :data-testid="`projects.servers.inUse.${server.id}`"
          >
            <p class="font-medium">{{ t('projects.servers.inUse') }}</p>
            <ul class="text-text-2 list-disc pl-5 text-xs">
              <li
                v-for="use in blocked.uses"
                :key="
                  use.kind === 'projectLink' ? `${use.projectId}.${use.environmentKey}` : use.connectionId
                "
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
        </CommonCard>
      </li>
    </ul>
    <ErrorBlock v-if="removeError" :error="removeError" :title="t('projects.error.removeServer')" />
    <p class="text-text-3 m-0 flex items-center gap-1.5 text-xs" data-testid="projects.servers.note">
      <Info class="size-3.5 shrink-0" aria-hidden="true" />{{ t('projects.servers.inUseNote') }}
    </p>
  </div>
</template>
