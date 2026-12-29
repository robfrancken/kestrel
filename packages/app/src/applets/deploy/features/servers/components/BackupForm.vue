<script setup lang="ts">
import { BACKUP_ENGINES, type BackupEngine, type ServerBackup } from '@suite/contracts';
import {
  CommonButton,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  backupFolder,
  backupRequest,
  blankBackup,
  draftOfBackup,
  SCHEDULE_KINDS,
  type BackupField,
} from '../composables/backups';
import { useChangesOff } from '../composables/changes-off';
import { useChangesStore } from '../stores/changes';

// Add or edit a backup timer (deploy Phase 4 plan §3.4, PR 8; DEPLOY-41). Each value is read with the contract's own
// schema and a bad one is refused on its field, once it was changed or Review was pressed, so nothing the Server can't
// hold reaches the core. Review changes plans the install, and the change set's sheet shows it exactly, then Apply
// asks at its rung. There is no field for a password: the dump logs in by socket or peer authentication, or copies a
// SQLite file as its owner (WP 15.28), whose path the form then asks for. Editing keeps the backup's name, which names
// its timer and folder.
const props = defineProps<{ backup: ServerBackup | null; taken: readonly string[]; engine: BackupEngine }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const changes = useChangesStore();
const changesOff = useChangesOff();

const draft = ref(props.backup ? draftOfBackup(props.backup) : blankBackup(props.engine));
const initial = { ...draft.value };
/** Review was pressed: every field says what is wrong with it. */
const reviewed = shallowRef(false);

const result = computed(() => backupRequest(draft.value, props.taken, props.backup?.slug ?? null));
const problem = (field: BackupField): 'invalid' | 'taken' | undefined =>
  'problems' in result.value && (reviewed.value || draft.value[field] !== initial[field])
    ? result.value.problems[field]
    : undefined;
const id = (field: BackupField): string => `deploy-backup-${field}`;
const errorId = (field: BackupField): string | undefined =>
  problem(field) ? `${id(field)}-error` : undefined;

const folder = computed(() => backupFolder(draft.value.slug.trim() || '…'));
const sqlite = computed(() => draft.value.engine === 'sqlite');
/** SQLite's dumps are named by the database field, and its hint says so. */
const hintKey = (field: (typeof TEXT)[number]): string =>
  field === 'database' && sqlite.value ? 'databaseSqlite' : field;

async function review(): Promise<void> {
  reviewed.value = true;
  if ('request' in result.value) await changes.reviewHere(result.value.request);
}

const ROW = 'grid gap-1.5 sm:grid-cols-[9rem_minmax(0,20rem)] sm:items-start sm:gap-4';
const TEXT = ['slug', 'database', 'keep'] as const;
</script>

<template>
  <form
    class="border-line grid gap-3 rounded-[var(--suite-radius-card)] border p-3"
    data-testid="deploy.server.backups.form"
    @submit.prevent="review"
  >
    <h3 class="text-text text-sm font-medium">
      {{
        backup
          ? t('deploy.server.backups.editTitle', { slug: backup.slug })
          : t('deploy.server.backups.addTitle')
      }}
    </h3>
    <div :class="ROW">
      <CommonLabel :for="id('engine')" class="sm:pt-2">{{
        t('deploy.server.backups.field.engine')
      }}</CommonLabel>
      <CommonNativeSelect
        :id="id('engine')"
        v-model="draft.engine"
        size="form"
        class="w-full"
        data-testid="deploy.server.backups.form.engine"
      >
        <CommonNativeSelectOption v-for="option in BACKUP_ENGINES" :key="option" :value="option">{{
          t(`deploy.server.backups.engine.${option}`)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <div v-if="sqlite" :class="ROW">
      <CommonLabel :for="id('path')" class="sm:pt-2">{{ t('deploy.server.backups.field.path') }}</CommonLabel>
      <div class="grid gap-1">
        <CommonInput
          :id="id('path')"
          v-model="draft.path"
          size="form"
          class="w-full font-mono"
          autocomplete="off"
          spellcheck="false"
          placeholder="/var/www/app/shared/database/database.sqlite"
          :aria-invalid="problem('path') ? true : undefined"
          :aria-describedby="errorId('path') ?? `${id('path')}-hint`"
          data-testid="deploy.server.backups.form.path"
        />
        <p
          v-if="problem('path')"
          :id="errorId('path')"
          class="text-danger text-xs"
          role="alert"
          data-testid="deploy.server.backups.form.path.error"
        >
          {{ t('deploy.server.backups.invalid.path') }}
        </p>
        <p v-else :id="`${id('path')}-hint`" class="text-text-3 text-xs">
          {{ t('deploy.server.backups.hint.path') }}
        </p>
      </div>
    </div>
    <div v-for="field in TEXT" :key="field" :class="ROW">
      <CommonLabel :for="id(field)" class="sm:pt-2">{{
        t(`deploy.server.backups.field.${field}`)
      }}</CommonLabel>
      <div class="grid gap-1">
        <CommonInput
          :id="id(field)"
          v-model="draft[field]"
          size="form"
          class="w-full"
          :class="field === 'keep' ? '' : 'font-mono'"
          :inputmode="field === 'keep' ? 'numeric' : undefined"
          autocomplete="off"
          spellcheck="false"
          :disabled="field === 'slug' && backup !== null"
          :aria-invalid="problem(field) ? true : undefined"
          :aria-describedby="errorId(field) ?? `${id(field)}-hint`"
          :data-testid="`deploy.server.backups.form.${field}`"
        />
        <p
          v-if="problem(field)"
          :id="errorId(field)"
          class="text-danger text-xs"
          role="alert"
          :data-testid="`deploy.server.backups.form.${field}.error`"
        >
          {{
            problem(field) === 'taken'
              ? t('deploy.server.backups.invalid.taken', { slug: draft.slug.trim() })
              : t(`deploy.server.backups.invalid.${field}`)
          }}
        </p>
        <p v-else :id="`${id(field)}-hint`" class="text-text-3 text-xs">
          {{ t(`deploy.server.backups.hint.${hintKey(field)}`, { folder }) }}
        </p>
      </div>
    </div>
    <div :class="ROW">
      <CommonLabel :for="id('time')" class="sm:pt-2">{{
        t('deploy.server.backups.field.schedule')
      }}</CommonLabel>
      <div class="grid gap-1">
        <div class="flex gap-2">
          <CommonNativeSelect
            v-model="draft.schedule"
            size="form"
            class="min-w-0 flex-1"
            :aria-label="t('deploy.server.backups.field.schedule')"
            data-testid="deploy.server.backups.form.schedule"
          >
            <CommonNativeSelectOption v-for="kind in SCHEDULE_KINDS" :key="kind" :value="kind">{{
              t(`deploy.server.backups.scheduleKind.${kind}`)
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
          <CommonInput
            v-if="draft.schedule === 'dailyAt'"
            :id="id('time')"
            v-model="draft.time"
            size="form"
            class="w-24 font-mono"
            inputmode="numeric"
            autocomplete="off"
            placeholder="HH:MM"
            :aria-label="t('deploy.server.backups.field.time')"
            :aria-invalid="problem('time') ? true : undefined"
            :aria-describedby="errorId('time') ?? 'deploy-backup-time-hint'"
            data-testid="deploy.server.backups.form.time"
          />
        </div>
        <p
          v-if="draft.schedule === 'dailyAt' && problem('time')"
          :id="errorId('time')"
          class="text-danger text-xs"
          role="alert"
          data-testid="deploy.server.backups.form.time.error"
        >
          {{ t('deploy.server.backups.invalid.time') }}
        </p>
        <p v-else id="deploy-backup-time-hint" class="text-text-3 text-xs">
          {{ t('deploy.server.backups.hint.schedule') }}
        </p>
      </div>
    </div>
    <p class="text-text-2 text-xs">
      {{ t(sqlite ? 'deploy.server.backups.noPasswordSqlite' : 'deploy.server.backups.noPassword') }}
    </p>
    <div class="flex flex-wrap justify-end gap-2">
      <CommonButton
        type="button"
        size="sm"
        variant="secondary"
        data-testid="deploy.server.backups.form.cancel"
        @click="emit('close')"
        >{{ t('deploy.server.backups.cancel') }}</CommonButton
      >
      <CommonButton
        type="submit"
        size="sm"
        :disabled-reason="changesOff"
        data-testid="deploy.server.backups.form.review"
        >{{ t('deploy.server.review') }}</CommonButton
      >
    </div>
  </form>
</template>
