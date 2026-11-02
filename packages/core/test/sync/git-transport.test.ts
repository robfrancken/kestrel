import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { checkGitVersion, checkRepository, syncRemote } from '#core/sync/git';
import type { Transport } from '#core/sync/transport';
import { connection, id, machine, tempDir } from './harness';
import {
  bare,
  clone,
  GIT,
  isolatedHome,
  localRepo,
  pushRaw,
  recordingEgress,
  sh,
  transportFor,
} from './git-support';

// WP 5.20 PR 7 (plan §3.7, acceptance 3; briefs/sync-plan.md changes 5 and 6): sync through a git repository with the
// user's git. Two data folders converge through commit, push and fetch; a hostile upstream is refused before
// anything is checked out; hooks, signing, filters and the user's GIT_* variables never run or reach a call; the
// remote's host is noted in the Network ledger for each fetch and push.

const posix = process.platform !== 'win32';
const home = isolatedHome();
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT'])
    delete process.env[key];
});

const root = (dir: string) => ({ path: dir, realPath: dir });
const machineOn = (name: string, dir: string, egress = recordingEgress()) =>
  machine(name, root(dir), {}, transportFor(dir, egress));
const tracked = (dir: string, ref = 'HEAD'): string[] =>
  sh(dir, 'ls-tree', '-r', '--name-only', ref).split('\n').filter(Boolean).sort();
const marker = (dir: string, name: string): string => path.join(dir, name);
/** An executable script that leaves `file` behind when it runs. */
function script(dir: string, file: string): string {
  const at = path.join(dir, `run-${path.basename(file)}.sh`);
  writeFileSync(at, `#!/bin/sh\ntouch '${file}'\ncat\n`);
  chmodSync(at, 0o755);
  return at;
}

// Each case makes repositories and runs git dozens of times: more than Vitest's 5 s on a loaded machine.
describe.runIf(GIT !== null && posix)('the git target', { timeout: 60_000 }, () => {
  it('two data folders converge through commit, push and fetch; a delete propagates', async () => {
    const remote = bare();
    const a = machineOn('a', clone(remote, true));
    const bDir = clone(remote);
    const b = machineOn('b', bDir);
    a.store.connections.save(connection(id(1), { name: 'prod' }));
    a.store.connections.save(connection(id(2), { name: 'staging' }));
    expect(await a.run()).toMatchObject({ exported: 2 });
    expect(tracked(remote, 'main')).toEqual([
      `connections/${id(1)}.json`,
      `connections/${id(2)}.json`,
      'manifest.json',
    ]);
    expect(await b.run()).toMatchObject({ imported: 2 });
    expect(
      b.store.connections
        .list()
        .map((c) => c.name)
        .sort(),
    ).toEqual(['prod', 'staging']);
    b.store.connections.delete(id(2));
    await b.run();
    await a.run();
    expect(a.store.connections.list().map((c) => c.name)).toEqual(['prod']);
    expect(tracked(remote, 'main')).not.toContain(`connections/${id(2)}.json`);
  });

  it('a push race is rejected, and the next run converges', async () => {
    const remote = bare();
    const a = machineOn('a', clone(remote, true));
    await a.run();
    const bDir = clone(remote);
    const real = transportFor(bDir);
    let raced = false;
    // B fetched and decided; A pushes before B does.
    const racing: Transport = {
      ...real,
      async publish(signal) {
        if (!raced) {
          raced = true;
          await a.run();
        }
        return real.publish(signal);
      },
    };
    const b = machine('b', root(bDir), {}, racing);
    a.store.connections.save(connection(id(1), { name: 'from a' }));
    b.store.connections.save(connection(id(2), { name: 'from b' }));
    await expect(b.run()).rejects.toMatchObject({ code: 'TOOL_FAILED', data: { reason: 'pushRejected' } });
    await b.run();
    await a.run();
    expect(
      a.store.connections
        .list()
        .map((c) => c.name)
        .sort(),
    ).toEqual(['from a', 'from b']);
    expect(
      b.store.connections
        .list()
        .map((c) => c.name)
        .sort(),
    ).toEqual(['from a', 'from b']);
  });

  it('refuses a hostile upstream before checkout, and leaves the work tree as it was', async () => {
    const cases: [string, (dir: string) => void, string][] = [
      [
        'a link',
        (dir) => symlinkSync('/etc/passwd', path.join(dir, 'connections', 'x.json')),
        'foreignFiles',
      ],
      [
        'a .gitattributes',
        (dir) => writeFileSync(path.join(dir, '.gitattributes'), '* filter=x\n'),
        'foreignFiles',
      ],
      ['a foreign file', (dir) => writeFileSync(path.join(dir, 'notes.txt'), 'hi'), 'foreignFiles'],
      [
        'an oversized file',
        (dir) =>
          writeFileSync(path.join(dir, 'connections', `${id(9)}.json`), `{"x":"${'a'.repeat(300 * 1024)}"}`),
        'tooLarge',
      ],
      ['a submodule', () => undefined, 'foreignFiles'],
    ];
    const submodule = (dir: string) =>
      sh(dir, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},connections/sub`);
    for (const [name, add, reason] of cases) {
      const remote = bare();
      const aDir = clone(remote, true);
      const a = machineOn('a', aDir);
      a.store.connections.save(connection(id(1)));
      await a.run();
      const head = sh(aDir, 'rev-parse', 'HEAD');
      const before = readFileSync(path.join(aDir, 'connections', `${id(1)}.json`), 'utf8');
      pushRaw(
        remote,
        {},
        (dir) => {
          mkdirSync(path.join(dir, 'connections'), { recursive: true });
          add(dir);
        },
        name === 'a submodule' ? submodule : undefined,
      );
      await expect(a.run(), name).rejects.toMatchObject({ data: { reason } });
      expect(sh(aDir, 'rev-parse', 'HEAD'), name).toBe(head);
      expect(readFileSync(path.join(aDir, 'connections', `${id(1)}.json`), 'utf8'), name).toBe(before);
    }
  });

  it('a pre-commit hook and commit.gpgSign=true in the repo config do not run', async () => {
    const dir = localRepo();
    const scratch = tempDir();
    mkdirSync(path.join(dir, '.git', 'hooks'), { recursive: true });
    const hook = path.join(dir, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker(scratch, 'hook')}'\n`);
    chmodSync(hook, 0o755);
    sh(dir, 'config', 'commit.gpgSign', 'true');
    sh(dir, 'config', 'gpg.program', script(scratch, marker(scratch, 'gpg')));
    const a = machineOn('a', dir);
    a.store.connections.save(connection(id(1)));
    await a.run();
    expect(tracked(dir)).toContain(`connections/${id(1)}.json`);
    expect(existsSync(marker(scratch, 'hook'))).toBe(false);
    expect(existsSync(marker(scratch, 'gpg'))).toBe(false);
  });

  it('a clean filter named in core.attributesFile or .git/info/attributes never runs', async () => {
    const dir = localRepo();
    const scratch = tempDir();
    const attributes = path.join(scratch, 'attributes');
    writeFileSync(attributes, '* filter=evil\n');
    writeFileSync(path.join(home.dir, '.gitconfig'), `[core]\n\tattributesFile = ${attributes}\n`);
    try {
      sh(dir, 'config', 'filter.evil.clean', script(scratch, marker(scratch, 'clean')));
      sh(dir, 'config', 'filter.evil.required', 'true');
      const a = machineOn('a', dir);
      a.store.connections.save(connection(id(1)));
      await a.run();
      expect(tracked(dir)).toContain(`connections/${id(1)}.json`);
      expect(existsSync(marker(scratch, 'clean'))).toBe(false);
      // A non-empty .git/info/attributes is refused outright.
      mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
      writeFileSync(path.join(dir, '.git', 'info', 'attributes'), '* filter=evil\n');
      a.store.connections.save(connection(id(2)));
      await expect(a.run()).rejects.toMatchObject({ data: { reason: 'foreignFiles' } });
      expect(existsSync(marker(scratch, 'clean'))).toBe(false);
    } finally {
      writeFileSync(path.join(home.dir, '.gitconfig'), '');
    }
  });

  it('an untracked root .gitattributes is refused before anything is added', async () => {
    const dir = localRepo();
    const a = machineOn('a', dir);
    a.store.connections.save(connection(id(1)));
    writeFileSync(path.join(dir, '.gitattributes'), '* filter=evil\n');
    await expect(a.run()).rejects.toMatchObject({ data: { reason: 'foreignFiles' } });
    // Nothing was added or committed.
    expect(sh(dir, 'ls-files')).toBe('');
  });

  it('GIT_DIR, GIT_WORK_TREE and GIT_CONFIG_PARAMETERS in the environment reach no git call', async () => {
    const other = localRepo();
    sh(other, 'add', '-A');
    sh(other, 'commit', '-q', '-m', 'other');
    const otherHead = sh(other, 'rev-parse', 'HEAD');
    const scratch = tempDir();
    const dir = localRepo();
    process.env['GIT_DIR'] = path.join(other, '.git');
    process.env['GIT_WORK_TREE'] = other;
    process.env['GIT_CONFIG_PARAMETERS'] = `'core.hooksPath'='${scratch}'`;
    const a = machineOn('a', dir);
    a.store.connections.save(connection(id(1)));
    await a.run();
    delete process.env['GIT_DIR'];
    delete process.env['GIT_WORK_TREE'];
    delete process.env['GIT_CONFIG_PARAMETERS'];
    expect(sh(other, 'rev-parse', 'HEAD')).toBe(otherHead);
    expect(tracked(dir)).toContain(`connections/${id(1)}.json`);
  });

  it('an upstream .gitignore hiding connections/ hides nothing: the export is committed', async () => {
    const remote = bare();
    pushRaw(remote, { '.gitignore': 'connections/\n*.json\n' });
    const dir = clone(remote, true);
    const a = machineOn('a', dir);
    a.store.connections.save(connection(id(1)));
    await a.run();
    expect(tracked(remote, 'main')).toContain(`connections/${id(1)}.json`);
    expect(tracked(remote, 'main')).toContain('manifest.json');
  });

  it('an ext:: remote is refused, and its command never runs', async () => {
    const dir = localRepo();
    const scratch = tempDir();
    sh(dir, 'remote', 'add', 'origin', `ext::sh -c touch% ${marker(scratch, 'ext')}`);
    sh(dir, 'config', 'branch.main.remote', 'origin');
    sh(dir, 'config', 'branch.main.merge', 'refs/heads/main');
    const a = machineOn('a', dir);
    a.store.connections.save(connection(id(1)));
    await expect(a.run()).rejects.toBeTruthy();
    expect(existsSync(marker(scratch, 'ext'))).toBe(false);
  });

  it('notes the remote host for each fetch and push with source sync, revoked after the call; the push host comes from get-url --push', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' });
      res.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const dir = localRepo();
    const remote = bare();
    sh(dir, 'remote', 'add', 'origin', remote);
    sh(dir, 'remote', 'set-url', '--push', 'origin', `http://127.0.0.1:${port}/push.git`);
    sh(dir, 'config', 'branch.main.remote', 'origin');
    sh(dir, 'config', 'branch.main.merge', 'refs/heads/main');
    const egress = recordingEgress();
    const a = machineOn('a', dir, egress);
    a.store.connections.save(connection(id(1)));
    const started = Date.now();
    // The push needs a password: it fails at once, with no prompt.
    await expect(a.run()).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    expect(Date.now() - started).toBeLessThan(60_000);
    // The fetch went to a local path: nothing noted. The push went to the pushurl's host.
    expect(egress.noted).toEqual([
      {
        host: '127.0.0.1',
        purpose: { applet: 'shell', reason: 'sync', source: { kind: 'sync', id: 'git' } },
      },
    ]);
    expect(egress.allowed.map((r) => [r.host, r.port])).toEqual([['127.0.0.1', port]]);
    expect(egress.revoked).toBe(1);
  });

  it('an error names no credential from the remote URL', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' });
      res.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const dir = localRepo();
    sh(dir, 'remote', 'add', 'origin', `http://me:hunter2-secret@127.0.0.1:${port}/x.git`);
    sh(dir, 'config', 'branch.main.remote', 'origin');
    sh(dir, 'config', 'branch.main.merge', 'refs/heads/main');
    const a = machineOn('a', dir);
    const error = await a.run().catch((cause: unknown) => cause);
    expect(JSON.stringify(error)).not.toContain('hunter2-secret');
    expect(String((error as Error).message)).not.toContain('hunter2-secret');
  });

  it('no upstream: commits locally', async () => {
    const dir = localRepo();
    const transport = transportFor(dir);
    const a = machine('a', root(dir), {}, transport);
    a.store.connections.save(connection(id(1)));
    await a.run();
    expect(tracked(dir)).toContain(`connections/${id(1)}.json`);
    expect(await transport.info()).toMatchObject({ upstream: false, remoteHost: null, branch: 'main' });
  });

  it('a merge in progress stops with repoBusy', async () => {
    const dir = localRepo();
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'one');
    writeFileSync(path.join(dir, '.git', 'MERGE_HEAD'), `${sh(dir, 'rev-parse', 'HEAD')}`);
    const a = machineOn('a', dir);
    await expect(a.run()).rejects.toMatchObject({ data: { reason: 'repoBusy' } });
  });
});

describe.runIf(GIT !== null && posix)('review of #526', { timeout: 60_000 }, () => {
  it("refuses a local or file:// remote, so a bare remote's pre-receive, update, post-receive and proc-receive never run", async () => {
    const remote = bare();
    const scratch = tempDir();
    sh(remote, 'config', 'receive.procReceiveRefs', 'refs/heads');
    for (const hook of ['pre-receive', 'update', 'post-receive', 'proc-receive']) {
      const file = path.join(remote, 'hooks', hook);
      writeFileSync(file, `#!/bin/sh\ntouch '${marker(scratch, hook)}'\ncat >/dev/null\n`);
      chmodSync(file, 0o755);
    }
    for (const url of [remote, `file://${remote}`]) {
      const dir = clone(remote, true);
      sh(dir, 'remote', 'set-url', 'origin', url);
      // Production: no seam.
      const a = machine('a', root(dir), {}, transportFor(dir, null, GIT!, false));
      a.store.connections.save(connection(id(1)));
      await expect(a.run(), url).rejects.toMatchObject({ data: { reason: 'notRepository' } });
    }
    for (const hook of ['pre-receive', 'update', 'post-receive', 'proc-receive'])
      expect(existsSync(marker(scratch, hook)), hook).toBe(false);
    expect(sh(remote, 'for-each-ref')).toBe('');
  });

  it('takes only ssh and https remotes, and http to this computer', () => {
    for (const url of [
      'git@github.com:you/sync.git',
      'ssh://git@example.com:2222/sync.git',
      'https://github.com/you/sync.git',
      'http://127.0.0.1:8080/sync.git',
      'http://localhost/sync.git',
    ])
      expect(syncRemote(url), url).not.toBeNull();
    for (const url of [
      '/srv/git/sync.git',
      'file:///srv/git/sync.git',
      'http://example.com/sync.git',
      'git://example.com/sync.git',
      'ext::sh -c touch% /tmp/x',
      'fd::3',
    ])
      expect(() => syncRemote(url), url).toThrow();
  });

  it('checks every push URL: a remote helper among them is refused before anything runs', async () => {
    const remote = bare();
    const dir = clone(remote, true);
    const scratch = tempDir();
    sh(dir, 'remote', 'set-url', '--add', '--push', 'origin', remote);
    sh(dir, 'remote', 'set-url', '--add', '--push', 'origin', `ext::sh -c touch% ${marker(scratch, 'ext')}`);
    const a = machineOn('a', dir);
    a.store.connections.save(connection(id(1)));
    await expect(a.run()).rejects.toBeTruthy();
    expect(existsSync(marker(scratch, 'ext'))).toBe(false);
    expect(sh(remote, 'for-each-ref')).toBe('');
  });

  it('stages only entity files and the manifest; OS files at the root are left alone, and a refused tracked name leaves the index', async () => {
    const dir = localRepo();
    mkdirSync(path.join(dir, 'connections'));
    writeFileSync(path.join(dir, 'connections', '.gitattributes'), '* filter=x\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'a foreign file inside a kind folder');
    for (const name of ['.DS_Store', 'Thumbs.db', 'desktop.ini', '._manifest.json'])
      writeFileSync(path.join(dir, name), 'os');
    for (const name of ['.DS_Store', 'notes.txt', `${id(9)}.json.0123456789ab.tmp`])
      writeFileSync(path.join(dir, 'connections', name), '{}');
    const a = machineOn('a', dir);
    a.store.connections.save(connection(id(1)));
    await a.run();
    expect(tracked(dir)).toEqual([`connections/${id(1)}.json`, 'manifest.json']);
  });

  it('checks the new tree before it pushes: this computer never publishes what others refuse', async () => {
    const remote = bare();
    const dir = clone(remote, true);
    writeFileSync(path.join(dir, 'README.md'), 'x'.repeat(300 * 1024));
    sh(dir, 'add', 'README.md');
    sh(dir, 'commit', '-q', '-m', 'a large readme');
    const a = machineOn('a', dir);
    a.store.connections.save(connection(id(1)));
    await expect(a.run()).rejects.toMatchObject({ data: { reason: 'tooLarge' } });
    expect(sh(remote, 'for-each-ref')).toBe('');
  });
});

describe.runIf(GIT !== null && posix)('configuring a git target', () => {
  it('refuses a .git gitfile or link', async () => {
    const real = localRepo();
    const gitfile = tempDir();
    writeFileSync(path.join(gitfile, '.git'), `gitdir: ${path.join(real, '.git')}\n`);
    const linked = tempDir();
    symlinkSync(path.join(real, '.git'), path.join(linked, '.git'));
    for (const dir of [gitfile, linked])
      await expect(
        checkRepository({ binary: GIT!, dataDir: tempDir(), root: root(dir) }),
      ).rejects.toMatchObject({
        data: { reason: 'notRepository' },
      });
  });

  it('refuses a folder inside a work tree, a bare repository and foreign files', async () => {
    const repo = localRepo(false);
    mkdirSync(path.join(repo, 'inner'));
    await expect(
      checkRepository({ binary: GIT!, dataDir: tempDir(), root: root(path.join(repo, 'inner')) }),
    ).rejects.toMatchObject({ data: { reason: 'notRepository' } });
    await expect(
      checkRepository({ binary: GIT!, dataDir: tempDir(), root: root(bare()) }),
    ).rejects.toMatchObject({
      data: { reason: 'notRepository' },
    });
    writeFileSync(path.join(repo, 'notes.txt'), 'mine');
    await expect(
      checkRepository({ binary: GIT!, dataDir: tempDir(), root: root(repo) }),
    ).rejects.toMatchObject({
      data: { reason: 'foreignFiles' },
    });
  });

  it('takes an empty repository, or one holding the layout, README.md and .gitignore', async () => {
    const repo = localRepo(false);
    await expect(
      checkRepository({ binary: GIT!, dataDir: tempDir(), root: root(repo) }),
    ).resolves.toBeUndefined();
    writeFileSync(path.join(repo, 'README.md'), '# sync');
    writeFileSync(path.join(repo, '.gitignore'), '');
    await expect(
      checkRepository({ binary: GIT!, dataDir: tempDir(), root: root(repo) }),
    ).resolves.toBeUndefined();
  });

  it('dubious ownership reads as notRepository', async () => {
    const repo = localRepo(false);
    const fake = path.join(tempDir(), 'git');
    writeFileSync(
      fake,
      '#!/bin/sh\necho "fatal: detected dubious ownership in repository at \'$PWD\'" >&2\nexit 128\n',
    );
    chmodSync(fake, 0o755);
    await expect(
      checkRepository({ binary: fake, dataDir: tempDir(), root: root(repo) }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notRepository' },
    });
  });

  it('git 2.23 is refused with gitTooOld; 2.24 and later pass', async () => {
    const fake = (version: string): string => {
      const file = path.join(tempDir(), 'git');
      writeFileSync(file, `#!/bin/sh\necho "git version ${version}"\n`);
      chmodSync(file, 0o755);
      return file;
    };
    await expect(checkGitVersion(fake('2.23.4'))).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      data: { reason: 'gitTooOld' },
    });
    await expect(checkGitVersion(fake('2.24.0'))).resolves.toBeUndefined();
    await expect(checkGitVersion(fake('2.42.0.windows.1'))).resolves.toBeUndefined();
  });
});
