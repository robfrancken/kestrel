import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import type { PrivilegeGrant } from '@suite/contracts';

import { cellKey, membershipKey, principalKey } from '../composables/changes';
import { stageCreate, stageMembership, stagePassword } from '../composables/edits';
import type { UsersTab } from '../composables/tab';
import { disposeUsersTabs } from '../stores/users';
import { byTestId, CONNECTION_IDS, mountUsers, one, openUsers, settle, stubConfirm, until } from './helpers';
import { inert } from '#app/shell/__tests__/tooltip';

// Passwords and review (WP 5.11 plan §2.6 and §2.9): a password lives only in the tab's secret box, never in the saved
// payload, the store, the tray or the page; the review shows the exact statements with the password as <password>;
// Apply goes through the safety feature's confirmation under origin `admin`; a refusal says what the core said.

const PASSWORD = 'Tr0ub4dor&3-horse';
let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  disposeUsersTabs();
  vi.restoreAllMocks();
});

/** The review dialog has its statements and an enabled Apply. */
const reviewReady = (): boolean =>
  (byTestId('users.review.statements')[0]?.textContent ?? '') !== '' &&
  byTestId('users.review.apply')[0]?.hasAttribute('disabled') === false;

async function setPasswordThroughTheDialog(tab: UsersTab): Promise<void> {
  tab.select({ name: 'shop_app' });
  await settle(10);
  one('users.attributes.setPassword').click();
  await until(() => byTestId('users.password.value').length > 0);
  for (const id of ['users.password.value', 'users.password.confirm']) {
    const input = one(id) as HTMLInputElement;
    input.value = PASSWORD;
    input.dispatchEvent(new Event('input'));
  }
  await flushPromises();
  one('users.password.save').click();
  await flushPromises();
}

describe('a new password', () => {
  it('stays in the secret box: never in the payload, the store, the tray, the page or a message to the core', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    const sent = vi.spyOn(app.transport(), 'send');
    await setPasswordThroughTheDialog(tab);
    // The workspace saves the tab's payload: make it save now.
    tab.update({ view: 'membership' });
    await flushPromises();
    window.dispatchEvent(new Event('pagehide'));
    await settle(10);
    expect(JSON.stringify(sent.mock.calls)).toContain('workspace.save');
    expect(JSON.stringify(sent.mock.calls)).not.toContain(PASSWORD);
    expect(tab.changes.value.map((change) => change.op.kind)).toEqual(['setPassword']);
    expect(tab.box.size).toBe(1);
    const saved = app.shell.tabs.find((found) => found.id === tab.tabId)?.payload;
    for (const seen of [saved, tab.payload.value, tab.changes.value, tab.box, document.body.innerHTML])
      expect(JSON.stringify(seen)).not.toContain(PASSWORD);
    expect(one('users.changes.row').textContent).toContain('Set a new password for shop_app');
    // The file's first test: it pays the users tab's first mount (the feature's modules load cold) on top of the
    // password dialog's round trip, about 5 s in the whole file on a loaded machine; the checks stay as they are.
  }, 15_000);
});

describe('review and apply', () => {
  it('shows the statements with the password masked, and applies once confirmed on production', async () => {
    app = await mountUsers();
    const asked = stubConfirm(app, true);
    const tab = await openUsers(app);
    stagePassword(tab, { name: 'shop_app' }, PASSWORD);
    tab.dialog.value = 'review';
    await until(reviewReady);
    expect(one('users.review.statements').textContent).toContain('<password>');
    expect(document.body.innerHTML).not.toContain(PASSWORD);
    one('users.review.apply').click();
    await until(() => tab.changes.value.length === 0);
    expect(asked).toEqual([expect.objectContaining({ origin: 'admin', action: 'Apply 1 statement' })]);
    expect(tab.box.size).toBe(0);
    // A fresh users tab plus the review's and the apply's round trips: past 5 s on a loaded machine (daily run of
    // 2026-11-14), as the first test; the checks stay as they are.
  }, 15_000);

  it('asks for the typed name before a revoke on production', async () => {
    app = await mountUsers();
    const asked = stubConfirm(app, true);
    const tab = await openUsers(app);
    const grant: PrivilegeGrant = {
      principal: { name: 'shop_app' },
      privilege: 'INSERT',
      grantable: false,
      grantor: null,
      object: {
        kind: 'object',
        ref: {
          connectionId: CONNECTION_IDS.prodEu,
          database: 'shop',
          schema: 'public',
          name: 'orders',
          kind: 'table',
        },
      },
    };
    tab.setChanges([
      {
        id: 'c1',
        key: cellKey(grant.principal, grant.object, grant.privilege),
        principals: [principalKey(grant.principal)],
        op: { kind: 'revoke', grants: [grant] },
        secretId: null,
      },
    ]);
    tab.dialog.value = 'review';
    await until(reviewReady);
    one('users.review.apply').click();
    await until(() => tab.changes.value.length === 0);
    expect(asked).toEqual([
      expect.objectContaining({ origin: 'admin', requireTypedName: true, action: 'Apply 1 statement' }),
    ]);
  });

  it('keeps the dialog after a failure part-way, says what stayed applied, and takes it off the tray', async () => {
    app = await mountUsers(CONNECTION_IDS.devMaria);
    stubConfirm(app, true);
    const tab = await openUsers(app);
    stageCreate(tab, 'role', { name: 'auditor' });
    // MariaDB commits each account statement: the create stays when the grant of a missing role fails.
    stageMembership(tab, { name: 'ghost' }, { name: 'shop_app', host: '%' }, { grant: {} });
    tab.dialog.value = 'review';
    await until(reviewReady);
    one('users.review.apply').click();
    await until(() => byTestId('users.review.failure').length > 0);
    expect(one('users.review.failure').textContent).toContain('1 of 2 statements stayed applied.');
    expect(tab.changes.value.map((change) => change.op.kind)).toEqual(['grantRole']);
    expect(byTestId('users.review.dialog')).toHaveLength(1);
  });

  it('can’t apply on a read-only connection', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    stagePassword(tab, { name: 'shop_app' }, PASSWORD);
    app.shell.context.set('safety.level', 'readOnly');
    tab.dialog.value = 'review';
    await until(() => (byTestId('users.review.statements')[0]?.textContent ?? '') !== '');
    expect(inert('users.review.apply')).toBe(true);
    expect(one('users.review.disabledReason').textContent?.trim()).toBe('This connection is read-only');
    app.shell.context.set('safety.level', null);
    await until(() => byTestId('users.review.disabledReason').length === 0);
    expect(inert('users.review.apply')).toBe(false);
  });

  it('says there are no statements to apply when nothing staged makes one, instead of waiting', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.dialog.value = 'review';
    await until(() => byTestId('users.review.dialog').length > 0);
    await settle(10);
    expect(one('users.review.disabledReason').textContent?.trim()).toBe('No statements to apply');
    expect(inert('users.review.apply')).toBe(true);
  });

  it('applies nothing when the confirmation is cancelled', async () => {
    app = await mountUsers();
    stubConfirm(app, false);
    const tab = await openUsers(app);
    stagePassword(tab, { name: 'shop_app' }, PASSWORD);
    tab.dialog.value = 'review';
    await until(reviewReady);
    one('users.review.apply').click();
    await settle(50);
    expect(tab.changes.value).toHaveLength(1);
    expect(tab.box.size).toBe(1);
  });

  it('heads a copied script with a note when a password is masked', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    const writes = vi.spyOn(app.shell.platform.clipboard, 'writeText').mockResolvedValue();
    stagePassword(tab, { name: 'shop_app' }, PASSWORD);
    tab.dialog.value = 'review';
    await until(reviewReady);
    one('users.review.copy').click();
    await flushPromises();
    expect(writes.mock.calls[0]?.[0]).toMatch(
      /^-- Passwords are masked as <password>\. Replace them before running this script\.\n/,
    );
    expect(writes.mock.calls[0]?.[0]).not.toContain(PASSWORD);
  });

  it('says why the core refuses: a lock-out of the connection’s own account', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    const role = { name: 'readers' };
    const member = { name: 'shop_ro' };
    tab.setChanges([
      {
        id: 'c1',
        key: membershipKey(role, member),
        principals: [principalKey(member)],
        op: { kind: 'revokeRole', role, member },
        secretId: null,
      },
    ]);
    tab.dialog.value = 'review';
    await until(() => byTestId('users.review.refusal').length > 0);
    expect(one('users.review.refusal').textContent).toContain("lock this connection's own account out");
  });
});
