<script setup lang="ts">
import type { AiProvider } from '@suite/contracts';
import {
  CommonAlertDialog,
  CommonAlertDialogCancel,
  CommonAlertDialogContent,
  CommonAlertDialogDescription,
  CommonAlertDialogFooter,
  CommonAlertDialogHeader,
  CommonAlertDialogTitle,
  CommonButton,
  CommonIconTile,
  CommonRadioGroup,
  CommonRadioGroupItem,
} from '@suite/ui-kit';
import { Pencil, Plus, Trash2 } from '@lucide/vue';
import { shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';
import { blockersOf, PRESETS, whereSent, type PresetId } from '../composables/providers';

// Settings → AI's providers (WP 5.16 plan §3.8 item 2): each row says where it sends (a local one names its host and
// port, Q4), its model, Key saved or No key (never the key), what blocks it before anything is sent, and a Default
// radio. Add offers the presets; Remove asks first, since the key goes with the provider. Names show as text only.
defineProps<{ providers: AiProvider[]; defaultProviderId: string | null }>();
const emit = defineEmits<{
  add: [preset: PresetId];
  edit: [provider: AiProvider];
  remove: [provider: AiProvider];
  setDefault: [id: string];
}>();
const { t } = useI18n();

const removing = shallowRef<AiProvider | null>(null);

function confirmRemove(): void {
  if (removing.value) emit('remove', removing.value);
  removing.value = null;
}
</script>

<template>
  <section class="flex flex-col gap-3" data-testid="ai-settings.providers">
    <h4 class="text-text text-sm font-medium">{{ t('ai-settings.providers.heading') }}</h4>
    <p v-if="providers.length === 0" class="text-text-2 text-sm" data-testid="ai-settings.providers.empty">
      {{ t('ai-settings.providers.empty') }}
    </p>
    <template v-else>
      <p
        v-if="defaultProviderId === null"
        class="text-text-2 text-sm"
        data-testid="ai-settings.providers.noDefault"
      >
        {{ t('ai-settings.providers.noDefault') }}
      </p>
      <CommonRadioGroup
        :model-value="defaultProviderId ?? undefined"
        class="divide-line-faint bg-background dark:bg-card gap-0 divide-y rounded-[14px] shadow-[0_0_0_1px_var(--border)]"
        @update:model-value="(id) => typeof id === 'string' && emit('setDefault', id)"
      >
        <div
          v-for="provider in providers"
          :key="provider.id"
          class="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm"
          :data-testid="`ai-settings.provider.${provider.id}`"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="truncate font-medium" translate="no">{{ visibleControls(provider.name) }}</span>
            <span class="text-text-2 text-xs" :data-testid="`ai-settings.provider.${provider.id}.where`">{{
              t('ai-settings.providers.where', { host: visibleControls(whereSent(provider)) })
            }}</span>
            <span
              v-if="provider.model !== ''"
              class="text-text-2 truncate text-xs"
              :data-testid="`ai-settings.provider.${provider.id}.model`"
              >{{ t('ai-settings.providers.model', { model: visibleControls(provider.model) }) }}</span
            >
            <span
              v-for="blocker in blockersOf(provider)"
              :key="blocker"
              class="text-warning text-xs"
              role="note"
              :data-testid="`ai-settings.provider.${provider.id}.blocker.${blocker}`"
              >{{ t(`ai-settings.providers.blocker.${blocker}`) }}</span
            >
          </div>
          <span class="text-text-2 text-xs" :data-testid="`ai-settings.provider.${provider.id}.key`">{{
            provider.hasKey ? t('ai-settings.providers.keySaved') : t('ai-settings.providers.noKey')
          }}</span>
          <label class="flex items-center gap-2">
            <CommonRadioGroupItem
              :value="provider.id"
              :aria-label="t('ai-settings.providers.defaultLabel', { name: visibleControls(provider.name) })"
              :data-testid="`ai-settings.provider.${provider.id}.default`"
            />
            <span aria-hidden="true">{{ t('ai-settings.providers.default') }}</span>
          </label>
          <CommonButton
            size="sm"
            variant="ghost"
            :aria-label="t('ai-settings.providers.editLabel', { name: visibleControls(provider.name) })"
            :data-testid="`ai-settings.provider.${provider.id}.edit`"
            @click="emit('edit', provider)"
          >
            <Pencil />{{ t('ai-settings.providers.edit') }}
          </CommonButton>
          <CommonButton
            size="sm"
            variant="ghost"
            :aria-label="t('ai-settings.providers.removeLabel', { name: visibleControls(provider.name) })"
            :data-testid="`ai-settings.provider.${provider.id}.remove`"
            @click="removing = provider"
          >
            <Trash2 />{{ t('ai-settings.providers.remove') }}
          </CommonButton>
        </div>
      </CommonRadioGroup>
    </template>
    <div class="flex flex-col gap-2">
      <h5 class="text-text-2 text-xs font-medium">{{ t('ai-settings.providers.add') }}</h5>
      <div class="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <CommonButton
          v-for="preset in PRESETS"
          :key="preset.id"
          variant="outline"
          class="h-auto justify-start gap-2.5 px-3 py-2.5"
          :data-testid="`ai-settings.add.${preset.id}`"
          @click="emit('add', preset.id)"
        >
          <CommonIconTile :size="30"
            ><span class="text-xs font-semibold" aria-hidden="true">{{
              t(`ai-settings.preset.${preset.id}.name`).charAt(0)
            }}</span></CommonIconTile
          >
          <span class="min-w-0 truncate">{{ t(`ai-settings.preset.${preset.id}.name`) }}</span>
          <Plus class="text-text-3 ml-auto" aria-hidden="true" />
        </CommonButton>
      </div>
    </div>

    <CommonAlertDialog :open="removing !== null" @update:open="(open: boolean) => !open && (removing = null)">
      <CommonAlertDialogContent v-if="removing" data-testid="ai-settings.remove.dialog">
        <CommonAlertDialogHeader>
          <CommonAlertDialogTitle>{{
            t('ai-settings.remove.title', { name: visibleControls(removing.name) })
          }}</CommonAlertDialogTitle>
          <CommonAlertDialogDescription>{{
            t('ai-settings.remove.description')
          }}</CommonAlertDialogDescription>
        </CommonAlertDialogHeader>
        <CommonAlertDialogFooter>
          <CommonAlertDialogCancel data-testid="ai-settings.remove.cancel">{{
            t('ai-settings.remove.cancel')
          }}</CommonAlertDialogCancel>
          <CommonButton
            variant="destructive"
            data-testid="ai-settings.remove.confirm"
            @click="confirmRemove()"
            >{{ t('ai-settings.remove.confirm') }}</CommonButton
          >
        </CommonAlertDialogFooter>
      </CommonAlertDialogContent>
    </CommonAlertDialog>
  </section>
</template>
