<script setup lang="ts">
import type { Project } from '@suite/contracts';
import { CommonAlert, CommonAlertDescription, CommonAlertTitle, CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '../../../shell/use-shell';
import { attempt } from '../composables/actions';
import { useProjectsStore } from '../stores/projects';

// The project file's state (suite integration §3.2, §5.3): in the repository, local only (with Save to repository),
// or invalid (the error and its line; the Project keeps its last good environments).
const props = defineProps<{ project: Project }>();
const ctx = useShell();
const { t } = useI18n();
const store = useProjectsStore();

const save = (): Promise<unknown> =>
  attempt(ctx, 'projects.error.writeFile', async () => {
    await ctx.core.projects.writeFile({ projectId: props.project.id });
    await store.refresh(ctx.core);
  });
</script>

<template>
  <CommonAlert
    v-if="project.fileState === 'invalid'"
    variant="destructive"
    data-testid="projects.file.invalid"
  >
    <CommonAlertTitle>{{ t('projects.file.invalid') }}</CommonAlertTitle>
    <CommonAlertDescription>
      <p data-testid="projects.file.error">
        {{
          project.fileError?.line != null
            ? t('projects.file.errorAtLine', {
                line: project.fileError.line,
                message: project.fileError.message,
              })
            : project.fileError?.message
        }}
      </p>
    </CommonAlertDescription>
  </CommonAlert>
  <div
    v-else
    class="flex items-center gap-2 text-sm"
    :data-testid="project.fileState === 'ok' ? 'projects.file.ok' : 'projects.file.absent'"
  >
    <span class="text-muted-foreground flex-1">{{
      project.fileState === 'ok' ? t('projects.file.inRepository') : t('projects.file.localOnly')
    }}</span>
    <CommonButton
      v-if="project.fileState === 'absent' && !project.missing"
      size="sm"
      variant="outline"
      data-testid="projects.file.save"
      @click="save"
      >{{ t('projects.file.save') }}</CommonButton
    >
  </div>
</template>
