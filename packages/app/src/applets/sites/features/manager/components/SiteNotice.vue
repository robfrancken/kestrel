<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { CommonButton, CommonNotice } from '@suite/ui-kit';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { checkTestId, checkText, firstIssue, rungAction, siteNotice } from '../composables/health';
import { actOnRung } from '../composables/rung';
import { hostsMissing } from '../composables/system';
import { useHealthStore } from '../stores/health';
import { useManagedStore } from '../stores/managed';
import { servingOf } from '../stores/sites';
import { useSystemStore } from '../stores/system';

// The site page's one notice (UI design pass, principle 5; board "OutSite"), the first that holds (siteNotice): the
// folder is gone; the health ladder's first issue (local sites design §10.4) with its one action, the core's fix or
// the command to copy; or the hosts file lacks the name (Phase 3 plan §3.2.2: Update hosts file opens that change's
// preview, it never asks by itself). It reads the ladder for the site, again as any process moves or a fix's task
// ends, so the ladder under "N checks pass" shows the same rungs.
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const health = useHealthStore();
const managed = useManagedStore();
const system = useSystemStore();

// A folder found gone (or back) reads the ladder again, so its folder rung says so (hunt 7 S7).
watch(
  () => [props.site.id, servingOf(props.site.runtime), props.site.url, props.site.missing] as const,
  ([siteId]) => void health.load(siteId),
  { immediate: true },
);
watch(
  () => managed.finished,
  () => void health.load(props.site.id),
);

const issue = computed(() => (health.siteId === props.site.id ? firstIssue(health.checks) : null));
const missingName = computed(() =>
  hostsMissing(
    props.site,
    system.changes.find((change) => change.kind === 'testNames'),
  ),
);
const notice = computed(() => siteNotice(props.site, issue.value, missingName.value));
const action = computed(() => (notice.value?.kind === 'issue' ? rungAction(notice.value.check) : null));
// Why the fix is off (UI clarity, pass 2): its tooltip says so.
const busyWhy = computed(() => (health.busy !== null ? t('sites.health.why.busy') : undefined));
</script>

<template>
  <CommonNotice
    v-if="notice?.kind === 'missing'"
    tone="failed"
    role="alert"
    data-testid="sites.header.missing"
  >
    {{ t('sites.header.missing', { path: site.rootPath }) }}
  </CommonNotice>
  <CommonNotice
    v-else-if="notice?.kind === 'issue'"
    :tone="notice.check.state === 'problem' ? 'failed' : 'needsYou'"
    data-testid="sites.notice"
    :data-check="checkTestId(notice.check)"
  >
    {{ checkText((key, values) => t(key, values), notice.check) }}
    <template v-if="action" #action>
      <CommonButton
        variant="outline"
        size="sm"
        :disabled-reason="busyWhy"
        :data-testid="`${checkTestId(notice.check)}.action`"
        @click="actOnRung(site.id, notice.check)"
      >
        {{
          t(
            `sites.health.action.${action.kind === 'copy' ? 'copyCommand' : action.action}`,
            notice.check.values,
          )
        }}
      </CommonButton>
    </template>
  </CommonNotice>
  <CommonNotice v-else-if="notice?.kind === 'hosts'" tone="needsYou" data-testid="sites.notice.hosts">
    {{ t('sites.header.hostsMissing', { name: notice.name }) }}
    <template #action>
      <CommonButton
        variant="outline"
        size="sm"
        data-testid="sites.header.hostsMissing"
        @click="system.ask('testNames', false)"
        >{{ t('sites.header.updateHosts') }}</CommonButton
      >
    </template>
  </CommonNotice>
</template>
