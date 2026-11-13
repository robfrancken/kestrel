<script setup lang="ts">
import type { McpLauncher, McpSnippet } from '@suite/contracts';
import { Copy, Bot } from '@lucide/vue';
import {
  CommonButton,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
  CommonCard,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// The setup snippets (plan §3.7, §3.8 item 2): what the core built for this computer, per client, with Copy. They
// hold the launcher only, never the token. A copy running from a disk image gets "move it first" instead.
defineProps<{ launcher: McpLauncher | null; snippets: McpSnippet[] }>();
const shell = useShell();
const { t } = useI18n();

function hint(snippet: McpSnippet): string {
  // The core writes the command for the shell it expects here: PowerShell on Windows (review of #434).
  if (snippet.kind === 'command')
    return t(shell.platform.platform === 'win32' ? 'mcp.snippets.powershell' : 'mcp.snippets.command');
  return snippet.file === null
    ? t('mcp.snippets.genericFile')
    : t('mcp.snippets.file', { file: snippet.file });
}

async function copy(snippet: McpSnippet): Promise<void> {
  try {
    await shell.platform.clipboard.writeText(snippet.text);
    shell.toasts.show({ kind: 'success', title: t('mcp.snippets.copied') });
  } catch {
    shell.toasts.show({ kind: 'error', title: t('mcp.snippets.copyFailed') });
  }
}
</script>

<template>
  <CommonCard class="gap-3 p-4" data-testid="mcp.snippets">
    <h4 class="text-text m-0 flex items-center gap-2 text-sm font-semibold">
      <Bot class="text-text-3 size-4 shrink-0" aria-hidden="true" />{{ t('mcp.snippets.heading') }}
    </h4>
    <p
      v-if="launcher === null || snippets.length === 0"
      class="text-text-2 text-sm"
      data-testid="mcp.snippets.none"
    >
      {{ t('mcp.snippets.none') }}
    </p>
    <p v-else-if="launcher.temporary" class="text-sm" role="note" data-testid="mcp.snippets.temporary">
      {{ t('mcp.snippets.temporary') }}
    </p>
    <template v-else>
      <CommonTabs :default-value="snippets[0]?.client" class="flex flex-col gap-2">
        <CommonTabsList variant="segmented" :aria-label="t('mcp.snippets.label')">
          <CommonTabsTrigger
            v-for="snippet in snippets"
            :key="snippet.client"
            :value="snippet.client"
            :data-testid="`mcp.snippets.tab.${snippet.client}`"
          >
            {{ t(`mcp.snippets.client.${snippet.client}`) }}
          </CommonTabsTrigger>
        </CommonTabsList>
        <CommonTabsContent
          v-for="snippet in snippets"
          :key="snippet.client"
          :value="snippet.client"
          class="flex flex-col items-start gap-2"
        >
          <p class="text-text-2 text-sm" :data-testid="`mcp.snippets.hint.${snippet.client}`">
            {{ hint(snippet) }}
          </p>
          <pre
            dir="ltr"
            class="bg-surface-1 border-line w-full overflow-x-auto rounded-lg border p-2.5 font-mono text-xs whitespace-pre-wrap break-all"
            :data-testid="`mcp.snippets.text.${snippet.client}`"
            >{{ snippet.text }}</pre>
          <CommonButton
            size="sm"
            variant="outline"
            :data-testid="`mcp.snippets.copy.${snippet.client}`"
            @click="copy(snippet)"
          >
            <Copy />{{ t('mcp.snippets.copy') }}
          </CommonButton>
        </CommonTabsContent>
      </CommonTabs>
      <p class="text-text-2 text-xs" data-testid="mcp.snippets.scope">{{ t('mcp.snippets.scope') }}</p>
    </template>
  </CommonCard>
</template>
