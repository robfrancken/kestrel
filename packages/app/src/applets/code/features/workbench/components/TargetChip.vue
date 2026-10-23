<script setup lang="ts">
import type { CodeEnvironmentInfo, Project, ProjectEnvironment } from '@suite/contracts';
import { ChevronDown, Folder, Globe, TriangleAlert } from '@lucide/vue';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { useShell } from '#app/shell/use-shell';
import { folderName } from '../composables/target';
import { useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';

// The target chip (run-code design §6 "Toolbar"): the environment's pill and its target kind (local, server <name>,
// docker <service>), with a warning when the environment can't run, or a local site with the scratchpad's name (local
// sites design §6.3); its menu picks another environment of the Project, a local folder or none, and configures the
// environment's target.
const props = defineProps<{
  tab: WorkbenchTab;
  target: TargetChoice;
  project: Project | null;
  environments: readonly CodeEnvironmentInfo[];
  environment: ProjectEnvironment | null;
  info: CodeEnvironmentInfo | null;
}>();
const { t } = useI18n();
const shell = useShell();
const tabs = useWorkbenchTabsStore();

function kindText(info: CodeEnvironmentInfo | null | undefined): string {
  const settings = info?.settings ?? { target: 'local' as const };
  switch (settings.target) {
    case 'server':
      return t('code.target.kind.server', { name: info?.serverName ?? t('code.target.noServer') });
    case 'docker':
      return t('code.target.kind.docker', { service: settings.service });
    case 'sites':
      return t('code.target.kind.sites');
    default:
      return t('code.target.kind.local');
  }
}

const kind = computed(() => kindText(props.info));
const problem = computed(() => (props.info?.problem ? t(`code.target.problem.${props.info.problem}`) : null));
const description = computed(() => {
  const target = props.target;
  if (target.kind === 'environment')
    return t('code.target.describeEnvironment', {
      environment: props.environment?.name ?? target.environmentKey,
      kind: kind.value,
    });
  if (target.kind === 'site') return t('code.target.describeSite', { name: props.tab.title });
  return target.kind === 'folder' ? target.path : t('code.target.none');
});

function choose(target: TargetChoice): void {
  tabs.update(props.tab.id, { target });
}
function run(commandId: string): void {
  void shell.commands.execute(commandId, { tabId: props.tab.id }).catch(() => undefined);
}
const infoOf = (key: string): CodeEnvironmentInfo | undefined =>
  props.environments.find((e) => e.environmentKey === key);
</script>

<template>
  <CommonDropdownMenu>
    <CommonDropdownMenuTrigger as-child>
      <CommonButton
        variant="outline"
        size="sm"
        class="h-[30px] max-w-[280px] min-w-24 shrink justify-start gap-1.5 overflow-hidden px-2"
        :title="problem ? `${description} — ${problem}` : description"
        :aria-label="t('code.target.label', { target: description })"
        data-testid="code.target.trigger"
      >
        <template v-if="target.kind === 'environment'">
          <EnvironmentBadge
            v-if="environment"
            class="min-w-0 shrink"
            :environment="environment.tag"
            :label="environment.name"
          />
          <span v-else class="truncate">{{ target.environmentKey }}</span>
          <span class="text-text-2 min-w-0 truncate text-xs" data-testid="code.target.kind">{{ kind }}</span>
        </template>
        <template v-else-if="target.kind === 'folder'">
          <Folder class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
          <span class="min-w-0 truncate">{{ folderName(target.path) }}</span>
        </template>
        <template v-else-if="target.kind === 'site'">
          <Globe class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
          <span class="shrink-0">{{ t('code.target.site') }}</span>
          <span class="text-text-2 min-w-0 truncate text-xs" data-testid="code.target.site">{{
            tab.title
          }}</span>
        </template>
        <span v-else class="text-text-2 truncate">{{ t('code.target.none') }}</span>
        <span
          v-if="problem"
          class="text-warning inline-flex shrink-0"
          :title="problem"
          data-testid="code.target.warning"
        >
          <TriangleAlert class="size-3.5" aria-hidden="true" />
          <span class="sr-only">{{ problem }}</span>
        </span>
        <ChevronDown class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
      </CommonButton>
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent align="start" class="min-w-60">
      <template v-if="project">
        <CommonDropdownMenuLabel class="text-text-3 text-xs font-medium">{{
          project.name
        }}</CommonDropdownMenuLabel>
        <CommonDropdownMenuItem
          v-for="env in project.environments"
          :key="env.key"
          :data-testid="`code.target.environment.${env.key}`"
          @select="choose({ kind: 'environment', projectId: project.id, environmentKey: env.key })"
        >
          <EnvironmentBadge :environment="env.tag" :label="env.name" />
          <span class="text-text-2 ml-auto text-xs">{{ kindText(infoOf(env.key)) }}</span>
        </CommonDropdownMenuItem>
        <CommonDropdownMenuSeparator />
      </template>
      <CommonDropdownMenuItem data-testid="code.target.folder" @select="run('code.pickFolder')">{{
        t('code.target.pickFolder')
      }}</CommonDropdownMenuItem>
      <CommonDropdownMenuItem data-testid="code.target.none" @select="choose({ kind: 'none' })">{{
        t('code.target.none')
      }}</CommonDropdownMenuItem>
      <template v-if="target.kind === 'environment'">
        <CommonDropdownMenuSeparator />
        <CommonDropdownMenuItem data-testid="code.target.configure" @select="run('code.configureTarget')">{{
          t('code.command.configureTarget')
        }}</CommonDropdownMenuItem>
      </template>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>
