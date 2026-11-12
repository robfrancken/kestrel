<script setup lang="ts">
import type { CodeEnvironmentInfo, Project, ProjectEnvironment } from '@suite/contracts';
import { computed } from 'vue';
import { I18nT, useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { environmentPlace, folderName } from '../composables/target';
import type { WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';

// Where the scratchpad runs, as the header's sentence (UI design pass, UI-5 board "ComRun"; run-code design §6): the
// environment's pill and how it runs there (on this computer, in Docker, on a Server over SSH, in the local site), a
// folder, a local site or plain PHP, then Change, which opens the place dialog.
const props = defineProps<{
  tab: WorkbenchTab;
  target: TargetChoice;
  project: Project | null;
  environment: ProjectEnvironment | null;
  info: CodeEnvironmentInfo | null;
}>();
defineEmits<{ change: [] }>();
const { t } = useI18n();

const place = computed(() => environmentPlace(props.info, t('code.target.noServer')));
const keypath = computed(() =>
  props.target.kind === 'environment'
    ? `code.target.sentence.${place.value.kind}`
    : `code.target.sentence.${props.target.kind}`,
);
const environmentKey = computed(() =>
  props.target.kind === 'environment' ? props.target.environmentKey : '',
);
const folder = computed(() => (props.target.kind === 'folder' ? props.target.path : ''));
</script>

<template>
  <p class="text-text-2 text-[calc(var(--suite-ui-font-size)*15/14)] leading-relaxed">
    <span data-testid="code.target"
      ><I18nT :keypath="keypath" tag="span" scope="global">
        <template #environment>
          <EnvironmentBadge
            v-if="environment"
            class="align-[1px]"
            :environment="environment.tag"
            :label="environment.name"
          />
          <template v-else>{{ environmentKey }}</template>
        </template>
        <template #project>{{ project?.name ?? '' }}</template>
        <template #service>{{ place.params['service'] }}</template>
        <template #server>{{ place.params['server'] }}</template>
        <template #folder>
          <span class="text-text font-medium" :title="folder">{{ folderName(folder) }}</span>
        </template>
        <template #name>
          <span class="text-text font-medium" data-testid="code.target.site">{{ tab.title }}</span>
        </template>
      </I18nT></span
    >
    {{ ' ' }}
    <button
      type="button"
      class="focus-visible:ring-ring text-text decoration-text/25 hover:decoration-text rounded-sm underline underline-offset-3 outline-none focus-visible:ring-2"
      :aria-label="t('code.target.triggerLabel', { name: tab.title })"
      data-testid="code.target.trigger"
      @click="$emit('change')"
    >
      {{ t('code.target.trigger') }}
    </button>
  </p>
</template>
