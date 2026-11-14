<script setup lang="ts">
import { ChevronDown } from '@lucide/vue';
import { toSuiteError, type CodePhpRuntime, type SettingKey } from '@suite/contracts';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import TextControl from './TextControl.vue';

// {applet.code}'s PHP (B9): the path field, and Found PHP, the PHPs on this computer (code.runtimes) to pick from.
// Lerd's wrapper is one of them: it runs code in its container, which reaches only the folders Lerd shares, so it says
// so once picked. A wrapper that can't run code (Sail's, another container's) is listed greyed, saying why. Empty finds
// PHP for you; a path you set runs only once main's "Run a program?" box allowed it.
const props = defineProps<{
  id: string;
  testid: string;
  modelValue: string;
  invalid?: boolean;
  /** The schema's descriptor and the key, which SettingRow hands every picker; a path is a plain string. */
  descriptor?: unknown;
  settingKey?: SettingKey;
}>();
const emit = defineEmits<{ update: [value: string] }>();
const { t } = useI18n();
const shell = useShell();

const runtimes = shallowRef<CodePhpRuntime[] | null>(null);
const failure = shallowRef<string | null>(null);

onMounted(async () => {
  try {
    runtimes.value = (await shell.core.code.runtimes({})).php;
  } catch (cause) {
    failure.value = toSuiteError(cause).message;
  }
});

const lerd = computed(
  () =>
    runtimes.value?.some((runtime) => runtime.binary === props.modelValue && runtime.wrapper === 'lerd') ??
    false,
);

const label = (runtime: CodePhpRuntime): string =>
  runtime.wrapper === 'lerd'
    ? t('settings.phpBinary.lerd')
    : runtime.wrapper !== null
      ? t('settings.phpBinary.container')
      : t('settings.phpBinary.version', { version: runtime.version });
</script>

<template>
  <div class="grid gap-1.5">
    <div class="flex items-center gap-2">
      <TextControl
        :id="id"
        :testid="testid"
        :model-value="modelValue"
        :invalid="invalid"
        :placeholder="t('settings.phpBinary.placeholder')"
        class="min-w-0 flex-1 font-mono"
        translate="no"
        @update="emit('update', $event)"
      />
      <CommonDropdownMenu>
        <CommonDropdownMenuTrigger as-child>
          <CommonButton variant="outline" size="sm" :data-testid="`${testid}.found`">
            {{ t('settings.phpBinary.found') }}
            <ChevronDown aria-hidden="true" />
          </CommonButton>
        </CommonDropdownMenuTrigger>
        <CommonDropdownMenuContent align="end" class="max-w-md">
          <CommonDropdownMenuItem v-if="failure" disabled :data-testid="`${testid}.found.failed`">
            {{ t('settings.phpBinary.failed', { message: failure }) }}
          </CommonDropdownMenuItem>
          <CommonDropdownMenuItem
            v-else-if="runtimes === null"
            disabled
            :data-testid="`${testid}.found.looking`"
          >
            {{ t('settings.phpBinary.looking') }}
          </CommonDropdownMenuItem>
          <CommonDropdownMenuItem
            v-else-if="runtimes.length === 0"
            disabled
            :data-testid="`${testid}.found.none`"
          >
            {{ t('settings.phpBinary.none') }}
          </CommonDropdownMenuItem>
          <CommonDropdownMenuItem
            v-for="(runtime, index) in runtimes ?? []"
            :key="runtime.binary"
            :disabled="!runtime.runsCode"
            class="flex-col items-start gap-0"
            :data-testid="`${testid}.found.${index}`"
            @select="emit('update', runtime.binary)"
          >
            <span>{{ label(runtime) }}</span>
            <span class="text-text-3 font-mono text-xs break-all" translate="no">{{ runtime.binary }}</span>
          </CommonDropdownMenuItem>
        </CommonDropdownMenuContent>
      </CommonDropdownMenu>
    </div>
    <p v-if="lerd" role="note" class="text-text-2 m-0 text-xs" :data-testid="`${testid}.lerd`">
      {{ t('settings.phpBinary.lerdNote') }}
    </p>
  </div>
</template>
