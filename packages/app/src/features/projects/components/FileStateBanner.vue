<script setup lang="ts">
import type { Project } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { attempt } from '../composables/actions';
import { useProjectsStore } from '../stores/projects';

// The project file's state (suite integration §3.2, §5.3): in the repository, local only (with Save to repository),
// or invalid (the error and its line; the Project keeps its last good environments).
const props = defineProps<{ project: Project }>();
const ctx = useShell();
const { t } = useI18n();
const store = useProjectsStore();

// Tailwind can't see dynamic class names, so each tone is a complete static string.
const CALLOUT = 'rounded-xl border border-line px-3 py-2 text-sm';
const TONE = { warning: 'bg-warning-soft text-warning', danger: 'bg-danger-soft text-danger' } as const;

const save = (): Promise<unknown> =>
  attempt(ctx, 'projects.error.writeFile', async () => {
    await ctx.core.projects.writeFile({ projectId: props.project.id });
    await store.refresh(ctx.core);
  });
</script>

<template>
  <div
    v-if="project.fileState === 'invalid'"
    role="alert"
    :class="[CALLOUT, 'grid gap-1', TONE.danger]"
    data-tone="danger"
    data-testid="projects.file.invalid"
  >
    <p class="font-medium">{{ t('projects.file.invalid') }}</p>
    <p class="text-xs" data-testid="projects.file.error">
      {{
        project.fileError?.line != null
          ? t('projects.file.errorAtLine', {
              line: project.fileError.line,
              message: project.fileError.message,
            })
          : project.fileError?.message
      }}
    </p>
  </div>
  <div
    v-else-if="project.fileState === 'absent'"
    role="status"
    class="flex items-center gap-2"
    :class="[CALLOUT, TONE.warning]"
    data-tone="warning"
    data-testid="projects.file.absent"
  >
    <span class="flex-1">{{ t('projects.file.localOnly') }}</span>
    <CommonButton
      v-if="!project.missing"
      size="sm"
      variant="outline"
      data-testid="projects.file.save"
      @click="save"
      >{{ t('projects.file.save') }}</CommonButton
    >
  </div>
  <p v-else class="text-text-2 text-sm" data-testid="projects.file.ok">
    {{ t('projects.file.inRepository') }}
  </p>
</template>
