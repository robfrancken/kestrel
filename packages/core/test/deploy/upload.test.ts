import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { afterAll, describe, expect, it } from 'vitest';

import { TarCheck } from '#core/applets/deploy/tar-check';
import { localSource, UPLOAD_MAX_BYTES } from '#core/applets/deploy/upload';
import { file, header, padded, pax, tarOf } from './tar-fixtures';

// The upload source (deploy Phase 2 plan PR 18, DEPLOY-29): what goes up is git's archive of one commit in the Project
// folder, never its working tree, without .env files or a committed vendor/, and every header is checked as it streams:
// a crafted tar with an absolute or `..` member, a member under a link, or anything but files, folders and links is
// refused before a byte reaches the Server.

const COMMIT = 'a'.repeat(40);
const tar = (...members: Buffer[][]): Buffer => tarOf(members, COMMIT);

/** Streams `bytes` through a TarCheck in 100-byte chunks (headers cross chunk boundaries). */
async function scan(bytes: Buffer, options: { maxBytes?: number; commit?: string } = {}) {
  const check = new TarCheck({ maxBytes: options.maxBytes ?? 1024 * 1024, commit: options.commit ?? COMMIT });
  const chunks = Array.from({ length: Math.ceil(bytes.length / 100) }, (_, n) =>
    bytes.subarray(n * 100, n * 100 + 100),
  );
  const out: Buffer[] = [];
  await pipeline(
    Readable.from(chunks),
    check,
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        out.push(chunk);
        done();
      },
    }),
  );
  return { summary: check.summary(), passed: Buffer.concat(out) };
}

async function refusedBy(bytes: Buffer, message: RegExp, options?: { maxBytes?: number; commit?: string }) {
  const caught = await scan(bytes, options).then(
    () => null,
    (error: unknown) => error,
  );
  expect(caught).toMatchObject({ code: 'INVALID_INPUT' });
  expect((caught as Error).message).toMatch(message);
}

describe('the archive check', () => {
  it('passes git’s archive of plain files, folders and links, counting its bytes and SHA-256', async () => {
    const bytes = tar(
      [header({ name: 'app/', type: '5', mode: 0o775 })],
      file('app/index.php', '<?php echo "shop";\n'),
      [header({ name: 'app/link', type: '2', mode: 0o777, linkname: '../top.txt' })],
      [...pax('x', { path: `${'d'.repeat(120)}/${'f'.repeat(120)}.txt` }), ...file('ignored-name')],
      file('name.txt', 'y\n', { prefix: 'a/long/prefix' }),
    );
    const { summary, passed } = await scan(bytes);
    expect(passed.equals(bytes)).toBe(true);
    expect(summary).toEqual({
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  });

  it.each([
    ['an absolute member', tar(file('/etc/cron.d/evil')), /absolute path/],
    ['a `..` member', tar(file('../outside.txt')), /outside the release/],
    ['a `..` inside a member', tar(file('app/../../outside.txt')), /outside the release/],
    [
      'a `..` in a pax path',
      tar([...pax('x', { path: 'app/../../x' }), ...file('fine.txt')]),
      /outside the release/,
    ],
    [
      'an absolute pax path',
      tar([...pax('x', { path: '/root/.ssh/authorized_keys' }), ...file('fine.txt')]),
      /absolute path/,
    ],
    ['an absolute prefix', tar(file('passwd', 'x\n', { prefix: '/etc' })), /absolute path/],
    ['a `.` member', tar([header({ name: './', type: '5', mode: 0o777 })]), /outside the release/],
    [
      'a member under a link',
      tar([header({ name: 'link', type: '2', mode: 0o777, linkname: '/etc' })], file('link/cron.d/evil')),
      /under a link/,
    ],
    ['a hard link', tar([header({ name: 'shadow', type: '1', linkname: '/etc/shadow' })]), /isn’t a file/],
    ['a device', tar([header({ name: 'sda', type: '4' })]), /isn’t a file/],
    [
      'a GNU long name',
      tar([header({ name: '././@LongLink', type: 'L', size: 4 }), padded(Buffer.from('x/y\0'))]),
      /isn’t a file/,
    ],
    ['a set-uid file', tar(file('run', 'x\n', { mode: 0o4755 })), /special mode/],
    ['a member twice', tar(file('a.txt'), file('a.txt')), /twice/],
    ['a control character', tar(file('a\nb.txt')), /control character/],
    ['a pax size', tar([...pax('x', { size: '1' }), ...file('a.txt')]), /doesn’t take/],
    // The security review of #299: lengths are decimal only, and the ustar name is checked under a pax path too.
    [
      'a pax length that isn’t decimal',
      tar(
        [
          header({ name: 'pax_header', type: 'x', size: 16, mode: 0o666 }),
          padded(Buffer.from('0x10 path=a.txt\n')),
        ],
        file('a.txt'),
      ),
      /pax header it can’t read/,
    ],
    [
      'a `..` ustar name under a pax path',
      tar([...pax('x', { path: 'fine.txt' }), ...file('../evil.txt')]),
      /outside the release/,
    ],
    [
      'a Git LFS pointer',
      tar(
        file(
          'logo.png',
          `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 123\n`,
        ),
      ),
      /Git LFS/,
    ],
    ['an empty folder: a submodule', tar([header({ name: 'lib/', type: '5', mode: 0o775 })]), /submodule/],
  ])('refuses %s', async (_what, bytes, message) => {
    await refusedBy(bytes, message);
  });

  it('refuses an archive that isn’t git’s of the commit, or isn’t ustar', async () => {
    await refusedBy(Buffer.concat([...file('a.txt'), Buffer.alloc(1024)]), /git’s archive of the commit/);
    await refusedBy(tar(file('a.txt')), /git’s archive of the commit/, { commit: 'b'.repeat(40) });
    await refusedBy(tar(file('a.txt', 'x\n', { magic: 'ustar  \0' })), /POSIX ustar/);
    const damaged = tar(file('a.txt'));
    damaged[1024] = 0x62; // the member's name, after its checksum was written
    await refusedBy(damaged, /damaged header/);
  });

  it('refuses data after the end, an archive cut short, and one over its bound', async () => {
    await refusedBy(Buffer.concat([tar(file('a.txt')), ...file('hidden.txt')]), /after its end-of-archive/);
    const whole = tar(file('a.txt'));
    await refusedBy(whole.subarray(0, whole.length - 1024), /ended before/);
    await refusedBy(tar(file('big.bin', 'x'.repeat(4096))), /larger than/, { maxBytes: 4096 });
  });
});

describe('the local source', () => {
  const root = mkdtempSync(join(tmpdir(), 'deploy-upload-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
  };

  /** A repository with the Project at its top, or in `app/`. */
  function repository(sub = ''): { repo: string; project: string; first: string; second: string } {
    const repo = mkdtempSync(join(root, 'repo-'));
    const project = join(repo, sub);
    git(repo, 'init', '-q', '-b', 'main');
    write(join(project, 'index.php'), '<?php echo "committed";\n');
    write(join(project, '.env'), 'APP_KEY=base64:secret\n');
    write(join(project, 'config', '.env.production'), 'DB_PASSWORD=hunter2\n');
    write(join(project, 'config', '.env', 'production'), 'DB_PASSWORD=hunter2\n');
    write(join(project, 'vendor', 'autoload.php'), '<?php // committed by mistake\n');
    write(join(project, 'public', 'app.js'), 'console.log(1);\n');
    write(join(repo, 'outside.txt'), 'not the Project\n');
    symlinkSync('../index.php', join(project, 'public', 'index.php'));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '--no-gpg-sign', '-m', 'First');
    const first = git(repo, 'rev-parse', 'HEAD');
    write(join(project, 'routes.php'), '<?php // second\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '--no-gpg-sign', '-m', 'Second: routes');
    git(repo, 'tag', 'v1');
    return { repo, project, first, second: git(repo, 'rev-parse', 'HEAD') };
  }

  /** The archive of `sha`, as the Server would receive it. */
  async function archive(project: string, sha: string) {
    const received: Buffer[] = [];
    const summary = await localSource(project).send(sha, async (stream) => {
      for await (const chunk of stream) received.push(chunk as Buffer);
    });
    const bytes = Buffer.concat(received);
    const file = join(root, `archive-${Math.random().toString(36).slice(2)}.tar`);
    writeFileSync(file, bytes);
    return {
      summary,
      bytes,
      names: execFileSync('tar', ['-tf', file], { encoding: 'utf8' }).trim().split('\n').sort(),
      read: (name: string) => execFileSync('tar', ['-xOf', file, name], { encoding: 'utf8' }),
    };
  }

  describe.runIf(process.platform !== 'win32')('with this machine’s git', () => {
    it('archives the commit, never the working tree: no untracked file, no edit, no .env, no vendor/', async () => {
      const { project, second } = repository();
      write(join(project, 'index.php'), '<?php echo "not committed";\n');
      write(join(project, 'untracked.txt'), 'never uploaded\n');
      const got = await archive(project, second);
      expect(got.names).toEqual([
        'index.php',
        'outside.txt',
        'public/',
        'public/app.js',
        'public/index.php',
        'routes.php',
      ]);
      expect(got.read('index.php')).toBe('<?php echo "committed";\n');
      expect(got.summary).toEqual({
        bytes: got.bytes.length,
        sha256: createHash('sha256').update(got.bytes).digest('hex'),
      });
      expect(got.summary.bytes).toBeLessThan(UPLOAD_MAX_BYTES);
    });

    it('takes only the Project folder when it is inside a bigger repository', async () => {
      const { project, second } = repository('app');
      const got = await archive(project, second);
      expect(got.names).toEqual(['index.php', 'public/', 'public/app.js', 'public/index.php', 'routes.php']);
    });

    it('resolves a ref as the Server would: branches, tags, and SHAs one of them contains', async () => {
      const { repo, project, first, second } = repository();
      const source = localSource(project);
      expect(source.root).toBe(project);
      await expect(source.resolve('main')).resolves.toBe(second);
      await expect(source.resolve('refs/heads/main')).resolves.toBe(second);
      await expect(source.resolve('v1')).resolves.toBe(second);
      await expect(source.resolve(first)).resolves.toBe(first);
      // A commit no branch or tag contains, and a code host's other refs, never deploy.
      git(repo, 'checkout', '-q', '--detach');
      write(join(project, 'stray.txt'), 'x\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '--no-gpg-sign', '-m', 'Nobody merged this');
      const stray = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'update-ref', 'refs/pull/7/head', stray);
      for (const ref of [stray, 'refs/pull/7/head', 'pull/7/head', 'nope'])
        await expect(source.resolve(ref)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('lists the commit and the commits since the live release', async () => {
      const { project, first, second } = repository();
      const source = localSource(project);
      const listed = await source.commits(second, first);
      expect(listed).toMatchObject({
        commit: { sha: second, subject: 'Second: routes', author: 'Ada' },
        commits: [{ sha: second }],
        more: 0,
      });
      // A live release this repository doesn't have: the commit alone.
      expect(await source.commits(second, 'f'.repeat(40))).toMatchObject({
        commit: { sha: second },
        commits: [],
      });
      expect(await source.commits(second, null)).toMatchObject({ commits: [], more: 0 });
    });

    it('lists what waits after the live release, with the files each commit adds below a folder', async () => {
      const { repo, project, first, second } = repository();
      const migration = (name: string, text: string) => {
        write(join(project, 'database', 'migrations', `${name}.php`), text);
        git(repo, 'add', '-A');
        git(repo, 'commit', '-q', '--no-gpg-sign', '-m', `Add ${name}`);
        return git(repo, 'rev-parse', 'HEAD');
      };
      // A line of the file that starts with `++` stays the file's.
      const third = migration('2026_11_01_000000_drop_sessions', "<?php\n++$n;\nSchema::drop('sessions');\n");
      write(
        join(project, 'database', 'migrations', '2026_11_01_000000_drop_sessions.php'),
        '<?php // edited\n',
      );
      write(join(project, 'README.md'), 'not a migration\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '--no-gpg-sign', '-m', 'Edit it, and a readme');
      const fourth = git(repo, 'rev-parse', 'HEAD');
      const source = localSource(project);

      const listed = await source.unreleased(fourth, second, 'database/migrations');
      expect(listed?.more).toBe(0);
      expect(listed?.commits.map((c) => [c.sha, c.subject, c.added])).toEqual([
        [fourth, 'Edit it, and a readme', []],
        [
          third,
          'Add 2026_11_01_000000_drop_sessions',
          [
            {
              path: 'database/migrations/2026_11_01_000000_drop_sessions.php',
              text: "<?php\n++$n;\nSchema::drop('sessions');",
            },
          ],
        ],
      ]);
      // Without a folder, nothing added; with nothing live, the branch's newest; a live commit it hasn't, null.
      expect((await source.unreleased(fourth, first, null))?.commits.map((c) => c.added)).toEqual([
        [],
        [],
        [],
      ]);
      expect((await source.unreleased(fourth, null, null))?.commits).toHaveLength(4);
      expect(await source.unreleased(fourth, 'f'.repeat(40), 'database/migrations')).toBeNull();
    });

    // The security review of #299: what goes up is the commit's own bytes, whatever this machine's git config would
    // make of them in a checkout, and nothing a ref's short name, a replace ref, LFS or a submodule swaps in.
    it('archives the committed bytes, never what this machine’s filters or line endings make of them', async () => {
      const { repo, project } = repository();
      write(join(project, '.gitattributes'), 'secret.txt filter=crypt\nstream.txt filter=stream\n');
      write(join(project, 'secret.txt'), 'ciphertext\n');
      write(join(project, 'stream.txt'), 'raw\n');
      write(join(project, 'lines.txt'), 'a\nb\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '--no-gpg-sign', '-m', 'Encrypted');
      const sha = git(repo, 'rev-parse', 'HEAD');
      // An unlocked git-crypt's smudge, a required process filter, and Git for Windows' default line endings.
      git(repo, 'config', 'filter.crypt.smudge', 'echo plaintext');
      git(repo, 'config', 'filter.crypt.required', 'true');
      git(repo, 'config', 'filter.stream.process', 'false');
      git(repo, 'config', 'filter.stream.required', 'true');
      git(repo, 'config', 'core.autocrlf', 'true');
      const got = await archive(project, sha);
      expect(got.read('secret.txt')).toBe('ciphertext\n');
      expect(got.read('stream.txt')).toBe('raw\n');
      expect(got.read('lines.txt')).toBe('a\nb\n');
    });

    it('resolves a ref by its exact name, never by git’s guesses at a short one', async () => {
      const { repo, project, first, second } = repository();
      git(repo, 'update-ref', 'refs/refs/heads/staging', first);
      git(repo, 'update-ref', 'refs/tags/refs/heads/hotfix', first);
      const source = localSource(project);
      for (const ref of ['staging', 'refs/heads/staging', 'hotfix', 'refs/heads/hotfix'])
        await expect(source.resolve(ref), ref).rejects.toMatchObject({ code: 'NOT_FOUND' });
      // An annotated tag deploys its commit.
      git(repo, 'tag', '-a', 'v0', '-m', 'Zero', first);
      await expect(source.resolve('v0')).resolves.toBe(first);
      await expect(source.resolve('refs/tags/v0')).resolves.toBe(first);
      await expect(source.resolve('main')).resolves.toBe(second);
    });

    it('archives and lists the commit itself, never what a replace ref swaps in', async () => {
      const { repo, project, first, second } = repository();
      git(repo, 'replace', second, first);
      expect((await archive(project, second)).names).toContain('routes.php');
      expect((await localSource(project).commits(second, null)).commit.subject).toBe('Second: routes');
    });

    it('refuses a commit with a Git LFS pointer or a submodule, which would go up as a pointer or an empty folder', async () => {
      const lfs = repository();
      write(
        join(lfs.project, 'logo.png'),
        `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 123\n`,
      );
      git(lfs.repo, 'add', '-A');
      git(lfs.repo, 'commit', '-q', '--no-gpg-sign', '-m', 'Logo');
      await expect(archive(lfs.project, git(lfs.repo, 'rev-parse', 'HEAD'))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: expect.stringMatching(/Git LFS/) as string,
      });
      const sub = repository();
      git(sub.repo, 'update-index', '--add', '--cacheinfo', `160000,${sub.first},lib`);
      git(sub.repo, 'commit', '-q', '--no-gpg-sign', '-m', 'A submodule');
      await expect(archive(sub.project, git(sub.repo, 'rev-parse', 'HEAD'))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: expect.stringMatching(/submodule/) as string,
      });
    });

    it('fails when git archive fails, and when the Server stops taking the archive', async () => {
      const { project, second } = repository();
      // git refuses an unknown commit; what little it wrote is no archive either.
      const failed = await localSource(project)
        .send('e'.repeat(40), () => Promise.resolve())
        .catch((error: unknown) => error);
      expect(['TOOL_FAILED', 'INVALID_INPUT']).toContain((failed as { code?: string }).code);
      await expect(
        localSource(project).send(second, () => Promise.reject(new Error('the channel closed'))),
      ).rejects.toThrow();
    });
  });

  it('needs git', () => {
    expect(() => localSource(root, null)).toThrow(
      expect.objectContaining({ code: 'TOOL_NOT_FOUND', data: { tool: 'git' } }),
    );
  });
});
