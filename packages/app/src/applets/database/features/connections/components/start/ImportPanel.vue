<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { FileText } from '@lucide/vue';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { connectionActions } from '#app/applets/database/features/connections/composables/actions';
import { useCount } from './count';
import StartPanel from './StartPanel.vue';
import { LINK, PANEL_ROW } from './styles';

// Bring your connections (approved design): the other apps the import feature checked on this computer, each found
// one with its count and an Import that opens that feature's wizard at it, and "Import a file…". Features never import
// each other, so the list comes from the import feature's `importConnections.detect` command and Import runs
// `connections.importExternal { source }`; without that feature only "Import a file…" is left. The side column joins
// the apps it didn't find into one line; the first run lists every app.
const props = defineProps<{ variant: 'side' | 'firstRun' }>();
const ctx = useShell();
const { t } = useI18n();
const actions = connectionActions(ctx);
const count = useCount();

interface DetectedApp {
  source: string;
  name: string;
  found: boolean;
  count: number | null;
}

const isApp = (value: unknown): value is DetectedApp =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as DetectedApp).source === 'string' &&
  typeof (value as DetectedApp).name === 'string' &&
  typeof (value as DetectedApp).found === 'boolean';

const apps = shallowRef<DetectedApp[]>([]);
onMounted(async () => {
  if (!ctx.commands.exists('importConnections.detect')) return;
  const result = await ctx.commands.execute('importConnections.detect').catch(() => []);
  apps.value = Array.isArray(result) ? result.filter(isApp) : [];
});

const shown = computed(() => (props.variant === 'side' ? apps.value.filter((a) => a.found) : apps.value));
const missing = computed(() =>
  props.variant === 'side'
    ? apps.value
        .filter((a) => !a.found)
        .map((a) => a.name)
        .join(', ')
    : '',
);

const importApp = (source: string): void =>
  void ctx.commands.execute('connections.importExternal', { source }).catch(() => undefined);
</script>

<template>
  <StartPanel
    :title="variant === 'side' ? t('connections.import.title') : t('connections.import.firstRunTitle')"
    :level="variant === 'side' ? 'h3' : 'h2'"
    data-testid="connections.import"
  >
    <template v-if="variant === 'firstRun'" #aside>
      <span class="flex-1" />
      <CommonButton
        variant="ghost"
        :class="LINK"
        data-testid="connections.import.file"
        @click="actions.importFile()"
      >
        <FileText class="size-[13px]" />{{ t('connections.import.file') }}
      </CommonButton>
    </template>
    <p v-if="apps.length > 0" class="text-text-3 m-0 px-3.5 pb-2.5 text-xs leading-normal">
      {{ variant === 'side' ? t('connections.import.intro') : t('connections.import.firstRunIntro') }}
    </p>
    <div
      v-for="app in shown"
      :key="app.source"
      :class="[PANEL_ROW, variant === 'firstRun' ? 'h-11' : '', app.found ? '' : 'text-text-3']"
      :data-testid="`connections.import.app.${app.source}`"
    >
      <span class="min-w-0 flex-1 truncate" :class="app.found ? 'font-medium' : ''">{{ app.name }}</span>
      <template v-if="app.found">
        <span v-if="app.count !== null" class="text-text-3 text-xs tabular-nums">{{ count(app.count) }}</span>
        <CommonButton
          variant="outline"
          size="sm"
          :aria-label="t('connections.import.actionLabel', { name: app.name })"
          :data-testid="`connections.import.app.${app.source}.import`"
          @click="importApp(app.source)"
          >{{ t('connections.import.action') }}</CommonButton
        >
      </template>
      <span v-else class="text-xs">{{ t('connections.import.notFound') }}</span>
    </div>
    <div v-if="missing !== ''" :class="[PANEL_ROW, 'text-text-3']" data-testid="connections.import.notFound">
      <span class="min-w-0 flex-1 truncate">{{ missing }}</span>
      <span class="text-xs">{{ t('connections.import.notFound') }}</span>
    </div>
    <template v-if="variant === 'side'" #footer>
      <CommonButton
        variant="ghost"
        :class="LINK"
        data-testid="connections.import.file"
        @click="actions.importFile()"
      >
        <FileText class="size-[13px]" />{{ t('connections.import.file') }}
      </CommonButton>
    </template>
  </StartPanel>
</template>
