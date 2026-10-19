<script setup lang="ts">
import type { CodeTraceFrame } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowReactive } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { canHandOff } from '../explain/handoff';
import type { ExceptionEvent } from '../stores/runs';

// An exception (run-code design §3.2 "Exceptions"): class, message and where it came from, the trace with each run of
// vendor frames folded behind one button, and the exceptions that caused it. A QueryException's statement opens in the
// database applet at its error (hand-off #2, query-lens design amendment 5).
const props = defineProps<{ exception: ExceptionEvent; runId: string }>();
const { t } = useI18n();
const shell = useShell();
const failing = computed(() =>
  props.exception.query && canHandOff('failing', props.exception.query.driver) ? props.exception.query : null,
);

function openFailing(): void {
  void shell.commands
    .execute('code.openFailingSql', { payload: { runId: props.runId } })
    .catch(() => undefined);
}

/** Frames grouped: each of the scratchpad's or the app's own, and each run of vendor frames as one group. */
const groups = computed(() => {
  const result: { start: number; frames: CodeTraceFrame[]; vendor: boolean }[] = [];
  props.exception.trace.forEach((frame, index) => {
    const last = result.at(-1);
    if (frame.vendor && last?.vendor) last.frames.push(frame);
    else result.push({ start: index, frames: [frame], vendor: frame.vendor });
  });
  return result;
});
const opened = shallowReactive(new Set<number>());

/** `code://users` line 2 reads "users, line 2"; other files keep their path. */
function where(file: string | null, line: number | null): string {
  if (file === null) return t('code.exception.unknownPlace');
  const name = file.startsWith('code://') ? file.slice('code://'.length) : file;
  return line === null ? name : t('code.exception.place', { file: name, line });
}

function toggle(start: number): void {
  if (opened.has(start)) opened.delete(start);
  else opened.add(start);
}
</script>

<template>
  <div class="grid gap-3 p-3 text-sm" data-testid="code.exception">
    <div class="grid gap-1">
      <p class="text-danger font-mono font-semibold break-all" data-testid="code.exception.class">
        {{ exception.class }}
      </p>
      <p class="text-text break-words whitespace-pre-wrap" data-testid="code.exception.message">
        {{ exception.message }}
      </p>
      <p class="text-text-2 font-mono text-xs" data-testid="code.exception.where">
        {{ where(exception.file, exception.line) }}
      </p>
      <CommonButton
        v-if="failing"
        variant="outline"
        size="sm"
        class="justify-self-start"
        data-testid="code.exception.openFailingSql"
        @click="openFailing"
        >{{ t('code.exception.openFailingSql') }}</CommonButton
      >
    </div>
    <section v-if="exception.trace.length > 0" class="grid gap-1">
      <h3 class="text-text-3 text-xs font-medium">{{ t('code.exception.trace') }}</h3>
      <ol class="text-data grid gap-0.5 font-mono">
        <template v-for="group in groups" :key="group.start">
          <li v-if="group.vendor && !opened.has(group.start)">
            <CommonButton
              variant="ghost"
              size="xs"
              class="text-text-3"
              :aria-expanded="false"
              :data-testid="`code.exception.vendor.${group.start}`"
              @click="toggle(group.start)"
              >{{
                t('code.exception.vendorFrames', { count: group.frames.length }, group.frames.length)
              }}</CommonButton
            >
          </li>
          <template v-else>
            <li
              v-for="(frame, offset) in group.frames"
              :key="group.start + offset"
              class="grid"
              :class="frame.vendor ? 'text-text-3' : 'text-text'"
              :data-testid="`code.exception.frame.${group.start + offset}`"
            >
              <span class="break-all">{{ frame.call }}</span>
              <span class="text-text-3 text-xs break-all">{{ where(frame.file, frame.line) }}</span>
            </li>
          </template>
        </template>
      </ol>
    </section>
    <section v-if="exception.previous.length > 0" class="grid gap-1">
      <h3 class="text-text-3 text-xs font-medium">{{ t('code.exception.previous') }}</h3>
      <ul class="grid gap-1">
        <li
          v-for="(previous, index) in exception.previous"
          :key="index"
          :data-testid="`code.exception.previous.${index}`"
        >
          <span class="text-danger font-mono">{{ previous.class }}</span>
          <span class="text-text-2"> {{ previous.message }}</span>
          <span class="text-text-3 block font-mono text-xs">{{ where(previous.file, previous.line) }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>
