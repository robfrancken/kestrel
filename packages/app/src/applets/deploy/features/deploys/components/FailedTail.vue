<script setup lang="ts">
import type { DeployRun } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { releaseRoots, tailParts } from '../composables/frames';
import { frameHandoff, runHandoff, type Handoff } from '../composables/handoffs';

// The failed step's last lines (deploy applet design §4.1 "Run tab"): the server's text, shown as text. While
// shell.openInEditor exists, its PHP stack frames under the run's own release are links that open the file at that
// line in the user's editor (deploy Phase 2 plan §3.8).
const props = defineProps<{ run: DeployRun; tail: string }>();
const { t } = useI18n();
const ctx = useShell();

interface Shown {
  text: string;
  link: { n: number; handoff: Handoff; title: string } | null;
}

const parts = computed<Shown[]>(() => {
  const roots = ctx.commands.exists('shell.openInEditor') ? releaseRoots(props.run) : [];
  let frames = 0;
  return tailParts(props.tail, roots).map(({ text, frame }) =>
    frame === null
      ? { text, link: null }
      : {
          text,
          link: {
            n: frames++,
            handoff: frameHandoff(props.run, frame),
            title: t('deploy.run.frame', { file: frame.path.slice(frame.root.length + 1), line: frame.line }),
          },
        },
  );
});
</script>

<template>
  <pre
    class="bg-surface-1 max-h-40 overflow-auto rounded p-2 font-mono text-xs whitespace-pre-wrap"
    data-testid="deploy.run.failedTail"
  ><template v-for="(part, i) in parts" :key="i"><CommonButton v-if="part.link" variant="link" class="inline h-auto p-0 font-mono text-xs break-all whitespace-pre-wrap" :title="part.link.title" :data-testid="`deploy.run.frame.${part.link.n}`" @click="runHandoff(part.link.handoff)">{{ part.text }}</CommonButton><template v-else>{{ part.text }}</template></template></pre>
</template>
