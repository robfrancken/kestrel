<script setup lang="ts">
import {
  CommonAlertDialog,
  CommonAlertDialogContent,
  CommonAlertDialogDescription,
  CommonAlertDialogFooter,
  CommonAlertDialogHeader,
  CommonAlertDialogTitle,
  CommonButton,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';
import { appletLabel, previewText, useLinkSheet } from '../composables/sheet';

// The link confirmation sheet (suite principles §5.2): "In {applet} · {project} · {environment}: {what}.", what the
// link carries as plain text, one field a line, then Open in {applet} or Cancel. Refusals and resolution problems say
// what's wrong and offer only the action that helps. Everything a link carries is shown as text, never as markup, and
// with its control characters as escapes: its payload, its description, and the names it brings in.
const sheet = useLinkSheet();
const i18n = useI18n();
const { t } = i18n;

const PREVIEW_LINES = 20;

const kindLabel = (kind: string): string =>
  i18n.te(`handoffs.kind.${kind}`) ? t(`handoffs.kind.${kind}`) : kind;

/** The applet the link opens in, and what it shows there (a `handoff.describe` noun phrase). */
const applet = computed(() => appletLabel(sheet.pending?.link.spec.applet ?? ''));
const what = computed(() => visibleControls(sheet.pending?.description ?? t('handoffs.sheet.thisLink')));

// A link from one of the app's own OS notifications (02 §5.ba) names its applet and says where it came from; the
// sheet makes the same checks either way.
const fromNotification = computed(() => sheet.pending?.source === 'notification');

const title = computed(() => {
  const kind = sheet.view?.kind;
  if (kind !== 'ready' && kind !== 'pickProject' && kind !== 'pickTarget')
    return t('handoffs.sheet.refusedTitle');
  return fromNotification.value
    ? t('handoffs.sheet.notificationTitle', { applet: applet.value })
    : t('handoffs.sheet.title');
});

/** The sheet's sentence; `message` shows it with the names in it made visible. */
const messageText = (): string => {
  const view = sheet.view;
  if (!view) return '';
  switch (view.kind) {
    case 'ready': {
      const where = { applet: applet.value, what: what.value };
      if (view.project === null) return t('handoffs.sheet.where.applet', where);
      if (view.environment === null)
        return t('handoffs.sheet.where.project', { ...where, project: view.project.name });
      return t('handoffs.sheet.where.environment', {
        ...where,
        project: view.project.name,
        environment: view.environment.name,
      });
    }
    case 'refused':
      return t(`handoffs.problem.${view.problem}`);
    case 'missing':
      return t('handoffs.sheet.missing', { applet: appletLabel(view.applet) });
    case 'pickProject':
      return t('handoffs.sheet.pickProject', { name: view.name });
    case 'pickTarget':
      return t('handoffs.sheet.pickTarget', {
        project: view.project.name,
        environment: view.environment.name,
        kind: kindLabel(view.target.kind),
      });
    case 'noProject':
      return t('handoffs.sheet.noProject', { name: view.name });
    case 'noEnvironment':
      return t('handoffs.sheet.noEnvironment', { project: view.project.name, env: view.env });
    case 'noTarget':
      return t('handoffs.sheet.noTarget', {
        kind: kindLabel(view.target.kind),
        project: view.project.name,
        environment: view.environment.name,
      });
  }
  return '';
};
const message = computed(() => visibleControls(messageText()));

const preview = computed(() => {
  if (sheet.view?.kind !== 'ready') return null;
  const lines = previewText(sheet.pending?.link.payload).split('\n');
  if (lines.length === 1 && lines[0] === '') return null;
  const shown = lines.slice(0, PREVIEW_LINES).join('\n');
  const more = lines.length - PREVIEW_LINES;
  return more > 0 ? `${shown}\n${t('handoffs.sheet.more', { count: more })}` : shown;
});
</script>

<template>
  <CommonAlertDialog :open="sheet.view !== null" @update:open="(open: boolean) => !open && sheet.close()">
    <CommonAlertDialogContent v-if="sheet.view" class="sm:max-w-lg" data-testid="handoffs.sheet">
      <CommonAlertDialogHeader>
        <CommonAlertDialogTitle data-testid="handoffs.sheet.title">{{ title }}</CommonAlertDialogTitle>
        <CommonAlertDialogDescription class="text-text-2 break-words" data-testid="handoffs.sheet.message">{{
          message
        }}</CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <p v-if="fromNotification" class="text-text-2 text-xs" data-testid="handoffs.sheet.source">
        {{ t('handoffs.sheet.fromNotification') }}
      </p>
      <div v-if="preview !== null" class="grid gap-1">
        <p class="text-text-2 text-xs font-medium" data-testid="handoffs.sheet.previewCaption">
          {{ t('handoffs.sheet.carries') }}
        </p>
        <pre
          class="bg-surface-1 border-line max-h-64 overflow-auto rounded-xl border p-2 font-mono text-xs whitespace-pre-wrap"
          data-testid="handoffs.sheet.preview"
          >{{ preview }}</pre>
      </div>
      <p
        v-if="sheet.view.kind === 'ready'"
        class="text-text-2 text-xs"
        data-testid="handoffs.sheet.nothingRuns"
      >
        {{ t('handoffs.sheet.nothingRuns', { what }) }}
      </p>
      <p
        v-if="sheet.view.kind === 'noTarget'"
        class="text-text-2 text-xs"
        data-testid="handoffs.sheet.linkOneHint"
      >
        {{ t('handoffs.sheet.linkOneHint') }}
      </p>
      <div
        v-if="sheet.view.kind === 'pickProject'"
        class="grid gap-1.5"
        data-testid="handoffs.sheet.projects"
      >
        <CommonButton
          v-for="project in sheet.view.candidates"
          :key="project.id"
          variant="outline"
          class="h-auto justify-start py-1.5 text-left"
          :data-testid="`handoffs.sheet.project.${project.id}`"
          @click="sheet.choose({ projectId: project.id })"
        >
          <span class="grid min-w-0">
            <span class="truncate font-medium">{{ visibleControls(project.name) }}</span>
            <span class="text-text-2 truncate text-xs">{{ visibleControls(project.rootPath) }}</span>
          </span>
        </CommonButton>
      </div>
      <div v-if="sheet.view.kind === 'pickTarget'" class="grid gap-1.5" data-testid="handoffs.sheet.targets">
        <CommonButton
          v-for="target in sheet.view.candidates"
          :key="target.targetId"
          variant="outline"
          class="justify-start truncate"
          :data-testid="`handoffs.sheet.target.${target.targetId}`"
          @click="sheet.choose({ targetId: target.targetId })"
          >{{ visibleControls(target.name) }}</CommonButton
        >
      </div>
      <CommonAlertDialogFooter>
        <template v-if="sheet.view.kind === 'ready'">
          <CommonButton variant="secondary" data-testid="handoffs.sheet.cancel" @click="sheet.close()">{{
            t('handoffs.sheet.cancel')
          }}</CommonButton>
          <CommonButton data-testid="handoffs.sheet.open" @click="sheet.confirm()">{{
            t('handoffs.sheet.open', { applet })
          }}</CommonButton>
        </template>
        <CommonButton
          v-else-if="sheet.view.kind === 'pickProject' || sheet.view.kind === 'pickTarget'"
          variant="secondary"
          data-testid="handoffs.sheet.cancel"
          @click="sheet.close()"
          >{{ t('handoffs.sheet.cancel') }}</CommonButton
        >
        <template v-else>
          <CommonButton
            :variant="sheet.view.kind === 'noTarget' ? 'outline' : 'default'"
            data-testid="handoffs.sheet.close"
            @click="sheet.close()"
            >{{ t('handoffs.sheet.close') }}</CommonButton
          >
          <CommonButton
            v-if="sheet.view.kind === 'noTarget'"
            data-testid="handoffs.sheet.linkOne"
            @click="sheet.linkOne()"
            >{{
              visibleControls(
                t('handoffs.sheet.linkOne', {
                  kind: kindLabel(sheet.view.target.kind),
                  project: sheet.view.project.name,
                }),
              )
            }}</CommonButton
          >
        </template>
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
