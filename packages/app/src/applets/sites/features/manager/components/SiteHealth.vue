<script setup lang="ts">
import type { Site, SiteCheck } from '@suite/contracts';
import { CircleAlert, CircleCheck, CircleDashed, CircleX } from '@lucide/vue';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { checkTestId, checkText, firstIssue, rungAction, shownChecks } from '../composables/health';
import { useHealthStore } from '../stores/health';
import { useManagedStore } from '../stores/managed';
import { servingOf } from '../stores/sites';

// The health ladder (local sites design §10.4, SITES-13), in the Overview in place of Phase 1's checks: the rungs
// that apply, in the core's order, with the first one that isn't ok marked and given its one action (the core's fix,
// or for an empty APP_KEY the command to copy). A Laravel site's migrations rung waits for Check migrations. A PHP or
// Node install (local sites Phase 3 plan §3.1) asks first, naming its size and host, and the ladder reads itself again
// once the install ends.
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const ctx = useShell();
const health = useHealthStore();
const managed = useManagedStore();

// Again as any process moves: a fix's task ending, a port moving or a process stopping changes what the ladder says.
watch(
  () => [props.site.id, servingOf(props.site.runtime), props.site.url] as const,
  ([siteId]) => void health.load(siteId),
  { immediate: true },
);
watch(
  () => managed.finished,
  () => void health.load(props.site.id),
);

const checks = computed(() => (health.siteId === props.site.id ? health.checks : []));
const shown = computed(() => shownChecks(checks.value, props.site.kind));
const first = computed(() => firstIssue(checks.value));

function text(check: SiteCheck): string {
  if (check.id === 'migrations' && check.state === 'skipped') return t('sites.health.migrationsUnchecked');
  return checkText((key, values) => t(key, values), check);
}

async function act(check: SiteCheck): Promise<void> {
  const action = rungAction(check);
  const install = check.values['install'];
  if (
    action?.kind === 'fix' &&
    (action.action === 'installPhp' || action.action === 'installNode') &&
    typeof install === 'string'
  )
    await managed.ask(action.action === 'installPhp' ? 'php' : 'node', install, {
      siteId: props.site.id,
      action: action.action,
    });
  else if (action?.kind === 'fix') await health.fix(props.site.id, action.action);
  else if (action?.kind === 'copy') {
    await ctx.platform.clipboard.writeText(action.text);
    ctx.toasts.show({ kind: 'success', title: t('sites.health.copied') });
  }
}

const ICON = { ok: CircleCheck, warning: CircleAlert, problem: CircleX, skipped: CircleDashed } as const;
const ICON_CLASS = {
  ok: 'text-success',
  warning: 'text-warning',
  problem: 'text-danger',
  skipped: 'text-text-3',
};
/** The marked rung's background, in its state's soft tone (only a warning or a problem is ever first). */
const FIRST_CLASS = { ok: '', warning: 'bg-warning-soft', problem: 'bg-danger-soft', skipped: '' };
</script>

<template>
  <section v-if="shown.length > 0" class="grid gap-1" :aria-label="t('sites.overview.checks')">
    <h3 class="text-text-3 text-caption font-medium tracking-wide uppercase">
      {{ t('sites.overview.checks') }}
    </h3>
    <ul class="grid gap-0.5 text-xs">
      <li
        v-for="check in shown"
        :key="checkTestId(check)"
        class="flex min-h-7 items-center gap-2 rounded-md px-2 py-1"
        :class="check === first ? FIRST_CLASS[check.state] : ''"
        :data-state="check.state"
        :data-first="check === first ? 'true' : undefined"
        :data-testid="checkTestId(check)"
      >
        <component
          :is="ICON[check.state]"
          class="size-3.5 shrink-0"
          :class="ICON_CLASS[check.state]"
          aria-hidden="true"
        />
        <span class="sr-only">{{ t(`sites.check.mark.${check.state}`) }}</span>
        <span class="min-w-0 flex-1 break-words" :class="check === first ? 'text-text' : 'text-text-2'">{{
          text(check)
        }}</span>
        <CommonButton
          v-if="check === first && rungAction(check)"
          size="sm"
          variant="outline"
          class="h-6 shrink-0"
          :disabled="health.busy !== null"
          :data-testid="`${checkTestId(check)}.action`"
          @click="act(check)"
        >
          {{
            t(
              `sites.health.action.${rungAction(check)?.kind === 'copy' ? 'copyCommand' : check.action}`,
              check.values,
            )
          }}
        </CommonButton>
        <CommonButton
          v-else-if="check.id === 'migrations'"
          size="sm"
          variant="ghost"
          class="h-6 shrink-0"
          :disabled="health.busy !== null"
          data-testid="sites.health.migrations.action"
          @click="health.checkMigrations(site.id)"
        >
          <CommonSpinner v-if="health.busy === 'migrations'" class="size-3" aria-hidden="true" />
          {{ t('sites.health.action.checkMigrations') }}
        </CommonButton>
      </li>
    </ul>
  </section>
</template>
