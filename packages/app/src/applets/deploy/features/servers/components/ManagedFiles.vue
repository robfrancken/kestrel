<script setup lang="ts">
import type { ManagedEnvironment, ManagedFileArea } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useChangesOff } from '../composables/changes-off';
import { belongsTo, fileRequest } from '../composables/view';
import { useChangesStore } from '../stores/changes';
import { useServerPageStore } from '../stores/page';
import DriftBadge from './DriftBadge.vue';

// The managed files of some areas (plan §3.2, DEPLOY-23): those of one linked environment, or (`environment` null)
// those whose header names none of this machine's. Each shows its drift. A hand edit offers Apply, whose change set
// shows the edit it replaces, or Keep live, which records the live text without changing it; an out-of-date, missing
// or foreign file offers Review changes. Nothing is ever overwritten without the diff. Row numbers are the file's
// place in the Server's list, so their test ids stay unique across sections.
const props = defineProps<{
  areas: readonly ManagedFileArea[];
  environment: (ManagedEnvironment & { projectName: string }) | null;
}>();
const { t } = useI18n();
const page = useServerPageStore();
const changes = useChangesStore();
const changesOff = useChangesOff();

const files = computed(() => {
  const linked = page.state?.environments ?? [];
  return (page.state?.files ?? [])
    .map((file, n) => ({ file, n }))
    .filter(
      ({ file }) =>
        props.areas.includes(file.area) &&
        (props.environment
          ? belongsTo(file, props.environment)
          : !linked.some((env) => belongsTo(file, env))),
    )
    .map(({ file, n }) => ({
      file,
      n,
      request: file.drift === 'none' ? null : fileRequest(file, props.environment),
    }));
});
</script>

<template>
  <ul v-if="files.length > 0" class="grid gap-1" :aria-label="t('deploy.server.files')">
    <li
      v-for="{ file, n, request } in files"
      :key="file.path"
      class="bg-surface-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md px-3 py-2 text-xs"
      :data-testid="`deploy.server.drift.${n}`"
    >
      <span class="grid min-w-0 flex-1 gap-0.5">
        <span class="flex min-w-0 flex-wrap items-center gap-2">
          <code class="text-text min-w-0 font-mono break-all">{{ file.path }}</code>
          <DriftBadge :drift="file.drift" />
        </span>
        <span v-if="file.drift !== 'none'" class="text-text-2">{{
          t(`deploy.server.driftHint.${file.drift}`)
        }}</span>
        <span v-if="environment === null && file.projectLabel" class="text-text-3">{{
          t('deploy.server.writtenFor', {
            project: file.projectLabel,
            environment: file.environmentKey ?? '',
          })
        }}</span>
      </span>
      <span v-if="request || file.drift === 'handEdited'" class="flex shrink-0 gap-1.5">
        <CommonButton
          v-if="request"
          size="sm"
          variant="outline"
          :disabled-reason="changesOff"
          :data-testid="`deploy.server.drift.${n}.apply`"
          @click="changes.reviewHere(request)"
          >{{
            t(file.drift === 'handEdited' ? 'deploy.server.overwrite' : 'deploy.server.review')
          }}</CommonButton
        >
        <CommonButton
          v-if="file.drift === 'handEdited'"
          size="sm"
          variant="outline"
          :disabled-reason="changesOff"
          :data-testid="`deploy.server.drift.${n}.keepLive`"
          @click="changes.reviewHere({ area: 'keepLive', path: file.path })"
          >{{ t('deploy.server.keepLive') }}</CommonButton
        >
      </span>
    </li>
  </ul>
</template>
