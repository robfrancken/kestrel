import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  click,
  mountConnections,
  openMore,
  settle,
  type,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';

// WP 1.11 scope item 2 (URL paste), acceptance criterion 2 and Review Focus 4.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const URL = 'postgresql://u:p@db.example.com:6543/app?sslmode=verify-full';

const input = (id: string): HTMLInputElement => {
  const el = byTestId(id);
  if (!el) throw new Error(`No ${id}`);
  return el as HTMLInputElement;
};

async function openNew(): Promise<void> {
  await click('connections.welcome.new');
  await waitFor('connections.form.body');
}

function paste(el: HTMLElement, text: string): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.assign(event, { clipboardData: { getData: () => text } });
  el.dispatchEvent(event);
  return event;
}

describe('pasting a URL', () => {
  it('fills the form from a URL pasted into the host field, password marked to store', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    await openNew();
    await click('connections.form.engine.mysql');
    const event = paste(input('connections.form.field.host'), URL);
    expect(event.defaultPrevented).toBe(true);
    await settle(20);
    expect(requests.some((r) => r.method === 'connections.parseUrl')).toBe(true);
    expect(byTestId('connections.form.engine.postgres')?.getAttribute('aria-checked')).toBe('true');
    expect(input('connections.form.field.host').value).toBe('db.example.com');
    await openMore();
    expect(input('connections.form.field.port').value).toBe('6543');
    expect(input('connections.form.field.database').value).toBe('app');
    expect(input('connections.form.field.user').value).toBe('u');
    expect(input('connections.form.tls.mode').value).toBe('verify-full');
    expect(input('connections.form.secret.dbPassword').placeholder).toContain('Entered');
    expect(input('connections.form.secret.dbPassword.policy').value).toBe('store');
    expect(input('connections.form.name').value).not.toContain('p@');
    await type(input('connections.form.name'), 'from-url');
    await click('connections.form.save');
    const save = requests.find((r) => r.method === 'connections.save')?.params as {
      draft: { host: string; name: string; secrets: unknown };
    };
    expect(save.draft.secrets).toEqual({ dbPassword: 'p' });
    expect(save.draft.host).toBe('db.example.com');
    const saved = [...app.mock.state.connections.values()].find((c) => c.name === 'from-url');
    expect(saved?.storedSecrets).toEqual(['dbPassword']);
  });

  it('leaves ordinary pasted text alone', async () => {
    app = await mountConnections();
    await openNew();
    const event = paste(input('connections.form.field.host'), 'db.example.com');
    expect(event.defaultPrevented).toBe(false);
  });

  it('imports from a URL typed into "Import from URL", with warnings', async () => {
    app = await mountConnections();
    await openNew();
    await click('connections.form.importUrl');
    await type(input('connections.form.importUrl.input'), 'mysql://root@localhost/shop?foo=1');
    await click('connections.form.importUrl.apply');
    expect(byTestId('connections.form.engine.mysql')?.getAttribute('aria-checked')).toBe('true');
    expect(input('connections.form.field.host').value).toBe('localhost');
    expect(byTestId('connections.form.warnings')?.textContent).toContain('Ignored the "foo" parameter.');
  });

  // Hunt 5, design call 10: a URL's port and TLS mode land under "More", which opens to show what was filled.
  it('opens More for a URL with another port, and leaves it shut for one with the default', async () => {
    app = await mountConnections();
    await openNew();
    await click('connections.form.importUrl');
    await type(input('connections.form.importUrl.input'), 'postgresql://ada@db.example.com/shop');
    await click('connections.form.importUrl.apply');
    expect(byTestId('connections.form.field.port')).toBeNull();
    await click('connections.form.importUrl');
    await type(input('connections.form.importUrl.input'), 'postgresql://ada@db.example.com:5433/shop');
    await click('connections.form.importUrl.apply');
    expect(input('connections.form.field.port').value).toBe('5433');
  });

  it("opens a quick-connect URL's form with More open for its TLS mode", async () => {
    app = await mountConnections();
    await app.shell.commands.execute('connections.quickConnect', {
      url: 'postgresql://ada@db.example.com/orders?sslmode=require',
    });
    await waitFor('connections.form.body');
    await settle(20);
    expect((byTestId('connections.form.tls.mode') as HTMLSelectElement | null)?.value).toBe('require');
  });

  // CONN-3 (the dev run of 2026-11-19, after #959 hid it there): a file driver's form keeps "Fill in from a URL", which
  // fills another file or moves the form to a server engine; a file's URL leaves More shut.
  it("fills a file driver's form from a URL, and moves it to a server engine", async () => {
    app = await mountConnections();
    await openNew();
    await click('connections.form.engine.sqlite');
    await click('connections.form.importUrl');
    await type(input('connections.form.importUrl.input'), '/var/data/other.db');
    await click('connections.form.importUrl.apply');
    expect(input('connections.form.field.file').value).toBe('/var/data/other.db');
    // A file's URL fills nothing under More, which stays shut.
    expect(byTestId('connections.form.field.options.create')).toBeNull();
    await click('connections.form.importUrl');
    await type(
      input('connections.form.importUrl.input'),
      'postgresql://ada@db.example.com:6543/shop?sslmode=verify-full',
    );
    await click('connections.form.importUrl.apply');
    expect(byTestId('connections.form.engine.postgres')?.getAttribute('aria-checked')).toBe('true');
    expect(input('connections.form.field.host').value).toBe('db.example.com');
    expect(input('connections.form.field.port').value).toBe('6543');
    expect((byTestId('connections.form.tls.mode') as HTMLSelectElement | null)?.value).toBe('verify-full');
  });

  it('says so when the URL cannot be read', async () => {
    app = await mountConnections();
    await openNew();
    await click('connections.form.importUrl');
    await type(input('connections.form.importUrl.input'), 'ftp://nope');
    await click('connections.form.importUrl.apply');
    expect(byTestId('connections.form.importUrl.error')?.textContent).toContain('ftp://');
  });
});
