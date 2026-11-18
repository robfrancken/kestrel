<script setup lang="ts">
import { Plus } from '@lucide/vue';
import {
  BACKUPS_MAX,
  toSuiteError,
  type ServerBackup,
  type ServerBackupDump,
  type ServerChangeRequest,
} from '@suite/contracts';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { formatDateTime } from '#app/shared/dates';
import { useChangesOff } from '../composables/changes-off';
import { backupFolder, bytesOf, defaultEngine, scheduleTime } from '../composables/backups';
import { refusalText, servers } from '../composables/context';
import { canChange, facts, unitText } from '../composables/view';
import { useBackupsStore } from '../stores/backups';
import { useChangesStore } from '../stores/changes';
import { useServerPageStore } from '../stores/page';
import BackupForm from './BackupForm.vue';
import RestoreForm from './RestoreForm.vue';
import ServerSection from './ServerSection.vue';

// The Server's backup timers (deploy Phase 4 plan §3.4, PR 8; DEPLOY-41): each with its engine, database, schedule
// and retention, systemd's next and last run, and its dumps by name, size and time (deploy.backups.list, read when the
// tab shows and after each job), all as text. Add and Edit open the form; Run now, Remove (the install's undo, which
// keeps the dumps) and Remove with dumps (the destructive rung) each plan a change set, which the sheet shows before
// Apply asks at its rung. The dumps a plain Remove left are listed below the backups, each with Delete the dumps (the
// destructive rung). Without root or passwordless sudo, the section says what to add and reads nothing.
// WP 15.28: each dump, and each one a restore took first (listed apart, as no retention removes them), has Restore…,
// which opens the restore's form under its backup, and Download, which copies it to a file the user picks.
const { t } = useI18n();
const page = useServerPageStore();
const store = useBackupsStore();
const changes = useChangesStore();
const changesOff = useChangesOff();

const locked = computed(() => page.probe !== null && !canChange(page.probe.privilege));
watch(
  locked,
  (now) => {
    if (!now && page.serverId !== null) void store.load(page.serverId);
  },
  { immediate: true },
);

const list = computed(() => store.backups);
const slugs = computed(() => (list.value ?? []).map((backup) => backup.slug));
/** Why Add is off: the list isn't read yet, or the Server holds the most it takes. */
const addOff = computed(() =>
  list.value === null
    ? t('deploy.server.off.reading')
    : slugs.value.length >= BACKUPS_MAX
      ? t('deploy.server.off.backupsMax', { n: BACKUPS_MAX })
      : null,
);
/** The form on screen: a new backup (null), or the one it edits. */
const form = shallowRef<{ backup: ServerBackup | null } | null>(null);
/** The restore's form on screen, under its backup. */
const restoring = shallowRef<{ backup: ServerBackup; dump: ServerBackupDump; beforeRestore: boolean } | null>(
  null,
);
/** The dump being copied to this computer: one at a time. */
const downloading = shallowRef<string | null>(null);

/** A backup's dumps, then the ones restores took first, each group with its test ids. */
const groupsOf = (backup: ServerBackup) => [
  { id: 'dump', label: null, dumps: backup.dumps, beforeRestore: false },
  {
    id: 'beforeRestore',
    label: t('deploy.server.backups.beforeRestore'),
    dumps: backup.beforeRestore,
    beforeRestore: true,
  },
];

async function download(backup: ServerBackup, dump: ServerBackupDump, beforeRestore: boolean): Promise<void> {
  if (page.serverId === null) return;
  const ctx = servers();
  downloading.value = dump.name;
  try {
    const saved = await store.download(
      page.serverId,
      backup.slug,
      dump,
      beforeRestore,
      t('deploy.server.backups.download.title', { dump: dump.name }),
    );
    if (saved)
      ctx.toasts.show({
        kind: 'success',
        title: t('deploy.server.backups.download.saved', { dump: dump.name, size: size(saved.bytes) }),
      });
  } catch (error) {
    ctx.toasts.show({
      kind: 'error',
      title: t('deploy.server.backups.download.failed', { dump: dump.name }),
      reason: refusalText(toSuiteError(error), ctx.i18n, 'backup'),
    });
  } finally {
    downloading.value = null;
  }
}

const size = (bytes: number): string => {
  const { unit, value } = bytesOf(bytes);
  return unitText(value, unit);
};

const scheduleText = (schedule: string): string => {
  const at = scheduleTime(schedule);
  return at
    ? t('deploy.server.backups.schedule.dailyAt', { time: at })
    : t(`deploy.server.backups.schedule.${schedule === 'hourly' ? 'hourly' : 'daily'}`);
};

const settingsOf = (backup: ServerBackup): string =>
  facts(
    t(`deploy.server.backups.engine.${backup.engine}`),
    backup.database,
    scheduleText(backup.schedule),
    t('deploy.server.backups.keeps', { n: backup.keep }, backup.keep),
  );

const lastOf = (backup: ServerBackup): string =>
  backup.lastRun
    ? t('deploy.server.backups.last', {
        time: formatDateTime(backup.lastRun.at),
        result: t(`deploy.server.backups.result.${backup.lastRun.ok ? 'ok' : 'failed'}`),
      })
    : t('deploy.server.backups.neverRun');

/** Each row's change sets: Run now, Remove (the dumps stay) and Remove with dumps, styled as the danger it is. */
const actionsOf = (slug: string): { id: string; request: ServerChangeRequest }[] => [
  { id: 'start', request: { area: 'backup', action: 'start', slug } },
  { id: 'remove', request: { area: 'backup', action: 'remove', slug, purge: false } },
  { id: 'purge', request: { area: 'backup', action: 'remove', slug, purge: true } },
];
</script>

<template>
  <ServerSection section="backups">
    <div class="flex flex-wrap items-center gap-2">
      <p class="text-text-2 min-w-0 flex-1 text-sm">{{ t('deploy.server.backups.intro') }}</p>
      <CommonButton
        v-if="form === null"
        size="sm"
        variant="outline"
        :disabled-reason="addOff"
        data-testid="deploy.server.backups.add"
        @click="form = { backup: null }"
      >
        <Plus class="size-3.5" aria-hidden="true" />
        {{ t('deploy.server.backups.add') }}
      </CommonButton>
    </div>
    <p
      v-if="addOff && form === null"
      class="text-text-3 text-xs"
      data-testid="deploy.server.backups.add.disabledReason"
    >
      {{ addOff }}
    </p>
    <BackupForm
      v-if="form"
      :key="form.backup?.slug ?? ''"
      :backup="form.backup"
      :taken="slugs"
      :engine="defaultEngine(page.probe?.services)"
      @close="form = null"
    />
    <EmptyState
      v-if="store.error"
      :title="t('deploy.server.backups.error')"
      :error="store.error"
      :retry="() => page.serverId !== null && store.load(page.serverId)"
      data-testid="deploy.server.backups.loadFailed"
    />
    <p
      v-else-if="list === null"
      class="text-text-2 flex items-center gap-2 text-sm"
      role="status"
      data-testid="deploy.server.backups.loading"
    >
      <CommonSpinner class="size-3.5" aria-hidden="true" />
      {{ t('deploy.server.backups.loading') }}
    </p>
    <p v-else-if="list.length === 0" class="text-text-2 text-sm" data-testid="deploy.server.backups.empty">
      {{ t('deploy.server.backups.empty') }}
    </p>
    <ul v-else class="grid gap-2" data-testid="deploy.server.backups.list">
      <li
        v-for="backup in list"
        :key="backup.slug"
        class="border-line grid gap-2 rounded-[var(--suite-radius-card)] border px-3 py-2 text-sm"
        :data-testid="`deploy.server.backups.${backup.slug}`"
      >
        <div class="flex flex-wrap items-start gap-x-3 gap-y-1.5">
          <span class="grid min-w-0 flex-1 gap-0.5">
            <span
              class="text-text font-medium break-words"
              :data-testid="`deploy.server.backups.${backup.slug}.title`"
              >{{ backup.slug }}</span
            >
            <span
              class="text-text-2 text-xs"
              :data-testid="`deploy.server.backups.${backup.slug}.settings`"
              >{{ settingsOf(backup) }}</span
            >
            <span class="text-text-2 text-xs" :data-testid="`deploy.server.backups.${backup.slug}.next`">{{
              backup.nextRunAt
                ? t('deploy.server.backups.next', { time: formatDateTime(backup.nextRunAt) })
                : t('deploy.server.backups.noNext')
            }}</span>
            <span class="text-text-2 text-xs" :data-testid="`deploy.server.backups.${backup.slug}.last`">{{
              lastOf(backup)
            }}</span>
            <span
              v-if="backup.heartbeat"
              class="text-text-2 text-xs"
              :data-testid="`deploy.server.backups.${backup.slug}.heartbeat`"
              >{{ t('deploy.server.backups.heartbeat', { slug: backup.heartbeat }) }}</span
            >
          </span>
          <span class="flex shrink-0 flex-wrap gap-1.5">
            <CommonButton
              size="sm"
              variant="outline"
              :disabled-reason="changesOff"
              :data-testid="`deploy.server.backups.${backup.slug}.edit`"
              @click="form = { backup }"
              >{{ t('deploy.server.backups.edit') }}</CommonButton
            >
            <CommonButton
              v-for="action in actionsOf(backup.slug)"
              :key="action.id"
              size="sm"
              :variant="action.id === 'purge' ? 'destructive' : 'outline'"
              :disabled-reason="changesOff"
              :data-testid="`deploy.server.backups.${backup.slug}.${action.id}`"
              @click="changes.reviewHere(action.request)"
              >{{ t(`deploy.server.backups.action.${action.id}`) }}</CommonButton
            >
          </span>
        </div>
        <template v-for="group in groupsOf(backup)" :key="group.id">
          <p v-if="group.label && group.dumps.length > 0" class="text-text-2 text-xs font-medium">
            {{ group.label }}
          </p>
          <ul
            v-if="group.dumps.length > 0"
            class="grid gap-0.5"
            :aria-label="group.label ?? t('deploy.server.backups.dumps', { slug: backup.slug })"
            :data-testid="`deploy.server.backups.${backup.slug}.${group.id}s`"
          >
            <li
              v-for="(dump, n) in group.dumps"
              :key="dump.name"
              class="flex flex-wrap items-center gap-x-3 text-xs"
              :data-testid="`deploy.server.backups.${backup.slug}.${group.id}.${n}`"
            >
              <code class="text-text font-mono break-all">{{ dump.name }}</code>
              <span class="text-text-2 tabular-nums">{{ size(dump.bytes) }}</span>
              <span class="text-text-3">{{ formatDateTime(dump.at) }}</span>
              <span class="ms-auto flex gap-1">
                <CommonButton
                  size="sm"
                  variant="ghost"
                  :disabled-reason="changesOff"
                  :aria-label="t('deploy.server.backups.restore.label', { dump: dump.name })"
                  :data-testid="`deploy.server.backups.${backup.slug}.restore.${group.id}.${n}`"
                  @click="restoring = { backup, dump, beforeRestore: group.beforeRestore }"
                  >{{ t('deploy.server.backups.action.restore') }}</CommonButton
                >
                <CommonButton
                  size="sm"
                  variant="ghost"
                  :disabled-reason="downloading !== null ? t('deploy.server.backups.download.busy') : null"
                  :aria-label="t('deploy.server.backups.download.label', { dump: dump.name })"
                  :data-testid="`deploy.server.backups.${backup.slug}.download.${group.id}.${n}`"
                  @click="download(backup, dump, group.beforeRestore)"
                >
                  <CommonSpinner v-if="downloading === dump.name" class="size-3" aria-hidden="true" />
                  {{ t('deploy.server.backups.action.download') }}
                </CommonButton>
              </span>
            </li>
          </ul>
        </template>
        <p
          v-if="backup.dumps.length === 0"
          class="text-text-3 text-xs"
          :data-testid="`deploy.server.backups.${backup.slug}.noDumps`"
        >
          {{ t('deploy.server.backups.noDumps') }}
        </p>
        <RestoreForm
          v-if="restoring && restoring.backup.slug === backup.slug"
          :key="`${restoring.dump.name}/${restoring.beforeRestore}`"
          :backup="backup"
          :dump="restoring.dump"
          :before-restore="restoring.beforeRestore"
          @close="restoring = null"
        />
      </li>
    </ul>
    <section
      v-if="!store.error && list !== null && store.kept.length > 0"
      class="grid gap-2"
      :aria-label="t('deploy.server.backups.keptDumps.title')"
      data-testid="deploy.server.backups.keptDumps"
    >
      <p class="text-text-2 text-sm">{{ t('deploy.server.backups.keptDumps.intro') }}</p>
      <ul class="grid gap-2">
        <li
          v-for="slug in store.kept"
          :key="slug"
          class="border-line flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-[var(--suite-radius-card)] border px-3 py-2 text-sm"
          :data-testid="`deploy.server.backups.keptDumps.${slug}`"
        >
          <span class="grid min-w-0 flex-1 gap-0.5">
            <span class="text-text font-medium break-words">{{ slug }}</span>
            <code class="text-text-2 font-mono text-xs break-all">{{ backupFolder(slug) }}</code>
          </span>
          <CommonButton
            size="sm"
            variant="destructive"
            :disabled-reason="changesOff"
            :data-testid="`deploy.server.backups.keptDumps.${slug}.purge`"
            @click="changes.reviewHere({ area: 'backup', action: 'remove', slug, purge: true })"
            >{{ t('deploy.server.backups.action.deleteDumps') }}</CommonButton
          >
        </li>
      </ul>
    </section>
  </ServerSection>
</template>
