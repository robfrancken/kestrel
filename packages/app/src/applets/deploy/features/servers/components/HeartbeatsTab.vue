<script setup lang="ts">
import { Plus } from '@lucide/vue';
import { HEARTBEATS_MAX, type ServerChangeRequest, type ServerHeartbeat } from '@suite/contracts';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useChangesOff } from '../composables/changes-off';
import { lastPingLine } from '../composables/heartbeats';
import { canChange } from '../composables/view';
import { useBackupsStore } from '../stores/backups';
import { useChangesStore } from '../stores/changes';
import { useHeartbeatsStore } from '../stores/heartbeats';
import { useServerPageStore } from '../stores/page';
import HeartbeatForm from './HeartbeatForm.vue';
import ServerSection from './ServerSection.vue';

// The Server's heartbeats (deploy Phase 4 plan §3.5, PR 9; DEPLOY-42): pings its own systemd sends to a URL the user
// chose, every few minutes or after a backup (deploy.heartbeats.list, read when the tab shows and after each job). Each
// shows its host and `•••• set`, never its URL, which only the core holds. Add, Edit and Replace open the form; Install,
// Send a test ping and Remove each plan a change set, which the sheet shows before Apply asks at its rung. Without root
// or passwordless sudo, the section says what to add and reads nothing. An installed heartbeat says when the Server last
// pinged and whether it got through (2.63.0), from its units' state: never where it pinged.
const { t } = useI18n();
const page = useServerPageStore();
const store = useHeartbeatsStore();
const backups = useBackupsStore();
const changes = useChangesStore();
const changesOff = useChangesOff();

const locked = computed(() => page.probe !== null && !canChange(page.probe.privilege));
watch(
  locked,
  (now) => {
    if (now || page.serverId === null) return;
    void store.load(page.serverId);
    // The backups a heartbeat can ping after.
    void backups.load(page.serverId);
  },
  { immediate: true },
);

const list = computed(() => store.heartbeats);
const slugs = computed(() => (list.value ?? []).map((heartbeat) => heartbeat.slug));
/** Why Add is off: the list isn't read yet, or the Server holds the most it takes. */
const addOff = computed(() =>
  list.value === null
    ? t('deploy.server.off.reading')
    : slugs.value.length >= HEARTBEATS_MAX
      ? t('deploy.server.off.heartbeatsMax', { n: HEARTBEATS_MAX })
      : null,
);
const backupSlugs = computed(() => (backups.backups ?? []).map((backup) => backup.slug));
/** The form on screen: a new heartbeat (null), or the one it edits, to type a new URL when `replace`. */
const form = shallowRef<{ heartbeat: ServerHeartbeat | null; replace: boolean } | null>(null);

const urlOf = (heartbeat: ServerHeartbeat): string =>
  !heartbeat.urlSet
    ? t('deploy.server.heartbeats.noUrl')
    : heartbeat.host
      ? t('deploy.server.heartbeats.urlSet', { host: heartbeat.host })
      : t('deploy.server.heartbeats.urlSetNoHost');

function whenOf({ installed, every, after }: ServerHeartbeat): string {
  if (!installed) return t('deploy.server.heartbeats.when.notInstalled');
  if (every !== null && after !== null)
    return t('deploy.server.heartbeats.when.both', { n: every, slug: after });
  if (every !== null) return t('deploy.server.heartbeats.when.every', { n: every }, every);
  return after !== null ? t('deploy.server.heartbeats.when.after', { slug: after }) : '';
}

/** Each installed heartbeat's change sets: Send a test ping, and Remove (the install's undo). */
const actionsOf = (slug: string): { id: string; request: ServerChangeRequest }[] => [
  { id: 'start', request: { area: 'heartbeat', action: 'start', slug } },
  { id: 'remove', request: { area: 'heartbeat', action: 'remove', slug } },
];
</script>

<template>
  <ServerSection section="heartbeats">
    <div class="flex flex-wrap items-center gap-2">
      <p class="text-text-2 min-w-0 flex-1 text-sm">{{ t('deploy.server.heartbeats.intro') }}</p>
      <CommonButton
        v-if="form === null"
        size="sm"
        variant="outline"
        :disabled-reason="addOff"
        data-testid="deploy.server.heartbeats.add"
        @click="form = { heartbeat: null, replace: false }"
      >
        <Plus class="size-3.5" aria-hidden="true" />
        {{ t('deploy.server.heartbeats.add') }}
      </CommonButton>
    </div>
    <p
      v-if="addOff && form === null"
      class="text-text-3 text-xs"
      data-testid="deploy.server.heartbeats.add.disabledReason"
    >
      {{ addOff }}
    </p>
    <HeartbeatForm
      v-if="form && page.serverId"
      :key="`${form.heartbeat?.slug ?? ''}:${form.replace}`"
      :server-id="page.serverId"
      :heartbeat="form.heartbeat"
      :replace="form.replace"
      :taken="slugs"
      :backups="backupSlugs"
      @close="form = null"
    />
    <EmptyState
      v-if="store.error"
      :title="t('deploy.server.heartbeats.error')"
      :error="store.error"
      :retry="() => page.serverId !== null && store.load(page.serverId)"
      data-testid="deploy.server.heartbeats.loadFailed"
    />
    <p
      v-else-if="list === null"
      class="text-text-2 flex items-center gap-2 text-sm"
      role="status"
      data-testid="deploy.server.heartbeats.loading"
    >
      <CommonSpinner class="size-3.5" aria-hidden="true" />
      {{ t('deploy.server.heartbeats.loading') }}
    </p>
    <p v-else-if="list.length === 0" class="text-text-2 text-sm" data-testid="deploy.server.heartbeats.empty">
      {{ t('deploy.server.heartbeats.empty') }}
    </p>
    <ul v-else class="grid gap-2" data-testid="deploy.server.heartbeats.list">
      <li
        v-for="heartbeat in list"
        :key="heartbeat.slug"
        class="border-line flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-[var(--suite-radius-card)] border px-3 py-2 text-sm"
        :data-testid="`deploy.server.heartbeats.${heartbeat.slug}`"
      >
        <span class="grid min-w-0 flex-1 gap-0.5">
          <span
            class="text-text font-medium break-words"
            :data-testid="`deploy.server.heartbeats.${heartbeat.slug}.title`"
            >{{ heartbeat.slug }}</span
          >
          <span
            class="text-text-2 font-mono text-xs break-all"
            :data-testid="`deploy.server.heartbeats.${heartbeat.slug}.url`"
            >{{ urlOf(heartbeat) }}</span
          >
          <span
            class="text-text-2 text-xs"
            :data-testid="`deploy.server.heartbeats.${heartbeat.slug}.when`"
            >{{ whenOf(heartbeat) }}</span
          >
          <span
            v-if="heartbeat.installed"
            class="text-text-2 text-xs"
            :data-testid="`deploy.server.heartbeats.${heartbeat.slug}.lastPing`"
            >{{ lastPingLine(t, heartbeat) }}</span
          >
        </span>
        <span class="flex shrink-0 flex-wrap gap-1.5">
          <CommonButton
            size="sm"
            variant="outline"
            :disabled-reason="changesOff"
            :data-testid="`deploy.server.heartbeats.${heartbeat.slug}.edit`"
            @click="form = { heartbeat, replace: false }"
            >{{
              t(heartbeat.installed ? 'deploy.server.heartbeats.edit' : 'deploy.server.heartbeats.install')
            }}</CommonButton
          >
          <CommonButton
            v-if="heartbeat.urlSet"
            size="sm"
            variant="outline"
            :disabled-reason="changesOff"
            :data-testid="`deploy.server.heartbeats.${heartbeat.slug}.replace`"
            @click="form = { heartbeat, replace: true }"
            >{{ t('deploy.server.heartbeats.replace') }}</CommonButton
          >
          <template v-if="heartbeat.installed">
            <CommonButton
              v-for="action in actionsOf(heartbeat.slug)"
              :key="action.id"
              size="sm"
              variant="outline"
              :disabled-reason="changesOff"
              :data-testid="`deploy.server.heartbeats.${heartbeat.slug}.${action.id}`"
              @click="changes.reviewHere(action.request)"
              >{{ t(`deploy.server.heartbeats.action.${action.id}`) }}</CommonButton
            >
          </template>
        </span>
      </li>
    </ul>
  </ServerSection>
</template>
