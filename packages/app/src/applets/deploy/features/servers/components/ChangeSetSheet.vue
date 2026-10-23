<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useNow } from '#app/shell/components/home/age';
import { areaAction, facts } from '../composables/view';
import { useChangesStore } from '../stores/changes';
import { useServerPageStore } from '../stores/page';
import OperationList from './OperationList.vue';
import UnifiedDiff from './UnifiedDiff.vue';

// Review changes (deploy Phase 2 plan §3.1, design §4.3 "Phase 2 server page"): the change set exactly as it will run,
// its warnings, the hosts the Server will reach, and the rung it walks. Apply approves this change set (its hash); a
// change set past 15 minutes, or one the core no longer holds, swaps Apply for Review again. Closing it discards it.
// Keep live also shows the hand edit it keeps, from the text the Server's last job wrote (stores/changes.ts).
const { t } = useI18n();
const changes = useChangesStore();
const page = useServerPageStore();
const now = useNow();

const changeSet = computed(() => changes.changeSet);
const expired = computed(
  () => changeSet.value !== null && now.value.getTime() >= Date.parse(changeSet.value.expiresAt),
);
const blocked = computed(() => changeSet.value?.rung.rung === 'block');

const request = computed(() => {
  const shown = changeSet.value;
  if (!shown) return '';
  const { request: asked } = shown;
  const parts = [areaAction(t, asked.area, 'action' in asked ? asked.action : 'apply')];
  if ('environmentKey' in asked) {
    const linked = page.state?.environments.find(
      (e) => e.projectId === asked.projectId && e.environmentKey === asked.environmentKey,
    );
    if (linked) parts.push(linked.projectName);
    parts.push(asked.environmentKey);
  }
  if (asked.area === 'php') parts.push(asked.version);
  if (asked.area === 'service') parts.push(asked.service);
  if (asked.area === 'keepLive') parts.push(asked.path);
  return facts(...parts);
});

const rung = computed(() => {
  const info = changeSet.value?.rung;
  if (!info) return '';
  const source =
    info.source === 'team' && info.team
      ? t('deploy.changes.rungSource.teamOf', {
          project: info.team.projectName,
          environment: info.team.environmentKey,
        })
      : t(`deploy.changes.rungSource.${info.source}`);
  return info.rung === 'block'
    ? t('deploy.changes.blocked', { source })
    : t('deploy.changes.rung', { rung: t(`deploy.changes.rungName.${info.rung}`), source });
});

const keptPath = computed(() =>
  changeSet.value?.request.area === 'keepLive' ? changeSet.value.request.path : '',
);

const onOpen = (open: boolean): void => {
  if (!open) changes.discard();
};
</script>

<template>
  <CommonDialog :open="changeSet !== null" @update:open="onOpen">
    <CommonDialogContent class="flex max-h-[85vh] flex-col sm:max-w-3xl" data-testid="deploy.changes">
      <template v-if="changeSet">
        <CommonDialogHeader>
          <CommonDialogTitle data-testid="deploy.changes.title">{{
            t('deploy.changes.title', { server: changeSet.serverName })
          }}</CommonDialogTitle>
          <CommonDialogDescription data-testid="deploy.changes.request">{{
            request
          }}</CommonDialogDescription>
        </CommonDialogHeader>
        <div class="grid min-h-0 flex-1 content-start gap-3 overflow-auto">
          <ul
            v-if="changeSet.warnings.length > 0"
            class="bg-warning-soft grid gap-1 rounded-[var(--suite-radius-card)] px-3 py-2 text-xs"
            :aria-label="t('deploy.changes.warnings')"
            data-testid="deploy.changes.warnings"
          >
            <li
              v-for="warning in changeSet.warnings"
              :key="warning"
              class="text-text flex items-start gap-2"
              :data-testid="`deploy.changes.warning.${warning}`"
            >
              <TriangleAlert class="text-warning mt-px size-3.5 shrink-0" aria-hidden="true" />
              {{ t(`deploy.changes.warning.${warning}`) }}
            </li>
          </ul>
          <section v-if="changes.handEdit" class="grid gap-1.5" data-testid="deploy.changes.handEdit">
            <h3 class="text-text text-xs font-medium">{{ t('deploy.changes.handEdit.title') }}</h3>
            <p class="text-text-2 text-xs">{{ t('deploy.changes.handEdit.note') }}</p>
            <p v-if="changes.handEdit.state === 'loading'" class="text-text-3 text-xs" role="status">
              {{ t('deploy.changes.handEdit.loading') }}
            </p>
            <p
              v-else-if="changes.handEdit.state === 'unknown'"
              class="text-text-2 text-xs"
              data-testid="deploy.changes.handEdit.unknown"
            >
              {{ t('deploy.changes.handEdit.unknown') }}
            </p>
            <UnifiedDiff
              v-else
              data-testid="deploy.changes.handEdit.diff"
              :diff="changes.handEdit.diff"
              :label="t('deploy.changes.handEdit.label', { path: keptPath })"
            />
          </section>
          <p v-if="changeSet.operations.length === 0" class="text-text-2 text-sm">
            {{ t('deploy.changes.nothing') }}
          </p>
          <OperationList :operations="changeSet.operations" prefix="deploy.changes.operation" />
          <p
            v-if="changeSet.serverReaches.length > 0"
            class="text-text-2 text-xs"
            data-testid="deploy.changes.reaches"
          >
            {{ t('deploy.changes.reaches', { hosts: changeSet.serverReaches.join(' · ') }) }}
          </p>
        </div>
        <p
          v-if="changes.stale || expired"
          class="bg-warning-soft text-text rounded-[var(--suite-radius-card)] px-3 py-2 text-xs font-medium"
          role="alert"
          data-testid="deploy.changes.stale"
        >
          {{ t(expired ? 'deploy.changes.expired' : 'deploy.changes.changed') }}
        </p>
        <CommonDialogFooter class="items-center gap-2 sm:justify-start">
          <span class="text-text-2 mr-auto text-xs" data-testid="deploy.changes.rung">{{ rung }}</span>
          <CommonButton variant="outline" data-testid="deploy.changes.discard" @click="changes.discard()">{{
            t('deploy.changes.discard')
          }}</CommonButton>
          <CommonButton
            v-if="changes.stale || expired"
            :disabled="changes.busy"
            data-testid="deploy.changes.again"
            @click="changes.again()"
            >{{ t('deploy.changes.again') }}</CommonButton
          >
          <CommonButton
            v-else
            :disabled="blocked || changes.busy"
            data-testid="deploy.changes.apply"
            @click="changes.apply()"
            >{{ t('deploy.changes.apply') }}</CommonButton
          >
        </CommonDialogFooter>
      </template>
    </CommonDialogContent>
  </CommonDialog>
</template>
