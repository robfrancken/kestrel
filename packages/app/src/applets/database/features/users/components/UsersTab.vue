<script setup lang="ts">
import type { DbPrincipal, PrincipalRef, SecurityTemplateSpec } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonDropdownMenuItem,
  CommonIconTile,
  CommonInput,
  CommonLabel,
  CommonPageHeader,
  CommonStatusLine,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { Users } from '@lucide/vue';
import { computed, onMounted, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { visibleControls } from '#app/shared/controls';
import type { TabOf } from '#app/shell/types';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShell } from '#app/shell/use-shell';
import { principalKey, unstage } from '../composables/changes';
import { stageCreate, stageDropOf, stagePassword } from '../composables/edits';
import { stageTemplate } from '../composables/templates';
import { accessOf, accountLabel } from '../composables/format';
import { refOf, type AccountFilter, type UsersPayload } from '../composables/tab';
import { usersTab } from '../stores/users';
import ChangesTray from './ChangesTray.vue';
import DropDialog from './DropDialog.vue';
import NewPrincipalDialog from './NewPrincipalDialog.vue';
import PasswordDialog from './PasswordDialog.vue';
import PrincipalDetail from './PrincipalDetail.vue';
import PrincipalList from './PrincipalList.vue';
import ReviewDialog from './ReviewDialog.vue';
import TemplateDialog from './TemplateDialog.vue';

// The Users & roles tab (WP 5.11 plan §2.9; UI-15, board NebUsers): the page header (the connection, "Users and
// privileges", how many accounts and staged changes, Add an account, and Review N changes as the main button while
// there are some; Add a role, From a template… and Refresh in its ··· menu), a quiet line of search and filters, the
// lines that say what the list leaves out, then the account list and the selected account's detail, and the tray of staged changes. Its state lives in stores/users.ts, so it
// survives the tab going off screen; its staged passwords live in that state's secret box only.

const props = defineProps<{ tab: TabOf<UsersPayload> }>();
const shell = useShell();
const connections = useConnectionsStore();
const { t } = useI18n();
const prefix = useId();
const users = usersTab({
  ctx: shell,
  tabId: props.tab.id,
  connectionId: props.tab.connectionId ?? '',
  payload: props.tab.payload,
});
const listArea = useTemplateRef<HTMLElement>('listArea');
const detailArea = useTemplateRef<HTMLElement>('detailArea');

const FILTERS: AccountFilter[] = ['all', 'users', 'roles'];
const mac = shell.platform.platform === 'darwin';
const payload = computed(() => users.payload.value);
const features = computed(() => shell.context.get('connection.capabilities')?.features ?? []);
const canChange = computed(() => features.value.includes('securityDdl'));
const security = computed(() => users.security());
const list = computed(() => users.principals.value);
const selectedKey = computed(() => (payload.value.selected ? principalKey(payload.value.selected) : null));
/** Each listed account's access in one word, from the chosen database's grants (UI-27, board NebUsers). */
const access = computed(
  () =>
    new Map(
      users.visible.value.flatMap((p) => {
        const word = accessOf(p, users.grants.value);
        return word ? [[principalKey(p), word] as const] : [];
      }),
    ),
);
const changed = computed(() => new Set(users.changes.value.flatMap((change) => change.principals)));
const roles = computed(() => (list.value?.items ?? []).filter((principal) => principal.kind === 'role'));
const dialog = computed(() => users.dialog.value);
/** Staged changes: Review is the main button only while there are some (UI-15). */
const staged = computed(() => users.changes.value.length);
const accounts = computed(() => list.value?.items.length ?? 0);
const connectionName = computed(() => connections.byId(users.connectionId)?.name ?? '');
const close = (): void => {
  users.dialog.value = null;
};
const show = (name: 'password' | 'drop'): void => {
  users.dialog.value = name;
};

function select(principal: DbPrincipal): void {
  users.select(refOf(principal));
}

function askDrop(principal: DbPrincipal): void {
  if (!canChange.value || principal.current) return;
  select(principal);
  users.dialog.value = 'drop';
}

/** Discard all: every staged change, for every account and database, goes. Asks first (UI clarity audit item 16). */
async function discardAll(): Promise<void> {
  const count = users.changes.value.length;
  const ok = await shell.dialogs.confirm({
    title: t('users.changes.discardTitle', { count }, count),
    message: t('users.changes.discardMessage'),
    confirmLabel: t('users.changes.discardConfirm', { count }, count),
    destructive: true,
  });
  if (ok) users.discard();
}

function focusList(): void {
  listArea.value?.querySelector<HTMLElement>('[role="listbox"]')?.focus();
}

function focusDetail(): void {
  detailArea.value?.querySelector<HTMLElement>('[role="tablist"] [aria-selected="true"]')?.focus();
}

function savePassword(value: string): void {
  const principal = users.selected.value;
  if (principal) stagePassword(users, refOf(principal), value);
  close();
}

function drop(options: { reassignTo?: string; dropOwned?: boolean }): void {
  const principal = users.selected.value;
  if (principal) stageDropOf(users, refOf(principal), options);
  close();
}

function create(kind: 'user' | 'role', account: { name: string; host?: string; password?: string }): void {
  stageCreate(users, kind, account);
  close();
}

const templates = computed(() => security.value?.templates ?? []);
// The template's scope is the privileges view's: its database and schema lists load when the dialog opens.
watch(
  () => dialog.value === 'template',
  (open) => {
    if (open && users.databases.value.length === 0) void users.loadScope();
  },
);

/** Stages a template: a preset for its new account, a bundle for the selected one. */
function fromTemplate(
  template: SecurityTemplateSpec,
  account: { name: string; host?: string; password?: string } | null,
): void {
  const target: PrincipalRef | null = account
    ? account.host === undefined
      ? { name: account.name }
      : { name: account.name, host: account.host }
    : users.selected.value && refOf(users.selected.value);
  if (target === null) return;
  const secretId = account?.password === undefined ? null : users.box.put(account.password);
  const { database, schema } = payload.value;
  users.setChanges(
    stageTemplate(
      users.changes.value,
      template,
      { scope: { database, schema }, account: target, secretId },
      security.value,
      users.box,
    ),
  );
  close();
}

onMounted(() => {
  if (!users.principals.value) void users.refresh();
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="users.tab">
    <CommonPageHeader :menu-label="t('users.toolbar.more')" class="px-6 pt-5 pb-3" data-testid="users.header">
      <template #lead>
        <CommonIconTile :size="44" applet="database"><Users aria-hidden="true" /></CommonIconTile>
      </template>
      <template #breadcrumb>
        <span translate="no">{{ connectionName }}</span>
      </template>
      <template #title>{{ t('users.header.title') }}</template>
      <template #status>
        <CommonStatusLine :tone="staged > 0 ? 'warning' : 'neutral'" data-testid="users.header.status">
          {{ t('users.header.accounts', { count: accounts }, accounts)
          }}<template v-if="staged > 0">{{
            ' · ' + t('users.header.staged', { count: staged }, staged)
          }}</template>
        </CommonStatusLine>
      </template>
      <template #actions>
        <CommonButton
          v-if="canChange"
          :variant="staged > 0 ? 'secondary' : 'default'"
          data-testid="users.toolbar.newUser"
          @click="users.dialog.value = 'newUser'"
          >{{ t('users.toolbar.newUser') }}</CommonButton
        >
        <CommonButton
          v-if="canChange && staged > 0"
          data-testid="users.toolbar.review"
          @click="users.dialog.value = 'review'"
          >{{ t('users.toolbar.review', { count: staged }, staged) }}</CommonButton
        >
      </template>
      <template #menu>
        <template v-if="canChange">
          <CommonDropdownMenuItem
            data-testid="users.toolbar.newRole"
            @select="users.dialog.value = 'newRole'"
            >{{ t('users.toolbar.newRole') }}</CommonDropdownMenuItem
          >
          <CommonDropdownMenuItem
            v-if="templates.length > 0"
            data-testid="users.toolbar.template"
            @select="users.dialog.value = 'template'"
            >{{ t('users.toolbar.template') }}</CommonDropdownMenuItem
          >
        </template>
        <CommonDropdownMenuItem
          :disabled="users.loading.value"
          data-testid="users.toolbar.refresh"
          @select="users.refresh()"
          >{{ t('users.toolbar.refresh') }}</CommonDropdownMenuItem
        >
      </template>
    </CommonPageHeader>
    <div class="border-line-faint flex flex-wrap items-center gap-3 border-b px-6 pb-3">
      <CommonInput
        v-model="users.search.value"
        class="h-8 w-56"
        :placeholder="t('users.toolbar.search')"
        :aria-label="t('users.toolbar.search')"
        data-testid="users.toolbar.search"
      />
      <CommonToggleGroup
        type="single"
        variant="outline"
        :model-value="payload.filter"
        :aria-label="t('users.toolbar.filter')"
        data-testid="users.toolbar.filter"
        @update:model-value="
          (value) =>
            FILTERS.includes(value as AccountFilter) && users.update({ filter: value as AccountFilter })
        "
      >
        <CommonToggleGroupItem
          v-for="filter in FILTERS"
          :key="filter"
          :value="filter"
          class="px-3"
          :data-testid="`users.toolbar.filter.${filter}`"
          >{{ t(`users.toolbar.filter.${filter}`) }}</CommonToggleGroupItem
        >
      </CommonToggleGroup>
      <div class="flex items-center gap-1.5">
        <CommonCheckbox
          :id="`${prefix}-builtin`"
          :model-value="payload.showBuiltIn"
          data-testid="users.toolbar.builtIn"
          @update:model-value="(value) => users.update({ showBuiltIn: value === true })"
        />
        <CommonLabel :for="`${prefix}-builtin`" class="text-text-2 text-sm font-normal">{{
          t('users.toolbar.builtIn')
        }}</CommonLabel>
      </div>
    </div>

    <p
      v-if="list?.limitedBy"
      class="text-text-2 border-line border-b px-3 py-1.5 text-xs"
      role="note"
      data-testid="users.list.limited"
    >
      {{ t('users.list.limited', { privilege: visibleControls(list.limitedBy) }) }}
    </p>
    <p
      v-if="list?.truncated"
      class="text-text-2 border-line border-b px-3 py-1.5 text-xs"
      role="note"
      data-testid="users.list.truncated"
    >
      {{ t('users.list.truncated', { count: list.items.length }) }}
    </p>
    <p
      v-if="!canChange"
      class="text-text-2 border-line border-b px-3 py-1.5 text-xs"
      role="note"
      data-testid="users.list.readOnly"
    >
      {{ t('users.list.listsOnly') }}
    </p>
    <div v-if="users.error.value" class="grid gap-2 p-3">
      <ErrorBlock :error="users.error.value" :title="t('users.error.list')" />
      <div>
        <CommonButton size="sm" data-testid="users.error.retry" @click="users.refresh()">{{
          t('users.error.retry')
        }}</CommonButton>
      </div>
    </div>

    <div class="flex min-h-0 flex-1">
      <div ref="listArea" class="border-line flex min-h-0 w-72 shrink-0 flex-col border-r">
        <EmptyState
          v-if="list && users.visible.value.length === 0"
          :title="
            users.search.value.trim() !== ''
              ? t('users.empty.filtered', { query: users.search.value })
              : payload.filter === 'all' && payload.showBuiltIn
                ? t('users.empty.nothing')
                : t('users.empty.none')
          "
        >
          <CommonButton
            v-if="users.search.value.trim() !== ''"
            size="sm"
            data-testid="users.empty.action"
            @click="users.search.value = ''"
            >{{ t('users.empty.clearSearch') }}</CommonButton
          >
          <CommonButton
            v-else-if="payload.filter !== 'all' || !payload.showBuiltIn"
            size="sm"
            data-testid="users.empty.action"
            @click="users.update({ filter: 'all', showBuiltIn: true })"
            >{{ t('users.empty.showAll') }}</CommonButton
          >
        </EmptyState>
        <PrincipalList
          v-else-if="list"
          :principals="users.visible.value"
          :selected-key="selectedKey"
          :changed="changed"
          :access="access"
          :mac="mac"
          @select="select"
          @details="focusDetail"
          @drop="askDrop"
        />
      </div>
      <div ref="detailArea" class="flex min-h-0 min-w-0 flex-1 flex-col">
        <PrincipalDetail :tab="users" :mac="mac" @back="focusList" @dialog="show" />
      </div>
    </div>

    <ChangesTray
      v-if="users.changes.value.length > 0"
      :changes="users.changes.value"
      @remove="(id) => users.setChanges(unstage(users.changes.value, id, users.box))"
      @discard="discardAll"
    />

    <ReviewDialog :open="dialog === 'review'" :tab="users" @close="close" />
    <PasswordDialog
      :open="dialog === 'password'"
      :account="users.selected.value ? accountLabel(users.selected.value) : ''"
      @save="savePassword"
      @close="close"
    />
    <DropDialog
      :open="dialog === 'drop'"
      :principal="users.selected.value"
      :roles="roles"
      :drop-owned="security?.dropOwned === true"
      @drop="drop"
      @close="close"
    />
    <NewPrincipalDialog
      :open="dialog === 'newUser' || dialog === 'newRole'"
      :kind="dialog === 'newRole' ? 'role' : 'user'"
      :hosts="security?.hosts === true"
      @create="(account) => create(dialog === 'newRole' ? 'role' : 'user', account)"
      @close="close"
    />
    <TemplateDialog
      :open="dialog === 'template'"
      :templates="templates"
      :hosts="security?.hosts === true"
      :databases="users.databases.value"
      :schemas="users.schemas.value"
      :database="payload.database"
      :schema="payload.schema"
      :account="users.selected.value ? accountLabel(users.selected.value) : null"
      :server="connections.infos[users.connectionId] ?? null"
      @stage="fromTemplate"
      @database="(name) => users.setScope({ database: name, schema: null })"
      @schema="(name) => users.setScope({ schema: name })"
      @close="close"
    />
  </div>
</template>
