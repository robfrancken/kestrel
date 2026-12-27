<script setup lang="ts">
import { PRE_CONNECT_LIMITS, type PreConnectCommand } from '@suite/contracts';
import {
  CommonButton,
  CommonInput,
  CommonLabel,
  CommonRadioGroup,
  CommonRadioGroupItem,
  CommonSwitch,
} from '@suite/ui-kit';
import { Plus, X } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  takesPassword,
  useConnectionDraftStore,
} from '#app/applets/database/features/connections/stores/draft';
import { useShell } from '#app/shell/use-shell';
import ArgumentList from './ArgumentList.vue';

// "Run a command before connecting" (database 1.x §7.1, CONN-12): a local program run without a shell before SSH,
// whose output can be the password or the user and password. Variables with secret-looking names are refused: they
// aren't stored encrypted. The core checks all of it again when saving, and asks before a new command first runs.
const props = defineProps<{ errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const ctx = useShell();
const { t } = useI18n();

const base = 'connections.form.preConnect';
const command = computed(() => store.draft?.preConnect ?? null);
const outputs = computed<PreConnectCommand['output'][]>(() =>
  takesPassword(store.driver) ? ['password', 'credentials', 'none'] : ['none'],
);

function set<K extends keyof PreConnectCommand>(key: K, value: PreConnectCommand[K]): void {
  if (command.value) command.value[key] = value;
}

async function chooseCommand(): Promise<void> {
  const picked = (await ctx.platform.openFile({ title: t('connections.preConnect.chooseCommand') }))?.[0];
  if (picked) set('command', picked);
}

async function chooseFolder(): Promise<void> {
  const picked = await ctx.platform.openDirectory({ title: t('connections.preConnect.chooseFolder') });
  if (picked) set('cwd', picked);
}

const error = (key: string): string | undefined => props.errors[key];
// UI clarity: why Add variable is disabled, or null when it isn't.
const addVariableBlocked = computed(() =>
  store.envRows.length >= PRE_CONNECT_LIMITS.env
    ? t('connections.preConnect.maxVariables', { max: PRE_CONNECT_LIMITS.env })
    : null,
);
</script>

<template>
  <div class="grid gap-3">
    <div class="flex items-center gap-2">
      <CommonSwitch
        id="connections-preconnect-enabled"
        :model-value="command !== null"
        :data-testid="`${base}.enabled`"
        @update:model-value="(on: boolean) => store.setPreConnect(on)"
      />
      <CommonLabel for="connections-preconnect-enabled">{{
        t('connections.preConnect.enabled')
      }}</CommonLabel>
    </div>
    <div v-if="command" class="grid gap-3 border-l pl-4">
      <div class="grid gap-1">
        <CommonLabel for="connections-preconnect-command">{{
          t('connections.preConnect.command')
        }}</CommonLabel>
        <div class="flex gap-1.5">
          <CommonInput
            id="connections-preconnect-command"
            size="form"
            class="flex-1 font-mono"
            :model-value="command.command"
            :maxlength="PRE_CONNECT_LIMITS.command"
            :placeholder="t('connections.preConnect.commandPlaceholder')"
            :aria-invalid="error('preConnect.command') !== undefined || undefined"
            :data-testid="`${base}.command`"
            @update:model-value="(v) => set('command', String(v))"
          />
          <CommonButton
            type="button"
            variant="outline"
            :title="t('connections.preConnect.chooseCommand')"
            :data-testid="`${base}.choose`"
            @click="chooseCommand"
            >{{ t('connections.preConnect.choose') }}</CommonButton
          >
        </div>
        <p
          v-if="error('preConnect.command')"
          class="text-destructive text-xs"
          data-testid="connections.form.error.preConnect.command"
        >
          {{ t(error('preConnect.command') ?? '') }}
        </p>
      </div>
      <div class="grid gap-1">
        <span class="text-sm font-medium">{{ t('connections.preConnect.arguments') }}</span>
        <ArgumentList />
        <p class="text-muted-foreground text-xs">{{ t('connections.preConnect.argumentsHelp') }}</p>
      </div>
      <div class="grid gap-1.5">
        <span id="connections-preconnect-output" class="text-sm font-medium">{{
          t('connections.preConnect.output')
        }}</span>
        <CommonRadioGroup
          :model-value="command.output"
          aria-labelledby="connections-preconnect-output"
          class="grid gap-1.5"
          @update:model-value="(v) => set('output', v as PreConnectCommand['output'])"
        >
          <div v-for="mode in outputs" :key="mode" class="flex items-center gap-2">
            <CommonRadioGroupItem
              :id="`connections-preconnect-output-${mode}`"
              :value="mode"
              :data-testid="`${base}.output.${mode}`"
            />
            <CommonLabel :for="`connections-preconnect-output-${mode}`">{{
              t(`connections.preConnect.outputs.${mode}`)
            }}</CommonLabel>
          </div>
        </CommonRadioGroup>
      </div>
      <div class="grid grid-cols-[auto_1fr] items-start gap-3">
        <div class="grid gap-1">
          <CommonLabel for="connections-preconnect-timeout">{{
            t('connections.preConnect.timeout')
          }}</CommonLabel>
          <div class="flex items-center gap-1.5">
            <CommonInput
              id="connections-preconnect-timeout"
              size="form"
              type="number"
              class="w-20"
              :min="PRE_CONNECT_LIMITS.timeoutMin"
              :max="PRE_CONNECT_LIMITS.timeoutMax"
              :model-value="Number.isNaN(command.timeoutSeconds) ? '' : String(command.timeoutSeconds)"
              :aria-invalid="error('preConnect.timeoutSeconds') !== undefined || undefined"
              :data-testid="`${base}.timeout`"
              @update:model-value="
                (v) => set('timeoutSeconds', String(v).trim() === '' ? Number.NaN : Number(v))
              "
            />
            <span class="text-muted-foreground text-sm">{{ t('connections.preConnect.seconds') }}</span>
          </div>
        </div>
        <div class="grid gap-1">
          <CommonLabel for="connections-preconnect-cwd">{{ t('connections.preConnect.folder') }}</CommonLabel>
          <div class="flex gap-1.5">
            <CommonInput
              id="connections-preconnect-cwd"
              size="form"
              class="flex-1"
              :model-value="command.cwd ?? ''"
              :maxlength="PRE_CONNECT_LIMITS.cwd"
              :placeholder="t('connections.preConnect.folderPlaceholder')"
              :aria-invalid="error('preConnect.cwd') !== undefined || undefined"
              :data-testid="`${base}.cwd`"
              @update:model-value="(v) => set('cwd', String(v) === '' ? null : String(v))"
            />
            <CommonButton
              type="button"
              variant="outline"
              :title="t('connections.preConnect.chooseFolder')"
              :data-testid="`${base}.cwd.choose`"
              @click="chooseFolder"
              >{{ t('connections.preConnect.choose') }}</CommonButton
            >
          </div>
        </div>
        <p
          v-if="error('preConnect.timeoutSeconds')"
          class="text-destructive col-span-2 text-xs"
          data-testid="connections.form.error.preConnect.timeoutSeconds"
        >
          {{ t(error('preConnect.timeoutSeconds') ?? '') }}
        </p>
        <p
          v-if="error('preConnect.cwd')"
          class="text-destructive col-span-2 text-xs"
          data-testid="connections.form.error.preConnect.cwd"
        >
          {{ t(error('preConnect.cwd') ?? '') }}
        </p>
      </div>
      <div class="grid gap-1.5">
        <span class="text-sm font-medium">{{ t('connections.preConnect.environment') }}</span>
        <div v-for="(row, index) in store.envRows" :key="index" class="grid gap-1">
          <div class="flex gap-1.5">
            <CommonInput
              size="form"
              class="flex-1 font-mono"
              :model-value="row.name"
              :aria-label="t('connections.preConnect.variableName', { n: index + 1 })"
              :aria-invalid="error(`preConnect.env.${index}`) !== undefined || undefined"
              :data-testid="`${base}.env.${index}.name`"
              @update:model-value="(v) => store.setEnv(index, { name: String(v) })"
            />
            <CommonInput
              size="form"
              class="flex-1 font-mono"
              :model-value="row.value"
              :maxlength="PRE_CONNECT_LIMITS.envValue"
              :aria-label="t('connections.preConnect.variableValue', { n: index + 1 })"
              :data-testid="`${base}.env.${index}.value`"
              @update:model-value="(v) => store.setEnv(index, { value: String(v) })"
            />
            <CommonButton
              type="button"
              variant="ghost"
              size="icon-sm"
              :aria-label="t('connections.preConnect.removeVariable', { n: index + 1 })"
              :title="t('connections.preConnect.removeVariable', { n: index + 1 })"
              :data-testid="`${base}.env.${index}.remove`"
              @click="store.removeEnv(index)"
            >
              <X class="size-3.5" />
            </CommonButton>
          </div>
          <p
            v-if="error(`preConnect.env.${index}`)"
            class="text-destructive text-xs"
            :data-testid="`connections.form.error.preConnect.env.${index}`"
          >
            {{ t(error(`preConnect.env.${index}`) ?? '') }}
          </p>
        </div>
        <div class="flex items-center gap-2">
          <CommonButton
            type="button"
            variant="outline"
            :disabled-reason="addVariableBlocked"
            :data-testid="`${base}.env.add`"
            @click="store.addEnv()"
          >
            <Plus class="size-3.5" />{{ t('connections.preConnect.addVariable') }}
          </CommonButton>
          <p
            v-if="addVariableBlocked"
            class="text-muted-foreground text-xs"
            :data-testid="`${base}.env.add.reason`"
          >
            {{ addVariableBlocked }}
          </p>
        </div>
      </div>
    </div>
  </div>
</template>
