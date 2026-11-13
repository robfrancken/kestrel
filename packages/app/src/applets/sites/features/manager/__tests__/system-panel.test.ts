import { X509Certificate } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  mountSites,
  showSites,
  sidebarMenuItem,
  textOf,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// WP 13.16e (local sites Phase 3 plan §3.2, PR 9): the System integration panel on the mock's `sites` scenario, where
// `.test` names go through macOS's resolver file, the CA into the login keychain, and Linux's ports through a sysctl
// change with no way to ask for admin. Every change shows its exact steps first, as text; Turn on and Undo send the
// hash of the preview on screen, after the provision rung; the manual path shows the script with Copy, and Check
// records it; a plan that changed since its preview is shown again rather than applied; and Undo everything goes
// ports, CA, names.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

/** The params of each request the app sent for a core method. */
function watchParams(target: TestApp, method: string): unknown[] {
  const sent: unknown[] = [];
  const transport = target.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req' && message.method === method) sent.push(message.params);
    send(message);
  };
  return sent;
}

async function openPanel(target: TestApp): Promise<void> {
  await showSites(target);
  await sidebarMenuItem('sites.system.open');
  await waitFor('sites.system.panel');
  await until(() => byTestId('sites.system.testNames.state') !== null);
}

const state = (kind: string): string => byTestId(`sites.system.${kind}`)?.dataset['state'] ?? '';

/** Confirms the dialog, and the provision rung's prompt when it asks. */
async function confirm(): Promise<void> {
  await click('sites.system.dialog.confirm');
  await click('projects.confirm.run');
}

describe('the panel', () => {
  it('lists .test names, HTTPS and ports, each off, with how it would be done', async () => {
    app = await mountSites();
    await openPanel(app);
    for (const kind of ['testNames', 'caTrust', 'lowPorts']) expect(state(kind)).toBe('off');
    expect(textOf('sites.system.testNames')).toContain('macOS resolver file');
    expect(textOf('sites.system.caTrust')).toContain('login keychain');
    expect(textOf('sites.system.lowPorts.note.systemWide')).toContain('every program on this computer');
    expect(byTestId('sites.system.testNames.undo')).toBeNull();
    expect(byTestId('sites.system.undoAll')).toBeNull();
  });

  it('Preview shows the exact file and its contents as text, and changes nothing', async () => {
    app = await mountSites();
    const applied = watchParams(app, 'sites.system.apply');
    await openPanel(app);
    await click('sites.system.testNames.preview');
    await waitFor('sites.system.dialog');
    const step = await waitFor('sites.system.dialog.step.0');
    expect(step.textContent).toContain('/etc/resolver/test');
    expect(step.textContent).toContain('nameserver 127.0.0.1');
    expect(step.textContent).toContain('as administrator');
    expect(step.querySelector('script, a, b, img')).toBeNull();
    expect(byTestId('sites.system.dialog.confirm')).toBeNull();
    await click('sites.system.dialog.cancel');
    await until(() => byTestId('sites.system.dialog') === null);
    expect(applied).toEqual([]);
    expect(state('testNames')).toBe('off');
  });

  it('Turn on sends the hash of the preview shown, after the provision rung, and Undo turns it off', async () => {
    app = await mountSites();
    const previewed = watchParams(app, 'sites.system.preview');
    const applied = watchParams(app, 'sites.system.apply');
    const undone = watchParams(app, 'sites.system.undo');
    await openPanel(app);
    await click('sites.system.caTrust.apply');
    await waitFor('sites.system.dialog.step.1');
    expect(textOf('sites.system.dialog.step.1')).toContain(
      'security add-trusted-cert -r trustRoot -p ssl -k /Users/dev/Library/Keychains/login.keychain-db',
    );
    expect(previewed).toEqual([{ kind: 'caTrust' }]);
    await confirm();
    await until(() => state('caTrust') === 'on');
    expect(applied).toHaveLength(1);
    const sent = applied[0] as { kind: string; previewHash: string };
    expect(sent.kind).toBe('caTrust');
    expect(sent.previewHash).toMatch(/^[0-9a-f]{64}$/);
    await click('sites.system.caTrust.undo');
    await waitFor('sites.system.dialog.step.0');
    expect(previewed.at(-1)).toEqual({ kind: 'caTrust', undo: true });
    await confirm();
    await until(() => state('caTrust') === 'off');
    expect(undone).toHaveLength(1);
  });

  it('names the certificate by its SHA-256 and SHA-1 before trusting it, and once on, says a removal by hand goes unseen', async () => {
    app = await mountSites();
    await openPanel(app);
    await click('sites.system.caTrust.apply');
    const written = await waitFor('sites.system.dialog.step.0');
    const root = new X509Certificate(written.querySelector('pre')?.textContent ?? '');
    const hex = (colons: string) => colons.replaceAll(':', '');
    const sha1 = (hex(root.fingerprint).match(/.{8}/g) ?? []).join(' ');
    const sha256 = (hex(root.fingerprint256).slice(0, 16).match(/.{4}/g) ?? []).join(' ');
    await until(() => byTestId('sites.system.dialog.certificate') !== null);
    expect(textOf('sites.system.dialog.certificate')).toContain(`SHA-256 ${sha256}`);
    expect(textOf('sites.system.dialog.certificate')).toContain(`SHA-1 ${sha1}`);

    await confirm();
    await until(() => state('caTrust') === 'on');
    expect(textOf('sites.system.caTrust')).toContain(`SHA-256 ${sha256}`);
    expect(textOf('sites.system.caTrust.note.handRemoval')).toContain('won’t notice');
    expect(textOf('sites.system.caTrust.state')).toBe('On');
  });

  it('shows the script to run by hand, with Copy, where it can’t ask for admin; Check records it', async () => {
    app = await mountSites();
    const applied = watchParams(app, 'sites.system.apply');
    const checked = watchParams(app, 'sites.system.check');
    await openPanel(app);
    await click('sites.system.lowPorts.apply');
    await waitFor('sites.system.dialog.lowPorts.manual');
    expect(textOf('sites.system.dialog.lowPorts.manual')).toContain('sudo');
    expect(textOf('sites.system.dialog.lowPorts.script')).toContain(
      'sysctl -w net.ipv4.ip_unprivileged_port_start=80',
    );
    expect(byTestId('sites.system.dialog.confirm')).toBeNull();
    const copied = vi.spyOn(app.shell.platform.clipboard, 'writeText').mockResolvedValue(undefined);
    await click('sites.system.manual.copy');
    expect(copied).toHaveBeenCalledWith(expect.stringContaining('#!/bin/sh'));
    await click('sites.system.dialog.cancel');
    await click('sites.system.lowPorts.check');
    await until(() => state('lowPorts') === 'on');
    expect(checked).toHaveLength(1);
    expect(applied).toEqual([]);
  });

  it('shows a plan that changed since its preview again, instead of applying it', async () => {
    app = await mountSites();
    await openPanel(app);
    await click('sites.system.testNames.apply');
    await waitFor('sites.system.dialog.step.0');
    expect(textOf('sites.system.dialog.step.0')).toContain('port 15353');
    await app.shell.core.client.settings.set({ key: 'sites.dnsPort', value: 15354 });
    await click('sites.system.dialog.confirm');
    await waitFor('sites.system.dialog.changed');
    expect(textOf('sites.system.dialog.step.0')).toContain('port 15354');
    expect(state('testNames')).toBe('off');
    await confirm();
    await until(() => state('testNames') === 'on');
  });

  it('Undo everything undoes each change in reverse order', async () => {
    app = await mountSites();
    const undone = watchParams(app, 'sites.system.undo');
    await openPanel(app);
    for (const kind of ['testNames', 'caTrust']) {
      await click(`sites.system.${kind}.apply`);
      await waitFor('sites.system.dialog.step.0');
      await confirm();
      await until(() => state(kind) === 'on');
    }
    await click('sites.system.undoAll');
    await waitFor('sites.system.dialog.caTrust');
    await waitFor('sites.system.dialog.testNames');
    await click('sites.system.dialog.confirm');
    await click('projects.confirm.run');
    // The second undo is asked only once the first is done: each has its own prompt.
    await until(() => undone.length === 2);
    await click('projects.confirm.run');
    await until(() => state('caTrust') === 'off' && state('testNames') === 'off');
    expect(undone.map((params) => (params as { kind: string }).kind)).toEqual(['caTrust', 'testNames']);
  });
});

describe('the .test DNS port setting', () => {
  /** Opens Settings at the sites section, opens its More fold, and commits a new port, as the number control does on change. */
  async function changePort(target: TestApp, port: number): Promise<void> {
    await target.shell.commands.execute('settings.open', { section: 'sites' });
    // Settings v2 (board SetOutpost): the ports fold under More.
    if (byTestId('settings.setting.sites.dnsPort.control') === null)
      (await waitFor('settings.section.sites.more.toggle', 10_000)).click();
    const input = await waitFor('settings.setting.sites.dnsPort.control', 10_000);
    if (!(input instanceof HTMLInputElement)) throw new Error('not an input');
    input.value = String(port);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  it('says to turn off .test names first while it is on, and keeps the port', async () => {
    app = await mountSites();
    await openPanel(app);
    await click('sites.system.testNames.apply');
    await waitFor('sites.system.dialog.step.0');
    await confirm();
    await until(() => state('testNames') === 'on');
    await changePort(app, 15354);
    const error = await waitFor('settings.setting.sites.dnsPort.error');
    expect(error.textContent).toBe(
      'Turn off .test names in System integration first, then change the port and turn it on again.',
    );
    expect(app.shell.settings.settings['sites.dnsPort']).toBe(15353);
  });

  it('changes while .test names is off', async () => {
    app = await mountSites();
    await changePort(app, 15354);
    await until(() => app?.shell.settings.settings['sites.dnsPort'] === 15354);
    expect(byTestId('settings.setting.sites.dnsPort.error')).toBeNull();
  });
});
