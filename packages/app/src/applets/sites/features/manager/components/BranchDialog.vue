<script setup lang="ts">
import { isUntrustedBranchRun, type BranchDatabaseMode } from '@suite/contracts';
import {
  CommonAlert,
  CommonAlertDescription,
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { databaseModes, RUN_LOG, userWorktreeSite } from '../composables/branch';
import { useBranchStore } from '../stores/branch';
import { useSitesStore } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';
import BranchPlanView from './BranchPlanView.vue';
import BranchProgress from './BranchProgress.vue';

// The Run branch dialog (local sites design §9, §11.1; WP 13.12a), also for a branch site's Reset database and Remove,
// and for an update when the branch runs already (it keeps its database, so there is no database choice):
// the ref field (a branch, origin/<branch> or a pull request, with the Project's branches suggested) and the database
// choice, the plan the core built, and Run, the one primary button, which applies that plan by its id. Opening it runs
// nothing. Once Run is pressed the dialog follows the run; closing it leaves the run going.
const { t } = useI18n();
const branch = useBranchStore();
const sites = useSitesStore();
const ui = useManagerUiStore();

const kind = computed(() => branch.request?.kind ?? branch.subject?.kind ?? 'create');
const form = computed(() => (branch.subject?.kind === 'create' ? branch.subject.form : null));
const site = computed(() =>
  branch.subject && branch.subject.kind !== 'create' ? sites.byId(branch.subject.siteId) : null,
);
const name = computed(() => site.value?.name ?? branch.plan?.site.name ?? '');
// #347 review: a branch that runs in the user's own worktree is never updated (its HEAD would be detached).
const ownWorktree = computed(() => form.value !== null && userWorktreeSite(form.value, sites.sites) !== null);
const invalid = computed(
  () => form.value !== null && form.value.text.trim() !== '' && branch.request === null && !ownWorktree.value,
);
// Why Run is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const runWhy = computed(() => {
  if (branch.planning) return t('sites.branch.why.planning');
  if (branch.applying) return t('sites.why.busy');
  const plan = branch.plan;
  if (plan === null) return branch.problem ?? t('sites.branch.why.noPlan');
  const text = plan.approval.typedText;
  return text !== null && branch.typed !== text ? t('sites.branch.typed', { text }) : undefined;
});
// A run of someone else's code is never offered a copy of the main database (the core refuses it too).
const modes = computed(() =>
  databaseModes(
    branch.plan?.database?.engine ?? null,
    branch.request?.kind === 'create' && isUntrustedBranchRun(branch.request),
  ),
);
const pullRequest = computed(() => {
  const shown = form.value;
  return shown?.handed && shown.pullRequest && shown.text.trim() === shown.handed.branch
    ? shown.pullRequest
    : null;
});

function onDatabase(event: Event): void {
  branch.edit({ database: (event.target as HTMLSelectElement).value as BranchDatabaseMode });
}

/** The branch site's run log, in its Logs tab. */
function showLog(): void {
  const run = branch.run;
  if (run === null) return;
  branch.close();
  ui.showLog(run.siteId, RUN_LOG);
}

function showSite(): void {
  const run = branch.run;
  if (run === null) return;
  branch.close();
  ui.select(run.siteId);
}
</script>

<template>
  <CommonDialog :open="branch.open" @update:open="(next: boolean) => !next && branch.close()">
    <CommonDialogContent v-if="branch.open" class="sm:max-w-2xl" data-testid="sites.branch.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t(`sites.branch.title.${kind}`, { name }) }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t(`sites.branch.description.${kind}`) }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div class="-mx-1 grid max-h-[60vh] min-w-0 gap-4 overflow-auto px-1">
        <form v-if="form && branch.run === null" class="grid gap-3" @submit.prevent>
          <div class="grid gap-1">
            <CommonLabel for="sites-branch-branch">{{ t('sites.branch.branch') }}</CommonLabel>
            <CommonInput
              id="sites-branch-branch"
              :model-value="form.text"
              autocomplete="off"
              spellcheck="false"
              maxlength="256"
              class="font-mono"
              :placeholder="t('sites.branch.branchPlaceholder')"
              :aria-invalid="invalid || undefined"
              aria-describedby="sites-branch-branch-hint"
              list="sites-branch-suggestions"
              data-testid="sites.branch.branch"
              @update:model-value="(text: string | number) => branch.edit({ text: String(text) })"
            />
            <datalist id="sites-branch-suggestions" data-testid="sites.branch.suggestions">
              <option v-for="suggestion in branch.suggestions" :key="suggestion" :value="suggestion" />
            </datalist>
            <p
              id="sites-branch-branch-hint"
              class="text-xs"
              :class="invalid ? 'text-danger' : 'text-text-3'"
              data-testid="sites.branch.hint"
            >
              {{
                t(
                  ownWorktree
                    ? 'sites.branch.userWorktree'
                    : invalid
                      ? 'sites.branch.invalid'
                      : 'sites.branch.hint',
                )
              }}
            </p>
            <p v-if="pullRequest" class="text-text-2 text-xs" data-testid="sites.branch.pullRequest">
              {{ t('sites.branch.pullRequest', { number: pullRequest.number, author: pullRequest.author }) }}
            </p>
          </div>
          <div v-if="kind !== 'update'" class="grid gap-1">
            <CommonLabel for="sites-branch-database">{{ t('sites.branch.database') }}</CommonLabel>
            <CommonNativeSelect
              id="sites-branch-database"
              :model-value="form.database"
              class="w-full"
              data-testid="sites.branch.database"
              @change="onDatabase"
            >
              <CommonNativeSelectOption v-for="mode in modes" :key="mode" :value="mode">{{
                t(`sites.branch.mode.${mode}`)
              }}</CommonNativeSelectOption>
            </CommonNativeSelect>
          </div>
        </form>

        <p v-if="branch.planning" class="text-text-3 flex items-center gap-2 text-xs" role="status">
          <CommonSpinner class="size-3.5" aria-hidden="true" />
          {{ t('sites.branch.planning') }}
        </p>
        <CommonAlert v-if="branch.changed" data-testid="sites.branch.changed">
          <CommonAlertDescription>{{ t('sites.branch.changed') }}</CommonAlertDescription>
        </CommonAlert>
        <CommonAlert v-if="branch.problem" variant="destructive" data-testid="sites.branch.problem">
          <CommonAlertDescription>{{ branch.problem }}</CommonAlertDescription>
        </CommonAlert>

        <BranchProgress
          v-if="branch.run && branch.ran"
          :plan="branch.ran"
          :run="branch.run"
          @show-log="showLog"
        />
        <BranchPlanView v-else-if="branch.plan" :plan="branch.plan" />
      </div>
      <CommonDialogFooter>
        <template v-if="branch.run === null">
          <CommonButton variant="ghost" data-testid="sites.branch.close" @click="branch.close()">{{
            t('sites.branch.dismiss')
          }}</CommonButton>
          <CommonButton
            :variant="kind === 'create' || kind === 'update' ? 'default' : 'destructive'"
            :disabled="!branch.ready"
            :title="runWhy"
            data-testid="sites.branch.run"
            @click="branch.apply()"
          >
            <CommonSpinner v-if="branch.applying" class="size-3.5" aria-hidden="true" />
            {{ t(`sites.branch.run.${kind}`) }}
          </CommonButton>
        </template>
        <template v-else>
          <CommonButton
            v-if="branch.running"
            variant="outline"
            data-testid="sites.branch.cancel"
            @click="branch.cancel()"
            >{{ t('sites.branch.cancel') }}</CommonButton
          >
          <CommonButton
            :variant="branch.running || kind === 'remove' ? 'ghost' : 'outline'"
            data-testid="sites.branch.close"
            @click="branch.close()"
            >{{ t('sites.branch.close') }}</CommonButton
          >
          <CommonButton
            v-if="!branch.running && kind !== 'remove'"
            data-testid="sites.branch.showSite"
            @click="showSite"
            >{{ t('sites.branch.showSite') }}</CommonButton
          >
        </template>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
