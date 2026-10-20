<script setup lang="ts">
import type { SqlDialect } from '@suite/sql-tools';
import { CommonButton, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef } from 'vue';

import type { CursorChangeEvent, ErrorMarker, RunEvent, SqlEditorApi } from '../src/api';
import { SqlDiffView, SqlEditor } from '../src/index';
import type { EditorSettings } from '../src/types';
import { demoSchemaProvider, DIFF_LEFT, DIFF_RIGHT, largeScript, SAMPLE } from './fixture';

// The demo harness (WP 1.10 item 10): `pnpm --filter @suite/sql-editor dev`. Query string: ?theme=dark,
// ?dialect=mysql, ?vim=1, ?diff=1 (<SqlDiffView> in place of the editor). The browser tests (test/browser/) drive it
// through its data-testids.

const params = new URLSearchParams(location.search);
const DIALECTS: SqlDialect[] = ['postgres', 'mysql', 'mariadb', 'sqlite', 'generic'];

const dialect = ref<SqlDialect>(
  (DIALECTS as string[]).includes(params.get('dialect') ?? '')
    ? (params.get('dialect') as SqlDialect)
    : 'postgres',
);
const dark = ref(params.get('theme') === 'dark');
const vim = ref(params.get('vim') === '1');
const diff = params.get('diff') === '1';
/** A sample of the chords a host reserves in Vim mode (the query tab passes its app commands' chords). */
const RESERVED_KEYS = ['Mod+W', 'Mod+T', 'Ctrl+B'];
const lastExCommand = ref('');
const value = shallowRef(SAMPLE);
const editorKey = ref(0);
const errorMarkers = shallowRef<ErrorMarker[]>([]);
const lastRun = shallowRef<RunEvent | null>(null);
const formatCount = ref(0);
const cursor = shallowRef<CursorChangeEvent | null>(null);
const loadMs = ref<number | null>(null);
const typing = shallowRef<{ samples: number; median: number; p95: number; max: number } | null>(null);
const settings = ref<EditorSettings>({
  fontFamily: '',
  fontSize: 13,
  tabSize: 2,
  lineNumbers: true,
  wordWrap: false,
  autocomplete: true,
});

const editor = useTemplateRef<SqlEditorApi>('editor');

const applyTheme = (): void => {
  document.documentElement.classList.toggle('dark', dark.value);
};
onMounted(applyTheme);

function toggleTheme(): void {
  dark.value = !dark.value;
  applyTheme();
}

const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** Opens a 5 MB script in a fresh editor and times it until the editor has painted (acceptance criterion 4). */
async function openLarge(): Promise<void> {
  const script = largeScript();
  const start = performance.now();
  value.value = script;
  errorMarkers.value = [];
  editorKey.value++;
  await nextTick();
  await frame();
  await frame();
  loadMs.value = Math.round(performance.now() - start);
}

function showErrorMarker(): void {
  const at = value.value.indexOf('JOIN');
  errorMarkers.value = at === -1 ? [] : [{ from: at, to: at + 4, message: 'syntax error at or near "JOIN"' }];
}

function revealUpdate(): void {
  const at = value.value.lastIndexOf('UPDATE');
  if (at !== -1) editor.value?.revealRange(at, at + 'UPDATE'.length);
}

// Typing latency (acceptance criterion 4): from a keydown to the end of the synchronous work that applied the
// change, including the layout it forces. Samples are kept for the browser test and summarized on screen.
let keydownAt: number | null = null;
const samples: number[] = [];

function onKeydown(): void {
  keydownAt = performance.now();
}

function onUpdate(next: string): void {
  value.value = next;
}

// Every typed character moves the cursor, so cursor-change marks the end of the keystroke's work.
function onCursor(event: CursorChangeEvent): void {
  cursor.value = event;
  if (keydownAt === null) return;
  const started = keydownAt;
  keydownAt = null;
  // The editor's DOM is updated after its listeners return; measure once that synchronous work is done.
  queueMicrotask(() => {
    document.querySelector('.cm-content')?.getBoundingClientRect();
    samples.push(performance.now() - started);
    const sorted = [...samples].sort((a, b) => a - b);
    const pick = (q: number): number =>
      Number((sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0).toFixed(2));
    typing.value = { samples: sorted.length, median: pick(0.5), p95: pick(0.95), max: pick(1) };
  });
}

function resetTyping(): void {
  samples.length = 0;
  typing.value = null;
}

const lastRunText = computed(() => (lastRun.value ? JSON.stringify(lastRun.value) : ''));
</script>

<template>
  <div class="flex h-screen flex-col bg-background text-foreground" @keydown.capture="onKeydown">
    <header class="flex flex-wrap items-center gap-2 border-b border-border p-2">
      <CommonNativeSelect v-model="dialect" data-testid="demo.dialect" class="w-36">
        <CommonNativeSelectOption v-for="id in DIALECTS" :key="id" :value="id">{{
          id
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
      <CommonButton variant="outline" data-testid="demo.theme" @click="toggleTheme">
        {{ dark ? 'Light theme' : 'Dark theme' }}
      </CommonButton>
      <CommonButton variant="outline" data-testid="demo.large" @click="openLarge"
        >Open 5 MB script</CommonButton
      >
      <CommonButton variant="outline" data-testid="demo.errorMarker" @click="showErrorMarker"
        >Error marker</CommonButton
      >
      <CommonButton variant="outline" data-testid="demo.reveal" @click="revealUpdate"
        >Reveal UPDATE</CommonButton
      >
      <CommonButton
        variant="outline"
        data-testid="demo.lineNumbers"
        @click="settings.lineNumbers = !settings.lineNumbers"
      >
        Line numbers
      </CommonButton>
      <CommonButton variant="outline" data-testid="demo.wrap" @click="settings.wordWrap = !settings.wordWrap">
        Wrap
      </CommonButton>
      <CommonButton variant="outline" data-testid="demo.resetTyping" @click="resetTyping"
        >Reset typing stats</CommonButton
      >
      <CommonButton variant="outline" data-testid="demo.vim" @click="vim = !vim">
        {{ vim ? 'Default keys' : 'Vim keys' }}
      </CommonButton>
    </header>
    <main class="min-h-0 flex-1">
      <SqlDiffView
        v-if="diff"
        :left="DIFF_LEFT"
        :right="DIFF_RIGHT"
        :dialect="dialect"
        :settings="settings"
        left-label="Source"
        right-label="Target"
      />
      <SqlEditor
        v-else
        :key="editorKey"
        ref="editor"
        :model-value="value"
        :dialect="dialect"
        :settings="settings"
        :schema-provider="demoSchemaProvider"
        :error-markers="errorMarkers"
        :key-bindings="vim ? 'vim' : 'default'"
        :reserved-keys="RESERVED_KEYS"
        @update:model-value="onUpdate"
        @run="lastRun = $event"
        @cursor-change="onCursor"
        @format="formatCount++"
        @ex-command="lastExCommand = $event.name"
      />
    </main>
    <footer class="grid grid-cols-6 gap-2 border-t border-border p-2 font-mono text-xs text-muted-foreground">
      <span
        >run: <output data-testid="demo.lastRun">{{ lastRunText }}</output></span
      >
      <span
        >cursor: <output data-testid="demo.cursor">{{ cursor ? JSON.stringify(cursor) : '' }}</output></span
      >
      <span
        >format requests: <output data-testid="demo.formatCount">{{ formatCount }}</output></span
      >
      <span
        >5 MB open: <output data-testid="demo.loadMs">{{ loadMs ?? '' }}</output> ms</span
      >
      <span
        >typing: <output data-testid="demo.typing">{{ typing ? JSON.stringify(typing) : '' }}</output></span
      >
      <span
        >ex command: <output data-testid="demo.exCommand">{{ lastExCommand }}</output></span
      >
    </footer>
  </div>
</template>
