<script setup lang="ts">
import { toSuiteError, type MonitorServerDetail, type SuiteError } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonRadioGroup,
  CommonRadioGroupItem,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import { useShell } from '#app/shell/use-shell';

// Switch login… (monitor applet design §4.2, §5.3): read the server through another saved Server record of the same
// machine, say one that is in the `adm` group or is root, so more logs can be read. One machine is watched once, so
// the other record is offered here rather than watched on its own.
const props = defineProps<{ server: MonitorServerDetail }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const ctx = useShell();

const records = shallowRef<{ serverId: string; name: string; login: string }[]>([]);
const picked = shallowRef('');
const failure = shallowRef<SuiteError | null>(null);

watch(open, async (now) => {
  if (!now) return;
  failure.value = null;
  const [list, saved] = await Promise.all([ctx.core.monitor.servers.list({}), ctx.core.servers.list()]);
  const same = list.available.filter((s) => s.sameMachineAs === props.server.serverId);
  records.value = [
    {
      serverId: props.server.serverId,
      name: props.server.name,
      login: saved.find((s) => s.id === props.server.serverId)?.user ?? '',
    },
    ...same.map((s) => ({
      serverId: s.serverId,
      name: s.name,
      login: saved.find((r) => r.id === s.serverId)?.user ?? '',
    })),
  ];
  picked.value =
    records.value.find((r) => r.login === props.server.access.login)?.serverId ?? props.server.serverId;
});
const others = computed(() => records.value.length > 1);

async function apply(): Promise<void> {
  try {
    await ctx.core.monitor.servers.setLogin({ serverId: props.server.serverId, loginServerId: picked.value });
    open.value = false;
    emit('changed');
  } catch (error) {
    failure.value = toSuiteError(error);
  }
}
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent class="sm:max-w-md" data-testid="monitor.login.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('monitor.login.title', { server: server.name }) }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('monitor.login.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <p v-if="!others" class="text-text-2 m-0 text-sm" data-testid="monitor.login.none">
        {{ t('monitor.login.none', { server: server.name }) }}
      </p>
      <CommonRadioGroup
        v-else
        v-model="picked"
        class="flex flex-col gap-2"
        :aria-label="t('monitor.login.label')"
      >
        <label
          v-for="record in records"
          :key="record.serverId"
          class="flex cursor-pointer items-center gap-2.5 text-sm"
        >
          <CommonRadioGroupItem
            :value="record.serverId"
            :data-testid="`monitor.login.record.${record.serverId}`"
          />
          <span translate="no">{{ `${record.login}@${server.host}` }}</span>
          <span class="text-text-3 text-xs" translate="no">{{ record.name }}</span>
        </label>
      </CommonRadioGroup>
      <p v-if="failure" role="alert" class="text-danger m-0 text-sm">{{ errorText(failure, ctx.i18n) }}</p>
      <CommonDialogFooter>
        <CommonButton variant="secondary" data-testid="monitor.login.cancel" @click="open = false">{{
          t('monitor.login.cancel')
        }}</CommonButton>
        <CommonButton :disabled="!others" data-testid="monitor.login.confirm" @click="apply">{{
          t('monitor.login.confirm')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
