<script setup lang="ts">
import type { Site, SiteCheck } from '@suite/contracts';
import { CircleAlert, CircleCheck, CircleDashed, CircleX } from '@lucide/vue';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { checkTestId, checkText, firstIssue, rungAction, shownChecks } from '../composables/health';
import { useHealthStore } from '../stores/health';

// The health ladder (local sites design §10.4, SITES-13), under the site page's "N checks pass": the rungs that apply,
// in the core's order, with the first one that isn't ok marked. Its one action sits in the page's notice (SiteNotice,
// which also reads the ladder), so a problem shows once, with its fix. A Laravel site's migrations rung waits for
// Check migrations, which boots the app.
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const health = useHealthStore();

const checks = computed(() => (health.siteId === props.site.id ? health.checks : []));
const shown = computed(() => shownChecks(checks.value, props.site.kind));
const first = computed(() => firstIssue(checks.value));
// Why Check migrations is off (UI clarity, pass 2): its tooltip says so.
const busyWhy = computed(() => (health.busy !== null ? t('sites.health.why.busy') : undefined));

function text(check: SiteCheck): string {
  if (check.id === 'migrations' && check.state === 'skipped') return t('sites.health.migrationsUnchecked');
  return checkText((key, values) => t(key, values), check);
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
  <section v-if="shown.length > 0" :aria-label="t('sites.overview.checks')">
    <ul class="grid gap-0.5 text-sm">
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
          v-if="check.id === 'migrations' && (check !== first || rungAction(check) === null)"
          size="sm"
          variant="ghost"
          class="h-6 shrink-0"
          :disabled-reason="busyWhy"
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
