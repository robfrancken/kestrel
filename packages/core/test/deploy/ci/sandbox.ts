import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// A push-to-deploy script's run on this machine's bash, from a repository on disk (review of #411, items 1 and 2): the
// repository, stand-ins for what this machine may lack, and waiting on what the detached deploy leaves behind.

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

/**
 * A repository with one commit on main under a new folder in `runs`, and stand-ins for what this machine may lack
 * (setsid, and GNU tail's --pid and mv's -T, as on a Mac), and a php whose migration preview finds two pending
 * migrations.
 */
export function ciSandbox(runs: string) {
  const base = mkdtempSync(path.join(runs, 'run-'));
  const work = path.join(base, 'work');
  mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(work, 'index.php'), '<?php echo 1;\n');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'one');
  const sha = git(work, 'rev-parse', 'HEAD');
  const bin = path.join(base, 'bin');
  mkdirSync(bin);
  const shim = (name: string, text: string) => {
    writeFileSync(path.join(bin, name), `#!/bin/bash\n${text}\n`);
    chmodSync(path.join(bin, name), 0o755);
  };
  if (spawnSync('setsid', ['true']).error !== undefined)
    shim('setsid', `exec perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or die' "$@"`);
  if (spawnSync('mv', ['--version']).status !== 0)
    shim(
      'mv',
      'if [ "$1" = -fT ]; then shift; [ "$1" = -- ] && shift; exec /bin/mv -fh -- "$@"; fi\nexec /bin/mv "$@"',
    );
  if (spawnSync('tail', ['--pid=1', '-n', '0', '/dev/null']).status !== 0)
    shim(
      'tail',
      [
        'pid=; args=()',
        'for a in "$@"; do case $a in --pid=*) pid=${a#--pid=} ;; *) args+=("$a") ;; esac; done',
        '/usr/bin/tail "${args[@]}" & t=$!',
        'while kill -0 "$pid" 2>/dev/null; do sleep 0.1; done',
        'sleep 0.5; kill "$t" 2>/dev/null; exit 0',
      ].join('\n'),
    );
  // `php artisan …` succeeds; the preview helper (on stdin) prints its event with two pending migrations.
  shim(
    'php',
    [
      'if [ "${1-}" = artisan ]; then echo "migrated"; exit 0; fi',
      'cat > /dev/null',
      `printf '\\036%s\\037%s\\n' "$4" '{"type":"migrations","driver":"sqlite","pending":[{"name":"a","statements":["create table secret_sql"]},{"name":"b","statements":[]}],"tableMissing":false,"error":null}'`,
    ].join('\n'),
  );
  const env = {
    PATH: `${bin}:${path.dirname(execFileSync('which', ['git'], { encoding: 'utf8' }).trim())}:/usr/bin:/bin`,
    HOME: base,
  };
  return { base, work, sha, env };
}

export const until = async (check: () => boolean, timeoutMs = 20_000): Promise<void> => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

/** The deploy history the stage library appends to, or '' before it has. */
export const history = (meta: string): string =>
  existsSync(path.join(meta, 'history.jsonl')) ? readFileSync(path.join(meta, 'history.jsonl'), 'utf8') : '';
