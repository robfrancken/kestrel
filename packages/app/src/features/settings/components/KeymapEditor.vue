<script setup lang="ts">
import {
  CommonButton,
  CommonInput,
  CommonKbd,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { commandTitle } from '#app/services/commands';
import { parseChord, formatChord } from '#app/services/keybindings';
import { useShellInternal } from '#app/shell/use-shell';
import {
  collisions,
  keymapRows,
  rebind,
  resetOne,
  rowMatches,
  unbind,
  type KeymapRow,
  type Overrides,
} from '../composables/keymap';
import { useSettingText } from '../composables/search';
import KeyRecorder from './KeyRecorder.vue';

// The keymap editor (WP 2.7 item 4): every registered command with its category, binding and its source; search by
// command or key; record, unbind and reset; conflicts from the shell keymap with a "reassign" choice. Everything is
// stored in `keymap.overrides`, which the shell keymap, palette, native menu and editor all read.
const shell = useShellInternal();
const i18n = useI18n();
const { t } = i18n;
const text = useSettingText();
const platform = shell.platform.platform;
const query = shallowRef('');
const recording = shallowRef<string | null>(null);
const pending = shallowRef<{ id: string; spec: string; others: string[] } | null>(null);
const error = shallowRef<string | null>(null);

const label = (key: string | null, params?: Readonly<Record<string, string | number>>): string =>
  key === null ? '' : i18n.te(key) ? (params ? t(key, params) : t(key)) : key;
const titleOf = (id: string): string => {
  const command = shell.registry.commands.get(id);
  return command ? commandTitle(command, label) : id;
};
const overrides = computed<Overrides>(() => shell.settings.settings['keymap.overrides']);
const rows = computed(() =>
  keymapRows(shell.registry.commands.values(), shell.keymap.value, overrides.value, platform),
);
const shown = computed(() =>
  rows.value.filter((row) =>
    rowMatches(row, query.value, { title: titleOf(row.id), category: label(row.category) }),
  ),
);
const display = (spec: string): string => {
  const chord = parseChord(spec, platform);
  return chord ? formatChord(chord, platform) : spec;
};

async function save(next: Overrides): Promise<void> {
  try {
    await shell.settings.set('keymap.overrides', next);
    error.value = null;
  } catch (cause) {
    error.value = t('settings.error.invalid', { detail: cause instanceof Error ? cause.message : '' });
  }
}

function startRecording(id: string): void {
  pending.value = null;
  recording.value = id;
}

async function recorded(id: string, spec: string): Promise<void> {
  recording.value = null;
  const others = collisions(shell.keymap.value, spec, id, platform);
  if (others.length > 0) {
    pending.value = { id, spec, others };
    return;
  }
  await save(rebind(overrides.value, id, spec));
}

async function reassign(): Promise<void> {
  const change = pending.value;
  if (!change) return;
  pending.value = null;
  await save(rebind(overrides.value, change.id, change.spec, change.others));
}

// Set before the confirm, so a double press asks, and resets, once.
let resetting = false;

async function resetAll(): Promise<void> {
  if (resetting) return;
  resetting = true;
  try {
    const ok = await shell.dialogs.confirm({
      title: t('settings.keymap.resetAllTitle'),
      message: t('settings.keymap.resetAllMessage'),
      confirmLabel: t('settings.keymap.resetAllConfirm'),
      destructive: true,
    });
    if (ok) await save({});
  } finally {
    resetting = false;
  }
}

/** Reset all's tooltip (UI clarity, pass 2): how many it resets, or why it's off. */
const resetAllTip = computed(() => {
  const count = Object.keys(overrides.value).length;
  return count === 0 ? t('settings.keymap.resetAllNone') : t('settings.keymap.resetAllTip', { count }, count);
});

const names = (ids: string[]): string => ids.map(titleOf).join(', ');
const testid = (row: KeymapRow, part: string): string => `settings.keymap.row.${row.id}.${part}`;
</script>

<template>
  <div class="flex flex-col gap-3" data-testid="settings.keymap" data-setting-key="keymap.overrides">
    <p class="text-text-2 text-xs" data-testid="settings.keymap.description">
      {{ text.description('keymap.overrides') }}
    </p>
    <div class="flex items-center gap-2">
      <CommonInput
        v-model="query"
        type="search"
        :placeholder="t('settings.keymap.search')"
        :aria-label="t('settings.keymap.search')"
        data-testid="settings.keymap.search"
      />
      <CommonTooltipProvider :delay-duration="400">
        <CommonTooltip>
          <CommonTooltipTrigger as-child>
            <CommonButton
              variant="outline"
              class="disabled:pointer-events-auto"
              :disabled="Object.keys(overrides).length === 0"
              data-testid="settings.keymap.resetAll"
              @click="resetAll().catch(() => undefined)"
            >
              {{ t('settings.keymap.resetAll') }}
            </CommonButton>
          </CommonTooltipTrigger>
          <CommonTooltipContent data-testid="settings.keymap.resetAll.tooltip">{{
            resetAllTip
          }}</CommonTooltipContent>
        </CommonTooltip>
      </CommonTooltipProvider>
    </div>
    <p v-if="error" role="alert" class="text-danger text-xs" data-testid="settings.keymap.error">
      {{ error }}
    </p>
    <div
      v-if="pending"
      role="alert"
      class="bg-danger-soft text-danger flex flex-col gap-2 rounded-md p-3 text-sm"
      data-testid="settings.keymap.conflict"
    >
      <p>
        {{
          t('settings.keymap.conflict', {
            key: display(pending.spec),
            command: titleOf(pending.id),
            others: names(pending.others),
          })
        }}
      </p>
      <div class="flex gap-2">
        <CommonButton variant="default" data-testid="settings.keymap.reassign" @click="reassign()">
          {{ t('settings.keymap.reassign', { command: titleOf(pending.id) }) }}
        </CommonButton>
        <CommonButton variant="outline" data-testid="settings.keymap.cancel" @click="pending = null">
          {{ t('settings.keymap.cancel') }}
        </CommonButton>
      </div>
    </div>
    <p v-if="shown.length === 0" class="text-text-2 text-sm" data-testid="settings.keymap.empty">
      {{ t('settings.keymap.empty') }}
    </p>
    <ul class="divide-line-faint flex flex-col divide-y" :aria-label="t('settings.section.keymap')">
      <li
        v-for="row in shown"
        :key="row.id"
        class="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 py-2"
        :data-testid="`settings.keymap.row.${row.id}`"
        :data-command="row.id"
      >
        <div class="flex min-w-0 flex-col">
          <span class="text-text truncate text-sm">
            <span v-if="row.category" class="text-text-2 mr-1" :data-testid="testid(row, 'category')"
              >{{ t('settings.keymap.category', { category: label(row.category) }) }}
            </span>
            <span :data-testid="testid(row, 'title')">{{ titleOf(row.id) }}</span>
          </span>
          <span class="text-text-3 font-mono text-xs">{{ row.id }}</span>
        </div>
        <div class="flex items-center gap-2">
          <KeyRecorder
            v-if="recording === row.id"
            :platform="platform"
            @record="(spec) => recorded(row.id, spec)"
            @cancel="recording = null"
          />
          <span v-else :data-testid="testid(row, 'binding')">
            <CommonKbd v-if="row.binding">{{ row.binding }}</CommonKbd>
            <span v-else class="text-text-3 text-xs">{{ t('settings.keymap.notBound') }}</span>
          </span>
          <span
            :class="row.source === 'user' ? 'text-text' : 'text-text-3'"
            class="text-xs"
            :data-testid="testid(row, 'source')"
          >
            {{ t(`settings.keymap.source.${row.source}`) }}
          </span>
          <CommonButton
            variant="ghost"
            :aria-label="t('settings.keymap.recordLabel', { command: titleOf(row.id) })"
            :data-testid="`settings.keymap.${row.id}.record`"
            @click="startRecording(row.id)"
          >
            {{ t('settings.keymap.record') }}
          </CommonButton>
          <CommonButton
            variant="ghost"
            :disabled="row.binding === null"
            :aria-label="t('settings.keymap.unbindLabel', { command: titleOf(row.id) })"
            :data-testid="`settings.keymap.${row.id}.unbind`"
            @click="save(unbind(overrides, [row.id]))"
          >
            {{ t('settings.keymap.unbind') }}
          </CommonButton>
          <CommonButton
            variant="ghost"
            :disabled="row.source === 'default'"
            :aria-label="t('settings.keymap.resetLabel', { command: titleOf(row.id) })"
            :data-testid="`settings.keymap.${row.id}.reset`"
            @click="save(resetOne(overrides, row.id))"
          >
            {{ t('settings.reset') }}
          </CommonButton>
        </div>
        <div
          v-if="row.conflicts.length > 0"
          class="text-danger col-span-2 flex items-center gap-2 text-xs"
          :data-testid="testid(row, 'conflict')"
        >
          <span>{{ t('settings.keymap.alsoBound', { others: names(row.conflicts) }) }}</span>
          <CommonButton
            variant="outline"
            :data-testid="`settings.keymap.${row.id}.keep`"
            @click="save(unbind(overrides, row.conflicts))"
          >
            {{ t('settings.keymap.keep', { command: titleOf(row.id) }) }}
          </CommonButton>
        </div>
        <p
          v-if="row.shared.length > 0 && row.binding"
          class="text-text-3 col-span-2 text-xs"
          :data-testid="testid(row, 'shared')"
        >
          {{ t('settings.keymap.shared', { key: row.binding, others: names(row.shared) }) }}
        </p>
      </li>
    </ul>
  </div>
</template>
