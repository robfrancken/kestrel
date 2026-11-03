<script setup lang="ts">
import type { DbPrincipal, PrincipalRef, SecurityCapabilities } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, shallowRef, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { membershipKey, type StagedChange } from '../composables/changes';
import { accountLabel } from '../composables/format';
import { refOf } from '../composables/tab';

// An account's memberships (WP 5.11 plan §2.9): the roles it belongs to, each with the ADMIN, INHERIT and SET options
// the server has (the descriptor's `membership`), Add role and Remove; for a role, the accounts that belong to it.
// What a staged change will do shows on its row; the tray lists it and can take it back.

type Options = { admin?: boolean; inherit?: boolean; set?: boolean };
type Option = keyof Options;

const props = defineProps<{
  principal: DbPrincipal;
  principals: DbPrincipal[];
  membership: SecurityCapabilities['membership'];
  changes: StagedChange[];
  canChange: boolean;
}>();
const emit = defineEmits<{
  options: [role: PrincipalRef, options: Options];
  add: [role: PrincipalRef];
  remove: [role: PrincipalRef, member: PrincipalRef];
}>();
const { t } = useI18n();
const prefix = useId();

const OPTIONS = computed(() =>
  (['admin', 'inherit', 'set'] as const).filter((option) => props.membership[option]),
);
const self = computed(() => refOf(props.principal));
const roleRef = (name: string): PrincipalRef => {
  const found = props.principals.find((principal) => principal.name === name && principal.kind === 'role');
  return found ? refOf(found) : { name };
};
const staged = (role: PrincipalRef, member: PrincipalRef) =>
  props.changes.find((change) => change.key === membershipKey(role, member))?.op;

const rows = computed(() =>
  props.principal.memberOf.map((membership) => {
    const role = roleRef(membership.role);
    const change = staged(role, self.value);
    const options: Options = {
      admin: membership.admin,
      inherit: membership.inherit ?? undefined,
      set: membership.set ?? undefined,
    };
    if (change?.kind === 'grantRole')
      for (const option of OPTIONS.value) if (change[option] !== undefined) options[option] = change[option];
    return { role, options, removing: change?.kind === 'revokeRole' };
  }),
);
const members = computed(() =>
  props.principal.kind !== 'role'
    ? []
    : props.principals
        .filter((principal) =>
          principal.memberOf.some((membership) => membership.role === props.principal.name),
        )
        .map((principal) => {
          const member = refOf(principal);
          return { member, removing: staged(self.value, member)?.kind === 'revokeRole' };
        }),
);
const candidates = computed(() =>
  props.principals.filter(
    (principal) =>
      principal.kind === 'role' &&
      principal.name !== props.principal.name &&
      !props.principal.memberOf.some((membership) => membership.role === principal.name),
  ),
);
const adding = shallowRef('');
// UI clarity: why Add role is disabled, or null when it isn't.
const addBlocked = computed(() => (adding.value === '' ? t('users.blocked.chooseRole') : null));

function toggle(role: PrincipalRef, options: Options, option: Option, value: boolean): void {
  const next: Options = {};
  for (const known of OPTIONS.value) next[known] = known === option ? value : options[known];
  emit('options', role, next);
}

function add(): void {
  const found = candidates.value.find((principal) => accountLabel(principal) === adding.value);
  if (found) emit('add', refOf(found));
  adding.value = '';
}
</script>

<template>
  <div class="grid gap-4" data-testid="users.membership">
    <section class="grid gap-2">
      <h3 class="text-text-2 text-xs font-medium">{{ t('users.membership.memberOf') }}</h3>
      <p v-if="rows.length === 0" class="text-text-2 text-sm">{{ t('users.membership.none') }}</p>
      <ul class="grid gap-1.5">
        <li
          v-for="row in rows"
          :key="row.role.name"
          class="border-line flex flex-wrap items-center gap-3 rounded-md border px-2 py-1.5"
          data-testid="users.membership.row"
        >
          <span class="min-w-0 flex-1 truncate text-sm" dir="ltr" style="unicode-bidi: isolate">{{
            accountLabel(row.role)
          }}</span>
          <StatusPill v-if="row.removing" tone="warning" :label="t('users.membership.removing')" />
          <div v-for="option in OPTIONS" :key="option" class="flex items-center gap-1.5">
            <CommonCheckbox
              :id="`${prefix}-${row.role.name}-${option}`"
              :model-value="row.options[option] === true"
              :disabled="!canChange || row.removing"
              :data-testid="`users.membership.${option}`"
              @update:model-value="(value) => toggle(row.role, row.options, option, value === true)"
            />
            <CommonLabel :for="`${prefix}-${row.role.name}-${option}`" class="text-xs">{{
              t(`users.membership.option.${option}`)
            }}</CommonLabel>
          </div>
          <CommonButton
            v-if="canChange && !row.removing"
            size="sm"
            variant="ghost"
            data-testid="users.membership.remove"
            @click="emit('remove', row.role, self)"
            >{{ t('users.membership.remove') }}</CommonButton
          >
        </li>
      </ul>
      <div v-if="canChange && candidates.length > 0" class="flex items-center gap-2">
        <CommonLabel :for="`${prefix}-add`" class="sr-only">{{ t('users.membership.addLabel') }}</CommonLabel>
        <CommonNativeSelect
          :id="`${prefix}-add`"
          v-model="adding"
          class="h-8 w-56 py-1"
          data-testid="users.membership.role"
        >
          <CommonNativeSelectOption value="">{{ t('users.membership.choose') }}</CommonNativeSelectOption>
          <CommonNativeSelectOption
            v-for="role in candidates"
            :key="accountLabel(role)"
            :value="accountLabel(role)"
            >{{ accountLabel(role) }}</CommonNativeSelectOption
          >
        </CommonNativeSelect>
        <CommonButton
          size="sm"
          :disabled="addBlocked !== null"
          data-testid="users.membership.add"
          @click="add"
          >{{ t('users.membership.add') }}</CommonButton
        >
        <span v-if="addBlocked" class="text-text-2 text-xs" data-testid="users.membership.add.reason">{{
          addBlocked
        }}</span>
      </div>
    </section>
    <section v-if="principal.kind === 'role'" class="grid gap-2">
      <h3 class="text-text-2 text-xs font-medium">{{ t('users.membership.members') }}</h3>
      <p v-if="members.length === 0" class="text-text-2 text-sm">{{ t('users.membership.noMembers') }}</p>
      <ul class="grid gap-1.5">
        <li
          v-for="entry in members"
          :key="accountLabel(entry.member)"
          class="flex items-center gap-2 text-sm"
          data-testid="users.membership.member"
        >
          <span class="min-w-0 flex-1 truncate" dir="ltr" style="unicode-bidi: isolate">{{
            accountLabel(entry.member)
          }}</span>
          <StatusPill v-if="entry.removing" tone="warning" :label="t('users.membership.removing')" />
          <CommonButton
            v-else-if="canChange"
            size="sm"
            variant="ghost"
            data-testid="users.membership.removeMember"
            @click="emit('remove', self, entry.member)"
            >{{ t('users.membership.remove') }}</CommonButton
          >
        </li>
      </ul>
    </section>
  </div>
</template>
