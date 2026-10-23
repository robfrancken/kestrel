import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { detectManagers } from '#core/applets/sites/managers';

// Local sites design §10.3 and plan §3.1.5 (WP 13.8): which other tools on the machine also serve a site's folder, and
// at what URL. Their files are read only, without following a link, to match the site's folder; a URL is kept only
// when it is http or https with a DNS name.

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'import');
const fixture = (name: string): string => readFileSync(path.join(FIXTURES, name), 'utf8');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-sites-managers-'));
  dirs.push(dir);
  return dir;
}

function write(base: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(base, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

/** `<temp>/Code/shop`, the site folder, and `<temp>/home`, the user's home folder. */
function machine(): { root: string; home: string; code: string } {
  const base = tempDir();
  const code = path.join(base, 'Code');
  const root = path.join(code, 'shop');
  const home = path.join(base, 'home');
  mkdirSync(root, { recursive: true });
  mkdirSync(home);
  return { root, home, code };
}

const lerdSites = (sitePath: string, domain = 'shop.test') =>
  fixture('lerd-sites.yaml')
    .replace('ROOT', sitePath)
    .replace('- shop.test', `- ${JSON.stringify(domain)}`);

describe('detectManagers', () => {
  it("finds Lerd's site for the folder by its real path", async () => {
    const { root, home } = machine();
    const link = path.join(path.dirname(home), 'shop-link');
    symlinkSync(root, link);
    write(home, { '.local/share/lerd/sites.yaml': lerdSites(link) });
    expect(await detectManagers(root, home, 'linux')).toEqual([{ tool: 'lerd', url: 'https://shop.test' }]);
  });

  it('matches a differently cased path where the OS folds case', async () => {
    const { root, home } = machine();
    write(home, { '.local/share/lerd/sites.yaml': lerdSites(root.toUpperCase()) });
    expect(await detectManagers(root, home, 'darwin')).toEqual([{ tool: 'lerd', url: 'https://shop.test' }]);
  });

  it('drops a URL that isn’t http or https with a DNS name', async () => {
    const { root, home } = machine();
    write(home, { '.local/share/lerd/sites.yaml': lerdSites(root, 'javascript:alert(1)') });
    expect(await detectManagers(root, home, 'linux')).toEqual([{ tool: 'lerd', url: null }]);
  });

  it("finds Valet's parked folder and linked site, https when it has a certificate", async () => {
    const { root, home, code } = machine();
    write(home, {
      '.config/valet/config.json': JSON.stringify({
        tld: 'test',
        paths: [path.join(home, '.config/valet/Sites'), code],
      }),
    });
    expect(await detectManagers(root, home, 'darwin')).toEqual([{ tool: 'valet', url: 'http://shop.test' }]);

    write(home, { '.config/valet/Certificates/shop.test.crt': '' });
    expect(await detectManagers(root, home, 'darwin')).toEqual([{ tool: 'valet', url: 'https://shop.test' }]);

    write(home, { '.config/valet/config.json': JSON.stringify({ tld: 'localhost', paths: [] }) });
    mkdirSync(path.join(home, '.config/valet/Sites'));
    symlinkSync(root, path.join(home, '.config/valet/Sites/storefront'));
    expect(await detectManagers(root, home, 'darwin')).toEqual([
      { tool: 'valet', url: 'http://storefront.localhost' },
    ]);
  });

  it("finds Herd's parked folders where Herd keeps them on each OS", async () => {
    const { root, home, code } = machine();
    const config = JSON.stringify({ tld: 'test', paths: [code] });
    write(home, { 'Library/Application Support/Herd/config/valet/config.json': config });
    expect(await detectManagers(root, home, 'darwin')).toEqual([{ tool: 'herd', url: 'http://shop.test' }]);
    expect(await detectManagers(root, home, 'linux')).toEqual([]);

    const windows = machine();
    write(windows.home, {
      '.config/herd/config/valet/config.json': JSON.stringify({ paths: [windows.code] }),
    });
    expect(await detectManagers(windows.root, windows.home, 'win32')).toEqual([
      { tool: 'herd', url: 'http://shop.test' },
    ]);
  });

  it("gives DDEV's and Sail's URLs from the folder's own files", async () => {
    const { root, home } = machine();
    write(root, {
      '.ddev/config.yaml': fixture('ddev.config.yaml'),
      'composer.json': fixture('laravel-12.composer.json'),
      'docker-compose.yml': fixture('sail.docker-compose.yml'),
      '.env': 'APP_NAME=Shop\nAPP_PORT=8080\nDB_PASSWORD=secret\n',
    });
    expect(await detectManagers(root, home, 'linux')).toEqual([
      { tool: 'ddev', url: 'https://shop.ddev.site' },
      { tool: 'sail', url: 'http://localhost:8080' },
    ]);
    write(root, { '.env': 'APP_NAME=Shop\n' });
    expect(await detectManagers(root, home, 'linux')).toContainEqual({
      tool: 'sail',
      url: 'http://localhost',
    });
  });

  it('finds nothing for a folder no other tool serves, or one that is missing', async () => {
    const { root, home } = machine();
    write(home, { '.local/share/lerd/sites.yaml': fixture('lerd-sites.yaml') });
    expect(await detectManagers(root, home, 'linux')).toEqual([]);
    expect(await detectManagers(path.join(root, 'missing'), home, 'linux')).toEqual([]);
  });
});
