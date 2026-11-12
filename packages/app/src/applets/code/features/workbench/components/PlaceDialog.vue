<script setup lang="ts">
import type { CodeEnvironmentInfo, Project } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonRadioGroup,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { useShell } from '#app/shell/use-shell';
import { environmentPlace, environmentPolicy, folderName } from '../composables/target';
import { useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';
import PlaceCard from './PlaceCard.vue';

// Where a scratchpad runs (UI design pass, UI-5 board "ComTarget"; run-code design §6 "Toolbar"): radio cards for plain
// PHP, each environment of the Project (how it runs there, whether changes to data ask first, and what keeps it from
// running), a folder on this computer, and the local site a tinker hand-off chose. Nothing changes until Choose; the
// folder card then asks for the folder. "Set up where … runs" opens Configure target… for the current environment.
const open = defineModel<boolean>('open', { required: true });
const props = defineProps<{
  tab: WorkbenchTab;
  target: TargetChoice;
  project: Project | null;
  environments: readonly CodeEnvironmentInfo[];
}>();
const { t } = useI18n();
const shell = useShell();
const tabs = useWorkbenchTabsStore();

const ENVIRONMENT = 'environment:';
const keyOf = (target: TargetChoice): string =>
  target.kind === 'environment' ? `${ENVIRONMENT}${target.environmentKey}` : target.kind;

const selected = shallowRef('none');
/** The Project's environments whose policy asks before a run changes data. */
const asksFirst = shallowRef<ReadonlySet<string>>(new Set());
watch(
  open,
  async (now) => {
    if (!now) return;
    selected.value = keyOf(props.target);
    const project = props.project;
    asksFirst.value = new Set();
    if (!project) return;
    const policies = await Promise.all(
      project.environments.map(async (env) => {
        const policy = await environmentPolicy({
          kind: 'environment',
          projectId: project.id,
          environmentKey: env.key,
        });
        return [env.key, policy.protected] as const;
      }),
    );
    asksFirst.value = new Set(policies.filter(([, asks]) => asks).map(([key]) => key));
  },
  { immediate: true },
);

function environmentHelp(key: string): string {
  const info = props.environments.find((e) => e.environmentKey === key);
  const place = environmentPlace(info, t('code.target.noServer'));
  return [
    t(`code.target.dialog.environment.${place.kind}`, place.params),
    asksFirst.value.has(key) ? t('code.target.dialog.askFirst') : null,
    info?.problem ? t(`code.target.problem.${info.problem}`) : null,
  ]
    .filter((sentence) => sentence !== null)
    .join(' ');
}

const folder = computed(() => (props.target.kind === 'folder' ? props.target.path : null));
const current = computed(() => (props.target.kind === 'environment' ? props.target.environmentKey : null));
const currentName = computed(
  () => props.project?.environments.find((env) => env.key === current.value)?.name ?? current.value ?? '',
);

function run(commandId: string): void {
  void shell.commands.execute(commandId, { tabId: props.tab.id }).catch(() => undefined);
}

function apply(): void {
  const choice = selected.value;
  open.value = false;
  if (choice === 'folder') return run('code.pickFolder');
  if (choice === keyOf(props.target)) return;
  if (choice === 'none') tabs.update(props.tab.id, { target: { kind: 'none' } });
  else if (choice.startsWith(ENVIRONMENT) && props.project)
    tabs.update(props.tab.id, {
      target: {
        kind: 'environment',
        projectId: props.project.id,
        environmentKey: choice.slice(ENVIRONMENT.length),
      },
    });
}

function configure(): void {
  open.value = false;
  run('code.configureTarget');
}
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent class="gap-5 sm:max-w-[520px]" data-testid="code.target.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('code.target.dialog.title', { name: tab.title }) }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('code.target.dialog.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <CommonRadioGroup
        :model-value="selected"
        :aria-label="t('code.target.dialog.label')"
        class="grid gap-2"
        data-testid="code.target.choices"
        @update:model-value="(value) => (selected = String(value))"
      >
        <PlaceCard value="none" :selected="selected === 'none'" test-id="code.target.none">
          <template #title>{{ t('code.target.dialog.none.title') }}</template>
          {{ t('code.target.dialog.none.help') }}
        </PlaceCard>
        <PlaceCard
          v-if="target.kind === 'site'"
          value="site"
          :selected="selected === 'site'"
          test-id="code.target.siteCard"
        >
          <template #title>{{ t('code.target.dialog.site.title', { name: tab.title }) }}</template>
          {{ t('code.target.dialog.site.help') }}
        </PlaceCard>
        <template v-if="project">
          <PlaceCard
            v-for="env in project.environments"
            :key="env.key"
            :value="`${ENVIRONMENT}${env.key}`"
            :selected="selected === `${ENVIRONMENT}${env.key}`"
            :test-id="`code.target.environment.${env.key}`"
          >
            <template #title>
              <span class="truncate">{{ project.name }}</span>
              <EnvironmentBadge :environment="env.tag" :label="env.name" />
            </template>
            {{ environmentHelp(env.key) }}
          </PlaceCard>
        </template>
        <PlaceCard value="folder" :selected="selected === 'folder'" test-id="code.target.folder">
          <template #title>
            <span class="truncate">{{
              folder ? folderName(folder) : t('code.target.dialog.folder.title')
            }}</span>
          </template>
          <span v-if="folder" class="break-all">{{ folder }}</span>
          <template v-else>{{ t('code.target.dialog.folder.help') }}</template>
        </PlaceCard>
      </CommonRadioGroup>
      <CommonDialogFooter class="items-center">
        <CommonButton
          v-if="current"
          variant="ghost"
          class="text-text-2 sm:mr-auto"
          data-testid="code.target.configure"
          @click="configure"
        >
          {{ t('code.target.dialog.configure', { environment: currentName }) }}
        </CommonButton>
        <CommonButton variant="secondary" data-testid="code.target.cancel" @click="open = false">{{
          t('code.target.dialog.cancel')
        }}</CommonButton>
        <CommonButton data-testid="code.target.apply" @click="apply">{{
          t('code.target.dialog.apply')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
