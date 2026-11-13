<script setup lang="ts">
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
  CommonIconTile,
  CommonInput,
  CommonKbd,
} from '@suite/ui-kit';
import { Keyboard, MoreHorizontal, TriangleAlert } from '@lucide/vue';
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
import KeyRecorder from './KeyRecorder.vue';

// The keymap editor (WP 2.7 item 4; UI-13, board SetShortcuts): every registered command under a small heading for its
// category, with its shortcut, which a click records anew ("Press the new keys…", with Cancel); "Custom" marks a changed
// one, and its ··· menu removes or resets it. A combination another command runs already is one amber sentence under
// the row, and pressing it again moves it here. Search by command or key; Reset all is in the page header's ··· menu
// (KeymapActions). Everything is stored in `keymap.overrides`, which the shell keymap, palette, native menu and editor
// all read. Settings v2 (board SetShortcuts): each category is a card, an applet's led by its tile; the row being
// recorded is tinted blue; a clash is one amber line.
const shell = useShellInternal();
const i18n = useI18n();
const { t } = i18n;
const platform = shell.platform.platform;
const query = shallowRef('');
const recording = shallowRef<string | null>(null);
/** A clashing combination just pressed while recording: pressing it again moves it to the command recorded. */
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
/** The rows on screen in groups, one per category, in the order their first command registered. */
const groups = computed(() => {
  const byCategory = new Map<string | null, KeymapRow[]>();
  for (const row of shown.value) {
    const rows = byCategory.get(row.category) ?? [];
    rows.push(row);
    byCategory.set(row.category, rows);
  }
  return [...byCategory].map(([category, rows]) => {
    // An applet's commands lead their card with the applet's tile (Settings v2, board SetShortcuts).
    const appletId = rows[0] ? (shell.registry.appletOf.command.get(rows[0].id) ?? null) : null;
    return {
      category,
      title: category === null ? t('settings.keymap.otherCategory') : label(category),
      applet: shell.registry.applets.find((applet) => applet.id === appletId) ?? null,
      rows,
    };
  });
});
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

function stopRecording(): void {
  recording.value = null;
  pending.value = null;
}

/** A combination pressed in the recorder: saved, unless another command runs it, which asks for it once more. */
async function recorded(id: string, spec: string): Promise<void> {
  const again = pending.value?.id === id && pending.value.spec === spec ? pending.value : null;
  const others = again?.others ?? collisions(shell.keymap.value, spec, id, platform);
  if (others.length > 0 && !again) {
    pending.value = { id, spec, others };
    return;
  }
  stopRecording();
  await save(rebind(overrides.value, id, spec, others));
}

const names = (ids: string[]): string => ids.map(titleOf).join(', ');
const testid = (row: KeymapRow, part: string): string => `settings.keymap.row.${row.id}.${part}`;
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="settings.keymap" data-setting-key="keymap.overrides">
    <CommonInput
      v-model="query"
      type="search"
      :placeholder="t('settings.keymap.search')"
      :aria-label="t('settings.keymap.search')"
      data-testid="settings.keymap.search"
    />
    <p v-if="error" role="alert" class="text-danger text-xs" data-testid="settings.keymap.error">
      {{ error }}
    </p>
    <p v-if="shown.length === 0" class="text-text-2 text-sm" data-testid="settings.keymap.empty">
      {{ t('settings.keymap.empty') }}
    </p>
    <CommonCard
      v-for="group in groups"
      :key="group.category ?? ''"
      class="gap-0 px-4 py-1"
      :data-testid="`settings.keymap.group.${group.category ?? 'other'}`"
    >
      <h3 class="text-text m-0 flex items-center gap-2 pt-3 pb-1 text-sm font-semibold">
        <CommonIconTile v-if="group.applet" :applet="group.applet.id" :size="30"
          ><component :is="group.applet.icon" aria-hidden="true"
        /></CommonIconTile>
        <Keyboard v-else class="text-text-3 size-4 shrink-0" aria-hidden="true" />
        {{ group.title }}
      </h3>
      <ul class="divide-line-faint m-0 flex list-none flex-col divide-y p-0" :aria-label="group.title">
        <li
          v-for="row in group.rows"
          :key="row.id"
          class="group/row -mx-2 grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 rounded-[9px] px-2 py-2"
          :class="recording === row.id ? 'bg-info-soft' : undefined"
          :data-testid="`settings.keymap.row.${row.id}`"
          :data-command="row.id"
        >
          <span class="text-text min-w-0 truncate text-sm" :data-testid="testid(row, 'title')">{{
            titleOf(row.id)
          }}</span>
          <div class="flex items-center gap-1">
            <template v-if="recording === row.id">
              <KeyRecorder
                :platform="platform"
                @record="(spec) => recorded(row.id, spec)"
                @cancel="stopRecording"
              />
              <CommonButton
                variant="ghost"
                size="sm"
                class="text-text-2"
                data-testid="settings.keymap.recordCancel"
                @click="stopRecording"
              >
                {{ t('settings.keymap.cancel') }}
              </CommonButton>
            </template>
            <template v-else>
              <CommonBadge
                v-if="row.source === 'user'"
                tone="neutral"
                :dot="false"
                class="mr-1"
                :data-testid="testid(row, 'source')"
                >{{ t('settings.keymap.source.user') }}</CommonBadge
              >
              <CommonButton
                variant="ghost"
                size="sm"
                :aria-label="t('settings.keymap.recordLabel', { command: titleOf(row.id) })"
                :data-testid="`settings.keymap.${row.id}.record`"
                @click="startRecording(row.id)"
              >
                <span :data-testid="testid(row, 'binding')">
                  <CommonKbd v-if="row.binding">{{ row.binding }}</CommonKbd>
                  <span v-else class="text-text-3 text-xs">{{ t('settings.keymap.notBound') }}</span>
                </span>
              </CommonButton>
              <CommonDropdownMenu>
                <CommonDropdownMenuTrigger as-child>
                  <CommonButton
                    variant="ghost"
                    size="icon-sm"
                    class="text-text-3 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100"
                    :aria-label="t('settings.keymap.rowMore', { command: titleOf(row.id) })"
                    :data-testid="`settings.keymap.${row.id}.more`"
                  >
                    <MoreHorizontal aria-hidden="true" />
                  </CommonButton>
                </CommonDropdownMenuTrigger>
                <CommonDropdownMenuContent align="end">
                  <CommonDropdownMenuItem
                    :disabled="row.binding === null"
                    :data-testid="`settings.keymap.${row.id}.unbind`"
                    @select="save(unbind(overrides, [row.id]))"
                  >
                    {{ t('settings.keymap.unbind') }}
                  </CommonDropdownMenuItem>
                  <CommonDropdownMenuItem
                    :disabled="row.source === 'default'"
                    :data-testid="`settings.keymap.${row.id}.reset`"
                    @select="save(resetOne(overrides, row.id))"
                  >
                    {{ t('settings.reset') }}
                  </CommonDropdownMenuItem>
                </CommonDropdownMenuContent>
              </CommonDropdownMenu>
            </template>
          </div>
          <p
            v-if="pending?.id === row.id"
            role="alert"
            class="text-warning col-span-2 m-0 flex items-center gap-1.5 text-xs"
            data-testid="settings.keymap.conflict"
          >
            <TriangleAlert class="size-3.5 shrink-0" aria-hidden="true" />
            {{
              t('settings.keymap.conflict', {
                key: display(pending.spec),
                command: titleOf(pending.id),
                others: names(pending.others),
              })
            }}
          </p>
          <div
            v-if="row.conflicts.length > 0"
            class="text-warning col-span-2 flex items-center gap-2 text-xs"
            :data-testid="testid(row, 'conflict')"
          >
            <span>{{ t('settings.keymap.alsoBound', { others: names(row.conflicts) }) }}</span>
            <CommonButton
              variant="outline"
              size="sm"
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
    </CommonCard>
  </div>
</template>
