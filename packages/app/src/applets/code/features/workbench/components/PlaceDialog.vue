<script setup lang="ts">
import type { CodeEnvironmentInfo, Project } from '@suite/contracts';
import { Cpu, Folder, FolderOpen, Globe, Layers, Server, SquareTerminal } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonIconTile,
  CommonRadioCardGroup,
  CommonRadioGroupItem,
} from '@suite/ui-kit';
import { computed, shallowRef, watch, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { useShell } from '#app/shell/use-shell';
import { environmentPlace, environmentPolicy, folderName } from '../composables/target';
import { useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';

// Where a scratchpad runs (UI design pass v2, board "ComTarget"; run-code design §6 "Toolbar"): pick cards, two by two,
// each with a tile for how it runs, for plain PHP, each environment of the Project (how it runs there, an "Asks before
// changes" badge where changes to data ask first, and what keeps it from running), a folder on this computer, and the
// local site a tinker hand-off chose; the chosen card is tinted in the code accent. Nothing changes until Choose; the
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
    info?.problem ? t(`code.target.problem.${info.problem}`) : null,
  ]
    .filter((sentence) => sentence !== null)
    .join(' ');
}
/** An environment's tile: how it runs there. */
const PLACE_ICON: Record<string, Component> = { local: Folder, docker: Layers, server: Server, sites: Globe };
function environmentIcon(key: string): Component {
  const info = props.environments.find((e) => e.environmentKey === key);
  return PLACE_ICON[environmentPlace(info, '').kind] ?? Folder;
}
// A pick card: the tile, the words, the radio on the right; the chosen one tinted in the code accent.
const PICK =
  'bg-background flex cursor-pointer items-start gap-3 rounded-[12px] p-3.5 shadow-[0_0_0_1px_var(--border)] has-disabled:cursor-default has-disabled:opacity-60 has-[[role=radio][aria-checked=true]]:bg-[color-mix(in_srgb,var(--applet-code)_7%,var(--background))] has-[[role=radio][aria-checked=true]]:shadow-[0_0_0_1.5px_var(--applet-code)] dark:bg-card';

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
    <CommonDialogContent class="gap-5 sm:max-w-[600px]" data-testid="code.target.dialog">
      <CommonDialogHeader class="flex-row items-center gap-3 text-left">
        <CommonIconTile applet="code" :size="40"><Cpu aria-hidden="true" /></CommonIconTile>
        <div class="grid min-w-0 gap-0.5">
          <CommonDialogTitle>{{ t('code.target.dialog.title', { name: tab.title }) }}</CommonDialogTitle>
          <CommonDialogDescription>{{ t('code.target.dialog.description') }}</CommonDialogDescription>
        </div>
      </CommonDialogHeader>
      <CommonRadioCardGroup
        :model-value="selected"
        :aria-label="t('code.target.dialog.label')"
        class="grid gap-3 sm:grid-cols-2"
        data-testid="code.target.choices"
        @update:model-value="(value) => (selected = String(value))"
      >
        <label for="code-target-none" :class="PICK">
          <CommonIconTile :size="36"><SquareTerminal aria-hidden="true" /></CommonIconTile>
          <span class="grid min-w-0 flex-1 gap-0.5">
            <span class="text-text text-sm font-medium">{{ t('code.target.dialog.none.title') }}</span>
            <span
              id="code-target-none-help"
              data-testid="code.target.none.help"
              class="text-text-3 text-xs"
              >{{ t('code.target.dialog.none.help') }}</span
            >
          </span>
          <CommonRadioGroupItem
            id="code-target-none"
            value="none"
            aria-describedby="code-target-none-help"
            data-testid="code.target.none"
          />
        </label>
        <label v-if="target.kind === 'site'" for="code-target-site" :class="PICK">
          <CommonIconTile applet="sites" :size="36"><Globe aria-hidden="true" /></CommonIconTile>
          <span class="grid min-w-0 flex-1 gap-0.5">
            <span class="text-text truncate text-sm font-medium">{{
              t('code.target.dialog.site.title', { name: tab.title })
            }}</span>
            <span
              id="code-target-site-help"
              data-testid="code.target.siteCard.help"
              class="text-text-3 text-xs"
              >{{ t('code.target.dialog.site.help') }}</span
            >
          </span>
          <CommonRadioGroupItem
            id="code-target-site"
            value="site"
            aria-describedby="code-target-site-help"
            data-testid="code.target.siteCard"
          />
        </label>
        <template v-if="project">
          <label
            v-for="env in project.environments"
            :key="env.key"
            :for="`code-target-env-${env.key}`"
            :class="PICK"
          >
            <CommonIconTile applet="code" :size="36"
              ><component :is="environmentIcon(env.key)" aria-hidden="true"
            /></CommonIconTile>
            <span class="grid min-w-0 flex-1 justify-items-start gap-1">
              <span class="text-text flex min-w-0 items-center gap-1.5 text-sm font-medium">
                <span class="truncate">{{ project.name }}</span>
                <EnvironmentBadge :environment="env.tag" :label="env.name" />
              </span>
              <span
                :id="`code-target-env-${env.key}-help`"
                :data-testid="`code.target.environment.${env.key}.help`"
                class="text-text-3 text-xs"
                >{{ environmentHelp(env.key) }}</span
              >
              <CommonBadge
                v-if="asksFirst.has(env.key)"
                tone="warning"
                :data-testid="`code.target.environment.${env.key}.asksFirst`"
                >{{ t('code.target.dialog.asksFirstBadge') }}</CommonBadge
              >
            </span>
            <CommonRadioGroupItem
              :id="`code-target-env-${env.key}`"
              :value="`${ENVIRONMENT}${env.key}`"
              :aria-describedby="`code-target-env-${env.key}-help`"
              :data-testid="`code.target.environment.${env.key}`"
            />
          </label>
        </template>
        <label for="code-target-folder" :class="PICK">
          <CommonIconTile :size="36"><FolderOpen aria-hidden="true" /></CommonIconTile>
          <span class="grid min-w-0 flex-1 gap-0.5">
            <span class="text-text truncate text-sm font-medium">{{
              folder ? folderName(folder) : t('code.target.dialog.folder.title')
            }}</span>
            <span
              id="code-target-folder-help"
              data-testid="code.target.folder.help"
              class="text-text-3 text-xs break-all"
              >{{ folder ?? t('code.target.dialog.folder.help') }}</span
            >
          </span>
          <CommonRadioGroupItem
            id="code-target-folder"
            value="folder"
            aria-describedby="code-target-folder-help"
            data-testid="code.target.folder"
          />
        </label>
      </CommonRadioCardGroup>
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
