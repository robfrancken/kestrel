<script setup lang="ts">
import type { DeployEnvChange, DeployEnvKeys, DeployTarget } from '@suite/contracts';
import { KeyRound, Plus, Trash2, Undo2 } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonCard, CommonInput, CommonStatusLine } from '@suite/ui-kit';
import { computed, reactive, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { tryCore } from '../composables/context';
import { envSummary, isEnvName, serverName, serverParams } from '../composables/env';
import { useTargetsStore } from '../stores/targets';

// The environment's .env (deploy Phase 2 plan §3.6, DEPLOY-18; UI design pass v2, board OrbEnvFile), write-only: each
// key a row with its name, dots for its value, Set, Empty or Will change, and Change; the bar under the list says what
// Write will do, with Undo. The Server sends each key's name and whether
// it is empty; a value is typed into a password field, lives only in this component until Save sends it (never in a
// store), and is cleared once sent, whatever the core answers. What Save will do is said by key name only, as the
// approval's summary is. Values never come back. Save names the Server it writes to, and asks first, listing them, when
// it removes keys: their values are gone for good (UI clarity audit 33).
const props = defineProps<{ target: DeployTarget; serverId: string | null }>();
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();

const keys = shallowRef<DeployEnvKeys | null>(null);
const saving = shallowRef(false);
/** Typed values, by key: only for the keys whose value field is open. */
const values = reactive<Record<string, string>>({});
const removing = reactive(new Set<string>());
/** The new key being added: its name and value, or null. */
const added = ref<{ name: string; value: string } | null>(null);

const where = () => serverParams(store.projectId ?? '', props.target, props.serverId);
const server = computed(() => serverName(props.target, props.serverId));

async function load(): Promise<void> {
  if (store.projectId === null) return;
  const found = await tryCore('deploy.error.envKeys', () => ctx.core.deploy.env.keys(where()));
  if (found) keys.value = found;
}
void load();

const known = computed(() => new Set(keys.value?.keys.map((key) => key.name) ?? []));
const newProblem = computed((): string | null => {
  const name = added.value?.name.trim() ?? '';
  if (added.value === null || name === '') return null;
  if (!isEnvName(name)) return t('deploy.env.badName');
  return known.value.has(name) ? t('deploy.env.exists') : null;
});

/** What Save sends: the open fields with a value, the keys marked for removal, and the new key. */
const changes = computed((): DeployEnvChange[] => {
  const set = Object.entries(values)
    .filter(([name, value]) => value !== '' && !removing.has(name))
    .map(([name, secret]) => ({ name, secret }));
  const removed = [...removing].map((name) => ({ name, secret: null }));
  const fresh = added.value;
  const name = fresh?.name.trim() ?? '';
  const extra =
    fresh && name !== '' && newProblem.value === null && fresh.value !== ''
      ? [{ name, secret: fresh.value }]
      : [];
  return [...set, ...extra, ...removed];
});
const summary = computed(() => envSummary(changes.value, t));
/** Write N changes to <server>, naming the Server it writes to; before any change, what it would write to. */
const saveLabel = computed(() => {
  const n = changes.value.length;
  if (n === 0) return server.value ? t('deploy.env.save', { server: server.value }) : t('deploy.env.saveAny');
  return server.value
    ? t('deploy.env.writeN', { n, server: server.value }, n)
    : t('deploy.env.writeNAny', { n }, n);
});
/** Why Save is off: a save on its way, or nothing to save. A bad new key says so beside it. */
const saveOff = computed(() =>
  saving.value
    ? server.value
      ? t('deploy.off.env.saving', { server: server.value })
      : t('deploy.off.env.savingAny')
    : changes.value.length === 0
      ? t('deploy.off.env.none')
      : null,
);

/** A key's state in words and its tone. */
function stateOf(key: { name: string; empty: boolean }): {
  text: string;
  tone: 'success' | 'warning' | 'danger';
} {
  if (removing.has(key.name)) return { text: t('deploy.env.removedOnSave'), tone: 'danger' };
  if ((values[key.name] ?? '') !== '') return { text: t('deploy.env.willChange'), tone: 'warning' };
  return key.empty
    ? { text: t('deploy.env.empty'), tone: 'warning' }
    : { text: t('deploy.env.set'), tone: 'success' };
}
const changed = (name: string): boolean => removing.has(name) || (values[name] ?? '') !== '';

/** Drops every edit: the open fields, the removals and the new key. */
function undo(): void {
  for (const name of Object.keys(values)) delete values[name];
  removing.clear();
  added.value = null;
}

function openValue(name: string): void {
  values[name] ??= '';
}

function toggleRemove(name: string): void {
  if (!removing.delete(name)) removing.add(name);
}

/** Forgets every typed value, keeping which fields are open. */
function clearValues(): void {
  for (const name of Object.keys(values)) values[name] = '';
  if (added.value) added.value = { ...added.value, value: '' };
}

/** Asks before a Save that removes keys, naming them; true when nothing is removed. */
async function confirmRemoval(sending: readonly DeployEnvChange[]): Promise<boolean> {
  const removed = sending.filter((change) => change.secret === null).map((change) => change.name);
  if (removed.length === 0) return true;
  const params = { n: removed.length, names: removed.join(', '), server: server.value ?? '' };
  return ctx.dialogs.confirm({
    title: t(
      server.value ? 'deploy.env.removeConfirm.title' : 'deploy.env.removeConfirm.titleAny',
      params,
      removed.length,
    ),
    message: t('deploy.env.removeConfirm.message', params, removed.length),
    confirmLabel: t('deploy.env.removeConfirm.confirm', params, removed.length),
    destructive: true,
  });
}

/** Set from the press until the save starts, so a double click can't queue a second confirm. */
let asking = false;

async function save(): Promise<void> {
  const sending = changes.value;
  if (sending.length === 0 || saving.value || asking || newProblem.value !== null) return;
  asking = true;
  const confirmed = await confirmRemoval(sending).finally(() => (asking = false));
  if (!confirmed) return;
  saving.value = true;
  const request = ctx.core.deploy.env.set({ ...where(), changes: sending });
  clearValues();
  const done = await tryCore('deploy.error.setEnv', () => request.then(() => true));
  saving.value = false;
  if (!done) return;
  for (const name of Object.keys(values)) delete values[name];
  removing.clear();
  added.value = null;
  await load();
}
</script>

<template>
  <section class="grid gap-3" data-testid="deploy.env">
    <div class="flex flex-wrap items-center gap-2">
      <CommonBadge
        v-if="keys"
        variant="secondary"
        class="min-w-0 font-mono font-normal break-all whitespace-normal"
        data-testid="deploy.env.file"
        >{{ keys.exists ? keys.file : t('deploy.env.noFile', { file: keys.file }) }}</CommonBadge
      >
      <CommonButton
        v-if="!added"
        size="sm"
        variant="outline"
        class="ml-auto"
        data-testid="deploy.env.add"
        @click="added = { name: '', value: '' }"
      >
        <Plus class="size-3.5" aria-hidden="true" />
        {{ t('deploy.env.add') }}
      </CommonButton>
    </div>
    <CommonCard v-if="keys && keys.keys.length > 0" class="gap-0 overflow-hidden rounded-[14px] p-0">
      <ul class="divide-line-faint grid divide-y" :aria-label="t('deploy.env.title')">
        <li
          v-for="key in keys.keys"
          :key="key.name"
          class="grid gap-2 px-4 py-2.5 text-sm"
          :class="changed(key.name) ? 'bg-warning-soft' : ''"
          :data-testid="`deploy.env.key.${key.name}`"
        >
          <span class="flex flex-wrap items-center gap-3">
            <KeyRound class="text-text-3 size-4 shrink-0" aria-hidden="true" />
            <code
              class="min-w-0 flex-1 font-mono text-[13px]"
              :class="removing.has(key.name) ? 'text-text-3 line-through' : 'text-text'"
              >{{ key.name }}</code
            >
            <span v-if="!key.empty" class="text-text-3 font-mono tracking-widest" aria-hidden="true">{{
              t('deploy.env.dots')
            }}</span>
            <CommonStatusLine :tone="stateOf(key).tone" class="text-xs">{{
              stateOf(key).text
            }}</CommonStatusLine>
            <CommonButton
              v-if="values[key.name] === undefined && !removing.has(key.name)"
              size="sm"
              variant="ghost"
              :data-testid="`deploy.env.key.${key.name}.set`"
              @click="openValue(key.name)"
              >{{ t('deploy.env.setValue') }}</CommonButton
            >
            <CommonButton
              size="icon-xs"
              variant="ghost"
              class="text-text-2"
              :aria-label="
                t(removing.has(key.name) ? 'deploy.env.keep' : 'deploy.env.remove', { name: key.name })
              "
              :title="t(removing.has(key.name) ? 'deploy.env.keep' : 'deploy.env.remove', { name: key.name })"
              :data-testid="`deploy.env.key.${key.name}.remove`"
              @click="toggleRemove(key.name)"
            >
              <component :is="removing.has(key.name) ? Undo2 : Trash2" class="size-3.5" aria-hidden="true" />
            </CommonButton>
          </span>
          <CommonInput
            v-if="values[key.name] !== undefined && !removing.has(key.name)"
            v-model="values[key.name]"
            type="password"
            autocomplete="off"
            spellcheck="false"
            class="h-8 font-mono text-xs"
            :aria-label="t('deploy.env.valueOf', { name: key.name })"
            :placeholder="t('deploy.env.newValue')"
            :data-testid="`deploy.env.key.${key.name}.value`"
          />
        </li>
      </ul>
    </CommonCard>
    <p v-else-if="keys" class="text-text-2 text-sm">{{ t('deploy.env.none') }}</p>
    <p v-if="keys?.truncated" class="text-text-3 text-xs">{{ t('deploy.env.truncated') }}</p>
    <CommonCard v-if="added" class="gap-1.5 rounded-[14px] px-4 py-3 text-xs">
      <div class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <CommonInput
          v-model="added.name"
          autocomplete="off"
          spellcheck="false"
          class="h-8 font-mono text-xs"
          :aria-label="t('deploy.env.newName')"
          :placeholder="t('deploy.env.newName')"
          :aria-invalid="newProblem ? true : undefined"
          :aria-describedby="newProblem ? 'deploy-env-new-error' : undefined"
          data-testid="deploy.env.new.name"
        />
        <CommonInput
          v-model="added.value"
          type="password"
          autocomplete="off"
          spellcheck="false"
          class="h-8 font-mono text-xs"
          :aria-label="t('deploy.env.newValue')"
          :placeholder="t('deploy.env.newValue')"
          data-testid="deploy.env.new.value"
        />
      </div>
      <p v-if="newProblem" id="deploy-env-new-error" class="text-danger" data-testid="deploy.env.new.error">
        {{ newProblem }}
      </p>
    </CommonCard>
    <div
      class="bg-surface-1 border-line sticky bottom-3 flex flex-wrap items-center gap-2 rounded-[14px] border px-4 py-2.5 shadow-sm"
      data-testid="deploy.env.bar"
    >
      <span v-if="summary" class="text-text min-w-0 flex-1 text-sm" data-testid="deploy.env.summary">{{
        summary
      }}</span>
      <span v-else class="text-text-3 min-w-0 flex-1 text-xs">{{ t('deploy.env.writeOnly') }}</span>
      <CommonButton
        v-if="changes.length > 0 || added"
        size="sm"
        variant="ghost"
        data-testid="deploy.env.undo"
        @click="undo"
        >{{ t('deploy.env.undo') }}</CommonButton
      >
      <CommonButton
        size="sm"
        :disabled="newProblem !== null"
        :disabled-reason="saveOff"
        data-testid="deploy.env.save"
        @click="save"
        >{{ saveLabel }}</CommonButton
      >
    </div>
    <p v-if="saveOff" class="text-text-3 text-xs" data-testid="deploy.env.save.disabledReason">
      {{ saveOff }}
    </p>
    <p v-if="summary" class="text-text-3 text-xs">{{ t('deploy.env.writeOnly') }}</p>
  </section>
</template>
