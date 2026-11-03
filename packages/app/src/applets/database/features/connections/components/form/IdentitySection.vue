<script setup lang="ts">
import type { EnvironmentTag, SafeModeLevel } from '@suite/contracts';
import {
  CommonButton,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { Ban } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';

// Name, group, color, environment and safe-mode level (WP 1.11 scope item 2). Safe mode defaults to the
// environment's level; changing it beyond that is WP 2.6's.
const props = defineProps<{ errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const connections = useConnectionsStore();
const { t } = useI18n();

const ENVIRONMENTS: EnvironmentTag[] = ['local', 'development', 'testing', 'staging', 'production'];
const LEVELS: SafeModeLevel[] = ['off', 'confirmDestructive', 'confirmWrites', 'confirmAll', 'readOnly'];
const COLORS = ['#dc2626', '#d97706', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777', '#6b7280'];

// The select's '' is "no group".
const groupId = computed({
  get: () => store.draft?.groupId ?? '',
  set: (value: string) => {
    if (store.draft) store.draft.groupId = value === '' ? null : value;
  },
});
const groups = computed(() => [...connections.groups].sort((a, b) => a.name.localeCompare(b.name)));
</script>

<template>
  <div v-if="store.draft" class="grid grid-cols-2 gap-3">
    <div class="col-span-2 grid gap-1">
      <CommonLabel for="connections-form-name"
        >{{ t('connections.form.name')
        }}<span aria-hidden="true"> {{ t('connections.form.requiredMark') }}</span></CommonLabel
      >
      <CommonInput
        id="connections-form-name"
        v-model="store.draft.name"
        :aria-invalid="props.errors['name'] !== undefined || undefined"
        data-testid="connections.form.name"
      />
      <p
        v-if="props.errors['name']"
        class="text-destructive text-xs"
        data-testid="connections.form.error.name"
      >
        {{ t(props.errors['name'] ?? '') }}
      </p>
    </div>
    <div class="grid gap-1">
      <CommonLabel for="connections-form-group">{{ t('connections.form.group') }}</CommonLabel>
      <CommonNativeSelect
        id="connections-form-group"
        v-model="groupId"
        class="w-full"
        data-testid="connections.form.group"
      >
        <CommonNativeSelectOption value="">{{ t('connections.form.noGroup') }}</CommonNativeSelectOption>
        <CommonNativeSelectOption v-for="group in groups" :key="group.id" :value="group.id">{{
          group.name
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <div class="grid gap-1">
      <CommonLabel for="connections-form-environment">{{ t('connections.form.environment') }}</CommonLabel>
      <CommonNativeSelect
        id="connections-form-environment"
        v-model="store.draft.environment"
        class="w-full"
        data-testid="connections.form.environment"
      >
        <CommonNativeSelectOption v-for="env in ENVIRONMENTS" :key="env" :value="env">{{
          t(`shell.environment.${env}`)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
      <p class="text-text-2 text-xs" data-testid="connections.form.environmentHint">
        {{ t('connections.form.environmentHint') }}
      </p>
    </div>
    <div class="grid gap-1">
      <CommonLabel for="connections-form-safe-mode">{{ t('connections.form.safeMode') }}</CommonLabel>
      <CommonNativeSelect
        id="connections-form-safe-mode"
        v-model="store.draft.safeMode"
        class="w-full"
        data-testid="connections.form.safeMode"
      >
        <CommonNativeSelectOption value="default">{{
          t('connections.form.safeModeDefault')
        }}</CommonNativeSelectOption>
        <CommonNativeSelectOption v-for="level in LEVELS" :key="level" :value="level">{{
          t(`connections.safeMode.${level}`)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <div class="grid gap-1">
      <span id="connections-form-color" class="text-sm font-medium">{{ t('connections.form.color') }}</span>
      <div
        role="radiogroup"
        aria-labelledby="connections-form-color"
        class="flex flex-wrap items-center gap-1.5"
      >
        <CommonButton
          type="button"
          variant="outline"
          size="icon-xs"
          role="radio"
          :aria-checked="store.draft.color === null"
          :aria-label="t('connections.form.colorNone')"
          :title="t('connections.form.colorNone')"
          class="focus-visible:ring-ring flex size-5 items-center justify-center rounded-full border outline-none focus-visible:ring-2 aria-checked:ring-2 aria-checked:ring-offset-1"
          data-testid="connections.form.color.none"
          @click="store.draft.color = null"
        >
          <Ban class="text-muted-foreground size-3" />
        </CommonButton>
        <CommonButton
          v-for="color in COLORS"
          :key="color"
          type="button"
          variant="ghost"
          size="icon-xs"
          role="radio"
          :aria-checked="store.draft.color === color"
          :aria-label="color"
          class="focus-visible:ring-ring size-5 rounded-full outline-none focus-visible:ring-2 aria-checked:ring-2 aria-checked:ring-offset-1"
          :style="{ background: color }"
          :data-testid="`connections.form.color.${color}`"
          @click="store.draft.color = color"
        />
      </div>
    </div>
  </div>
</template>
