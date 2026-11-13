<script setup lang="ts">
import type { DbPrincipal, ObjectRef, PrincipalRef } from '@suite/contracts';
import {
  CommonButton,
  CommonChip,
  CommonIconTile,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
} from '@suite/ui-kit';
import { Check, KeyRound, User, Users, X } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { attributeSpecs } from '../composables/attributes';
import { stageAlter, stagedPatch, stageMembership, stageSetting } from '../composables/edits';
import {
  accessOf,
  accountLabel,
  cannotDo,
  principalFacts,
  targetLabel,
  whatItCanDo,
} from '../composables/format';
import {
  accountRows,
  objectRows,
  targetOf,
  toggleCells,
  toggleOption,
  type MatrixCell,
} from '../composables/matrix';
import { refOf, type DetailView, type UsersTab } from '../composables/tab';
import AttributesForm from './AttributesForm.vue';
import ConfigEditor from './ConfigEditor.vue';
import MembershipEditor from './MembershipEditor.vue';
import PrivilegeMatrix from './PrivilegeMatrix.vue';

// The selected account (WP 5.11 plan §2.9; UI-15, board NebUsers): its name as a heading and what it is in words, then Attributes, Membership, Settings (where the
// driver has role settings) and Privileges (where it lists them; "What it can do" in words above the grid). Every edit stages a change on the tab.
// UI-27 (board NebUsers): a user tile, the name in mono and its facts as chips, Reset the password, and "What it can do"
// as tick rows with the privileges as a mono chip, then cross rows for what its access level rules out.

const props = defineProps<{ tab: UsersTab; mac: boolean }>();
const emit = defineEmits<{ back: []; dialog: [dialog: 'password' | 'drop'] }>();
const { t } = useI18n();
const shell = useShell();

const principal = computed(() => props.tab.selected.value);
/** What the selected account may do in the chosen database, in words (UI-15, board NebUsers). */
const can = computed(() =>
  principal.value ? whatItCanDo(props.tab.grants.value ?? [], principal.value, t) : [],
);
const payload = computed(() => props.tab.payload.value);
/** UI-27 (board NebUsers): what its access level rules out, as cross rows under what it can do. */
const cannot = computed(() =>
  principal.value ? cannotDo(accessOf(principal.value, props.tab.grants.value)) : [],
);
const security = computed(() => props.tab.security());
const features = computed(() => shell.context.get('connection.capabilities')?.features ?? []);
const canChange = computed(() => features.value.includes('securityDdl'));
const principals = computed(() => props.tab.principals.value?.items ?? []);
const views = computed<DetailView[]>(() => [
  'attributes',
  'membership',
  ...(security.value?.config ? (['settings'] as const) : []),
  ...(features.value.includes('privileges') ? (['privileges'] as const) : []),
]);

const ctx = computed(() => ({
  grants: props.tab.grants.value ?? [],
  principals: principals.value,
  changes: props.tab.changes.value,
}));
const rows = computed(() => {
  const object = payload.value.object;
  if (payload.value.mode === 'byObject' && object)
    return objectRows({ object, security: security.value, principals: principals.value });
  if (!principal.value) return [];
  return accountRows({
    principal: refOf(principal.value),
    security: security.value,
    scope: { database: payload.value.database, schema: payload.value.schema },
    objects: props.tab.objects.value,
    grants: props.tab.grants.value ?? [],
  });
});
const objectLabel = computed(() => {
  const object = payload.value.object;
  const found = object ? targetOf(object) : null;
  return found ? targetLabel(found.target, t) : null;
});

function setView(view: string): void {
  if (views.value.includes(view as DetailView)) props.tab.update({ view: view as DetailView });
}

function onToggle(cells: MatrixCell[]): void {
  props.tab.setChanges(toggleCells(props.tab.changes.value, cells, ctx.value, props.tab.box));
}

function onOption(cell: MatrixCell): void {
  props.tab.setChanges(toggleOption(props.tab.changes.value, cell, ctx.value, props.tab.box));
}

/** A database switch with object grants staged in another asks first: one batch runs in one database. */
async function onDatabase(name: string): Promise<void> {
  const elsewhere = props.tab.changes.value.some(
    (change) =>
      (change.op.kind === 'grant' || change.op.kind === 'revoke') &&
      change.op.grants.some(
        (grant) =>
          (grant.object.kind === 'object' && grant.object.ref.database !== name) ||
          (grant.object.kind === 'schema' &&
            grant.object.database !== undefined &&
            grant.object.database !== name),
      ),
  );
  if (
    elsewhere &&
    !(await shell.dialogs.confirm({
      title: t('users.matrix.switchTitle'),
      message: t('users.matrix.switchMessage', { database: payload.value.database ?? '' }),
      confirmLabel: t('users.matrix.switchConfirm'),
    }))
  )
    return;
  await props.tab.setScope({ database: name, schema: null });
}

function openObject(ref: ObjectRef): void {
  props.tab.update({ mode: 'byObject', object: ref });
}

function selectAccount(ref: PrincipalRef): void {
  props.tab.update({ mode: 'byAccount', object: null, selected: ref });
}

async function rename(account: DbPrincipal): Promise<void> {
  const name = await shell.dialogs.prompt({
    title: t('users.rename.title', { account: accountLabel(account) }),
    label: t('users.rename.label'),
    confirmLabel: t('users.rename.confirm'),
    initial: stagedPatch(props.tab, account)?.name ?? account.name,
  });
  if (name !== null && name.trim() !== '') stageAlter(props.tab, account, { name: name.trim() });
}
</script>

<template>
  <section
    class="flex min-h-0 min-w-0 flex-1 flex-col"
    :aria-label="t('users.detail.label')"
    data-testid="users.detail"
    @keydown.escape="emit('back')"
  >
    <p
      v-if="!principal && payload.mode !== 'byObject'"
      class="text-text-2 p-3 text-sm"
      data-testid="users.detail.none"
    >
      {{ t('users.detail.none') }}
    </p>
    <CommonTabs
      v-else
      :model-value="payload.view"
      class="flex min-h-0 flex-1 flex-col"
      data-testid="users.detail.tabs"
      @update:model-value="(view) => setView(String(view))"
    >
      <div class="flex flex-wrap items-end gap-x-4 gap-y-2 px-5 pt-4 pb-2">
        <div v-if="principal" class="flex min-w-0 items-start gap-3">
          <CommonIconTile :size="40" applet="database"
            ><component :is="principal.kind === 'role' ? Users : User" aria-hidden="true"
          /></CommonIconTile>
          <div class="flex min-w-0 flex-col gap-1.5">
            <h2
              class="m-0 min-w-0 truncate font-mono text-lg font-semibold"
              dir="ltr"
              translate="no"
              style="unicode-bidi: isolate"
            >
              {{ accountLabel(principal) }}
            </h2>
            <div class="flex flex-wrap gap-1.5" data-testid="users.detail.words">
              <CommonChip v-for="fact in principalFacts(principal, t)" :key="fact">{{ fact }}</CommonChip>
            </div>
          </div>
          <CommonButton
            v-if="canChange && principal.canLogin"
            variant="outline"
            size="sm"
            class="shrink-0"
            data-testid="users.detail.resetPassword"
            @click="emit('dialog', 'password')"
            ><KeyRound aria-hidden="true" />{{ t('users.detail.resetPassword') }}</CommonButton
          >
        </div>
        <CommonTabsList class="ml-auto" :aria-label="t('users.detail.views')">
          <CommonTabsTrigger
            v-for="view in views"
            :key="view"
            :value="view"
            :data-testid="`users.detail.${view}`"
            >{{ t(`users.detail.view.${view}`) }}</CommonTabsTrigger
          >
        </CommonTabsList>
      </div>
      <CommonTabsContent value="attributes" class="min-h-0 flex-1 overflow-auto p-3">
        <AttributesForm
          v-if="principal"
          :principal="principal"
          :specs="attributeSpecs(security, principal.kind)"
          :staged="stagedPatch(tab, principal)"
          :can-change="canChange"
          @patch="(patch) => stageAlter(tab, principal!, { attributes: patch })"
          @password="emit('dialog', 'password')"
          @rename="rename(principal!)"
          @drop="emit('dialog', 'drop')"
        />
      </CommonTabsContent>
      <CommonTabsContent value="membership" class="min-h-0 flex-1 overflow-auto p-3">
        <MembershipEditor
          v-if="principal && security"
          :principal="principal"
          :principals="principals"
          :membership="security.membership"
          :changes="tab.changes.value"
          :can-change="canChange"
          @options="(role, options) => stageMembership(tab, role, refOf(principal!), { grant: options })"
          @add="(role) => stageMembership(tab, role, refOf(principal!), { grant: {} })"
          @remove="(role, member) => stageMembership(tab, role, member, 'revoke')"
        />
      </CommonTabsContent>
      <CommonTabsContent value="settings" class="min-h-0 flex-1 overflow-auto p-3">
        <ConfigEditor
          v-if="principal"
          :principal="principal"
          :changes="tab.changes.value"
          :can-change="canChange"
          @set="(parameter, value) => stageSetting(tab, refOf(principal!), parameter, value)"
        />
      </CommonTabsContent>
      <CommonTabsContent value="privileges" class="flex min-h-0 flex-1 flex-col p-3">
        <ErrorBlock
          v-if="tab.scopeError.value"
          :error="tab.scopeError.value"
          :title="t('users.error.privileges')"
        />
        <section
          v-if="!tab.scopeError.value && principal && payload.mode === 'byAccount' && tab.grants.value"
          class="mb-4"
          :aria-label="t('users.can.title')"
          data-testid="users.can"
        >
          <h3 class="text-text-3 mb-2 text-xs font-medium tracking-wide uppercase">
            {{ t('users.can.title') }}
          </h3>
          <ul v-if="can.length > 0 || cannot.length > 0" class="m-0 flex list-none flex-col gap-2.5 p-0">
            <li
              v-for="line in can"
              :key="line.key"
              class="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1"
              data-testid="users.can.line"
            >
              <CommonIconTile :size="30" tone="success" class="row-span-2"
                ><Check aria-hidden="true"
              /></CommonIconTile>
              <span class="text-sm font-medium" translate="no">{{ line.words }}</span>
              <span
                ><CommonChip mono translate="no">{{ line.privileges }}</CommonChip></span
              >
            </li>
            <li
              v-for="key in cannot"
              :key="key"
              class="grid grid-cols-[auto_1fr] items-center gap-x-3"
              data-testid="users.cannot.line"
            >
              <CommonIconTile :size="30" tone="danger"><X aria-hidden="true" /></CommonIconTile>
              <span class="text-sm font-medium">{{ t(`users.cannot.${key}`) }}</span>
            </li>
          </ul>
          <p v-else class="text-text-2 text-sm">{{ t('users.can.none') }}</p>
        </section>
        <PrivilegeMatrix
          v-if="!tab.scopeError.value"
          :rows="rows"
          :ctx="ctx"
          :mode="payload.mode"
          :databases="tab.databases.value"
          :schemas="tab.schemas.value"
          :database="payload.database"
          :schema="payload.schema"
          :object-label="objectLabel"
          :can-change="canChange"
          :mac="mac"
          @toggle="onToggle"
          @option="onOption"
          @database="onDatabase"
          @schema="(name) => tab.setScope({ schema: name })"
          @by-account="tab.update({ mode: 'byAccount', object: null })"
          @open-object="openObject"
          @select-account="selectAccount"
          @escape="emit('back')"
        />
      </CommonTabsContent>
    </CommonTabs>
  </section>
</template>
