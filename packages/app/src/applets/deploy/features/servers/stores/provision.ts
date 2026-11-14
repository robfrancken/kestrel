import {
  toSuiteError,
  type ProvisionCheck,
  type ProvisionContext,
  type ProvisionModuleId,
  type ProvisionPlan,
  type ProvisionProfile,
  type ServerAuditFinding,
  type SshPublicKeyIssue,
  type SuiteError,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';

import { modulePatch, type FixPatch } from '../composables/audit';
import { attempt, servers } from '../composables/context';
import {
  draftOf,
  keyToAdd,
  profileOf,
  withPhp,
  type ProfileDraft,
  type ProfileField,
} from '../composables/provision';
import { useProvisionRunsStore } from './runs';

// The Provision tab (deploy Phase 3 plan §3.1, §3.3, §3.8): deploy.provision.check when the tab first shows (read-only:
// the preconditions, the login's public keys, the profile the Server records and a suggestion), the form, and the plan.
// Plan checks the form with the contract's schema first, so a pasted key with options never reaches the core. The plan
// lives while the tab shows it: Discard, or leaving the Server, drops it on the core, and the form stays as it was.
// Provision sends the hash of the plan on screen, the `provision` rung asks, and the run then shows in the tab; a
// PREVIEW_REQUIRED answer, or a plan past its 15 minutes, swaps Provision for Plan again. A run that stopped plans its
// profile again from the run view. Nothing here starts a job by itself. The Audit tab's Fix (deploy Phase 4 plan §3.3)
// sets the finding's fields in the form, once it is there, and names the finding above it; the user plans as ever.
// A Server linked to Project environments plans in the one chosen (WP 15.19), else in its own tag: the plan's hash
// covers that context, so a plan for another choice is another plan, approved again.

/** A finding's fix from the Audit tab: the fields it sets in the form. */
export interface AuditFix {
  finding: ServerAuditFinding;
  patch: FixPatch;
}

export const useProvisionStore = defineStore('deploy.server.provision', () => {
  const serverId = shallowRef<string | null>(null);
  const check = shallowRef<ProvisionCheck | null>(null);
  const checking = shallowRef(false);
  /** Why the last check failed (no connection, say); the tab offers Check again. */
  const checkError = shallowRef<SuiteError | null>(null);
  /** The form, edited in place. It stays while the plan shows, so Discard returns to it. */
  const draft = ref<ProfileDraft | null>(null);
  /** The first field Plan found wrong. */
  const invalid = shallowRef<ProfileField | null>(null);
  /** The key line being pasted, and why the last one couldn't join the list. */
  const paste = shallowRef('');
  const keyIssue = shallowRef<SshPublicKeyIssue | 'tooMany' | null>(null);
  const plan = shallowRef<ProvisionPlan | null>(null);
  /** The linked Project environment the plan is for; null: the Server's own tag. */
  const context = shallowRef<ProvisionContext | null>(null);
  /** The core no longer holds the plan the user saw: Plan again takes Provision's place. */
  const stale = shallowRef(false);
  const busy = shallowRef(false);
  /** The profile the plan on screen was made from, for Plan again. */
  let planned: ProvisionProfile | null = null;
  /** The audit finding whose fix the form shows, and the fields still to set once the check made the form. */
  const fromAudit = shallowRef<ServerAuditFinding | null>(null);
  /** The module a finding's Fix in {applet.monitor} names (deploy.openServer's `fix`), shown above the form. */
  const fromMonitor = shallowRef<ProvisionModuleId | null>(null);
  let pending: FixPatch | null = null;

  const shows = (id: string): boolean => serverId.value === id;

  async function load(id: string): Promise<void> {
    checking.value = true;
    try {
      const read = await servers().core.deploy.provision.check({ serverId: id });
      const form = await draftOf(read);
      if (shows(id)) [check.value, checkError.value, draft.value] = [read, null, form];
      if (shows(id)) setPending();
    } catch (error) {
      if (shows(id)) checkError.value = toSuiteError(error);
    } finally {
      if (shows(id)) checking.value = false;
    }
  }

  /** Checks the Server once per visit: the form and a plan survive switching sub-tabs. */
  async function show(id: string): Promise<void> {
    if (shows(id)) return;
    hide();
    serverId.value = id;
    await load(id);
  }

  function setPending(): void {
    if (draft.value === null || pending === null) return;
    Object.assign(draft.value, pending);
    pending = null;
  }

  /** The Audit tab's Fix: the form, with `found`'s fields set. A plan on screen goes; nothing is planned or applied. */
  function fix(id: string, found: AuditFix): void {
    if (!shows(id)) void show(id);
    discard();
    [fromAudit.value, fromMonitor.value] = [found.finding, null];
    pending = { ...pending, ...found.patch };
    setPending();
  }

  /** A finding's Fix in {applet.monitor}: the form, with `module`'s fields set, as the Audit tab's Fix does. */
  function fixModule(id: string, module: ProvisionModuleId): void {
    if (!shows(id)) void show(id);
    discard();
    [fromAudit.value, fromMonitor.value] = [null, module];
    pending = { ...pending, ...modulePatch(module) };
    setPending();
  }

  async function recheck(): Promise<void> {
    if (serverId.value !== null && !checking.value) await load(serverId.value);
  }

  function togglePhp(version: string, on: boolean): void {
    if (draft.value) Object.assign(draft.value, withPhp(draft.value, version, on));
  }

  /** Adds the pasted key to the list, chosen; false when the contract's rules refuse it (`keyIssue` says why). */
  async function addKey(): Promise<boolean> {
    const form = draft.value;
    if (!form) return false;
    const added = await keyToAdd(form.keys, paste.value);
    if ('issue' in added) {
      keyIssue.value = added.issue;
      return false;
    }
    if ('row' in added) form.keys.push(added.row);
    else form.keys[added.existing]!.chosen = true;
    [paste.value, keyIssue.value] = ['', null];
    return true;
  }

  async function planProfile(id: string, profile: ProvisionProfile): Promise<void> {
    busy.value = true;
    const made = await attempt('deploy.provision.error.plan', () =>
      servers().core.deploy.provision.plan({
        serverId: id,
        profile,
        ...(context.value === null ? {} : { context: context.value }),
      }),
    );
    if (!shows(id)) {
      drop(made ?? null);
      return;
    }
    busy.value = false;
    if (!made) return;
    drop(plan.value);
    [plan.value, planned, stale.value] = [made, profile, false];
  }

  /** Plan: a key still in the paste box joins first, then the form is read with the contract's schema. */
  async function submit(): Promise<void> {
    const id = serverId.value;
    if (id === null || !draft.value || busy.value) return;
    if (paste.value.trim() !== '' && !(await addKey())) return;
    const read = profileOf(draft.value);
    invalid.value = 'field' in read ? read.field : null;
    if ('profile' in read) await planProfile(id, read.profile);
  }

  async function again(): Promise<void> {
    if (serverId.value !== null && planned !== null) await planProfile(serverId.value, planned);
  }

  /** Plans a profile as it is (a run's, after it stopped): the plan shows instead of the form. */
  async function planFrom(profile: ProvisionProfile): Promise<void> {
    if (serverId.value !== null && !busy.value) await planProfile(serverId.value, profile);
  }

  async function apply(): Promise<void> {
    const shown = plan.value;
    if (!shown || busy.value || stale.value) return;
    busy.value = true;
    const started = await attempt(
      'deploy.provision.error.apply',
      () => servers().core.deploy.provision.apply({ planId: shown.planId, hash: shown.hash }),
      (error) => {
        if (error.code !== 'PREVIEW_REQUIRED') return false;
        stale.value = true;
        return true;
      },
    );
    busy.value = false;
    if (!started || plan.value !== shown) return;
    // The core used the plan up: nothing to discard.
    [plan.value, planned] = [null, null];
    await useProvisionRunsStore().open(started.provisionId);
  }

  const drop = (old: ProvisionPlan | null): void => {
    if (old)
      void servers()
        .core.deploy.provision.discard({ planId: old.planId })
        .catch(() => undefined);
  };

  /** Drops the plan on the core too, and returns to the form. */
  function discard(): void {
    drop(plan.value);
    [plan.value, planned, stale.value] = [null, null, false];
  }

  /** Leaving the Server: its plan goes, and the next visit checks it again. */
  function hide(): void {
    discard();
    serverId.value = null;
    [check.value, checkError.value, draft.value, invalid.value] = [null, null, null, null];
    [paste.value, keyIssue.value, checking.value, busy.value] = ['', null, false, false];
    [fromAudit.value, fromMonitor.value, pending, context.value] = [null, null, null, null];
  }

  return {
    serverId,
    check,
    checking,
    checkError,
    draft,
    invalid,
    paste,
    keyIssue,
    plan,
    context,
    stale,
    busy,
    fromAudit,
    fromMonitor,
    show,
    recheck,
    togglePhp,
    addKey,
    submit,
    again,
    planFrom,
    apply,
    discard,
    fix,
    fixModule,
    hide,
  };
});
